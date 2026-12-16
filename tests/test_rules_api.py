"""Integration tests for Per-Agent persistent rules & role templates HTTP API."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from auth import AuthConfig
from server import ConcordHTTPServer, WorkspaceRegistry, make_handler


def _init_min_db(repo: Path) -> Path:
    db_dir = repo / ".concord"
    db_dir.mkdir(parents=True, exist_ok=True)
    db_path = db_dir / "concord.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          kind TEXT DEFAULT 'worker',
          owner TEXT DEFAULT '',
          role TEXT,
          alias TEXT,
          client_type TEXT,
          status TEXT DEFAULT 'active',
          channel_id TEXT DEFAULT 'general',
          first_seen TEXT,
          last_seen TEXT,
          metadata TEXT
        );
        CREATE TABLE tasks (
          task_id TEXT PRIMARY KEY,
          title TEXT,
          status TEXT
        );
        CREATE TABLE agent_messages (
          message_id TEXT PRIMARY KEY,
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT,
          sender_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          content TEXT NOT NULL,
          delivery_mode TEXT NOT NULL,
          status TEXT NOT NULL,
          idempotency_key TEXT,
          channel_id TEXT DEFAULT 'general',
          expects_reply INTEGER DEFAULT 0,
          expires_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE session_identity_bindings (
          project TEXT NOT NULL DEFAULT '',
          provider TEXT NOT NULL DEFAULT 'claude',
          session_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project, provider, session_id)
        );
        INSERT INTO agents (agent_id, alias, client_type, channel_id, last_seen)
        VALUES ('agent-worker-1', '研发一号', 'codex', 'general', '2026-12-16T00:00:00Z');
        INSERT INTO session_identity_bindings (project, provider, session_id, agent_id, updated_at)
        VALUES ('', 'codex', 'sess-alpha-001', 'agent-worker-1', '2026-12-16T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()
    return db_path


def _http_json(
    base_url: str,
    method: str,
    path: str,
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Content-Type": "application/json"} if body is not None else {}
    if headers:
        req_headers.update(headers)
    req = Request(f"{base_url}{path}", data=data, method=method, headers=req_headers)
    try:
        with urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {"raw": raw}
        return err.code, payload


class RulesApiTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self._tmp.name) / "demo-repo"
        self.repo.mkdir()
        self.db_path = _init_min_db(self.repo)
        self.registry = WorkspaceRegistry([self.repo])
        self.server = ConcordHTTPServer(
            ("127.0.0.1", 0),
            make_handler(self.registry, auth_config=AuthConfig(token=None)),
        )
        self.port = self.server.server_address[1]
        self.base_url = f"http://127.0.0.1:{self.port}"
        self._thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self._thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.registry.stop_all()
        self._tmp.cleanup()

    def test_role_and_agent_rules_lifecycle_hash_parity_and_800_char_warning(self) -> None:
        # 1. Create role template
        status, res = _http_json(
            self.base_url,
            "PUT",
            "/api/role-rules",
            {"role_key": "worker", "content": "  Always run tests before PR.\r\n"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(res["role_rule"]["content"], "Always run tests before PR.")
        self.assertIsNone(res["warning"])

        # 2. Bind agent rule with >800 merged chars (soft warning, non-blocking)
        long_addon = "A" * 820
        status, agent_res = _http_json(
            self.base_url,
            "PUT",
            "/api/agent-rules/agent-worker-1",
            {"role_key": "worker", "content": long_addon, "enabled": True},
        )
        self.assertEqual(status, 200)
        self.assertTrue(agent_res["ok"])
        expected_effective = f"Always run tests before PR.\n\n{long_addon}"
        expected_sha = hashlib.sha256(expected_effective.encode("utf-8")).hexdigest()
        self.assertEqual(agent_res["effective_content"], expected_effective)
        self.assertEqual(agent_res["effective_sha256"], expected_sha)
        self.assertEqual(agent_res["char_count"], len(expected_effective))
        self.assertEqual(agent_res["length_threshold"], 800)
        self.assertIsNotNone(agent_res["warning"])

        # Session bound in session_identity_bindings is now pending_sync
        self.assertEqual(len(agent_res["sessions"]), 1)
        sess = agent_res["sessions"][0]
        self.assertEqual(sess["session_id"], "sess-alpha-001")
        self.assertFalse(sess["is_synced"])
        self.assertEqual(sess["sync_state"], "pending_sync")

        # Role list reports agent_count == 1
        status, roles_res = _http_json(self.base_url, "GET", "/api/role-rules")
        self.assertEqual(status, 200)
        self.assertEqual(roles_res["role_rules"][0]["agent_count"], 1)

        # 3. Push via steer: queues message with sha256 tag, does NOT mark synced
        status, push_res = _http_json(
            self.base_url,
            "POST",
            "/api/agent-rules/agent-worker-1/push",
            {},
        )
        self.assertEqual(status, 200)
        self.assertTrue(push_res["pending_confirmation"])
        self.assertFalse(push_res["sessions"][0]["is_synced"])

        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        msg_row = conn.execute(
            "SELECT content, delivery_mode FROM agent_messages WHERE message_id = ?",
            (push_res["message_id"],),
        ).fetchone()
        self.assertIsNotNone(msg_row)
        self.assertEqual(msg_row["delivery_mode"], "steer")
        self.assertIn(f"[concord-rule-sync sha256={expected_sha}]", msg_row["content"])

        # Simulate concord-mcp read receipt committing last_injected_sha256
        conn.execute(
            """
            INSERT INTO session_rule_injections (
              project, session_id, agent_id, last_injected_sha256,
              last_trigger, last_transcript_bytes, turns_since_inject, last_injected_at
            ) VALUES ('', 'sess-alpha-001', 'agent-worker-1', ?, 'steer_read_receipt', NULL, 0, '2026-12-16T00:05:00Z')
            """,
            (expected_sha,),
        )
        conn.commit()
        conn.close()

        # Now GET shows is_synced == True
        status, synced_res = _http_json(self.base_url, "GET", "/api/agent-rules/agent-worker-1")
        self.assertEqual(status, 200)
        self.assertTrue(synced_res["sessions"][0]["is_synced"])
        self.assertEqual(synced_res["sessions"][0]["sync_state"], "synced")

        # 4. Disable rule -> effective empty, session transitions to pending_clear
        status, disabled_res = _http_json(
            self.base_url,
            "PUT",
            "/api/agent-rules/agent-worker-1",
            {"enabled": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(disabled_res["effective_sha256"], "")
        self.assertFalse(disabled_res["sessions"][0]["is_synced"])
        self.assertEqual(disabled_res["sessions"][0]["sync_state"], "pending_clear")

        # 5. Delete role template reports affected agent
        status, del_role_res = _http_json(self.base_url, "DELETE", "/api/role-rules?role_key=worker")
        self.assertEqual(status, 200)
        self.assertTrue(del_role_res["deleted"])
        self.assertEqual(del_role_res["affected_agents"], ["agent-worker-1"])

        # 6. Delete agent rule
        status, del_agent_res = _http_json(self.base_url, "DELETE", "/api/agent-rules/agent-worker-1")
        self.assertEqual(status, 200)
        self.assertTrue(del_agent_res["deleted"])
        self.assertFalse(del_agent_res["has_record"])

    def test_auth_blocks_unauthenticated_and_query_token_writes(self) -> None:
        auth_server = ConcordHTTPServer(
            ("127.0.0.1", 0),
            make_handler(self.registry, auth_config=AuthConfig(token="secret-tok")),
        )
        port = auth_server.server_address[1]
        base = f"http://127.0.0.1:{port}"
        t = threading.Thread(target=auth_server.serve_forever, daemon=True)
        t.start()
        try:
            # Unauthenticated GET -> 401
            status, _ = _http_json(base, "GET", "/api/role-rules")
            self.assertEqual(status, 401)
            # Query token on PUT must be rejected (401)
            status, _ = _http_json(
                base,
                "PUT",
                "/api/role-rules?token=secret-tok",
                {"role_key": "reviewer", "content": "Be strict."},
            )
            self.assertEqual(status, 401)
            # Header token on PUT succeeds (200)
            status, res = _http_json(
                base,
                "PUT",
                "/api/role-rules",
                {"role_key": "reviewer", "content": "Be strict."},
                headers={"X-Concord-Token": "secret-tok"},
            )
            self.assertEqual(status, 200)
            self.assertTrue(res["ok"])
        finally:
            auth_server.shutdown()
            auth_server.server_close()


if __name__ == "__main__":
    unittest.main()
