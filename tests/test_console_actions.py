import json
import sqlite3
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from auth import AuthConfig
from server import WorkspaceRegistry, load_concord_state, make_handler


def _init_v25_db(concord_dir: Path) -> Path:
    concord_dir.mkdir(parents=True, exist_ok=True)
    db_path = concord_dir / "concord.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE tasks (
          task_id TEXT PRIMARY KEY,
          project TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          owner TEXT,
          agent TEXT,
          branch TEXT,
          worktree TEXT,
          expected_files TEXT NOT NULL DEFAULT '[]',
          modules TEXT NOT NULL DEFAULT '[]',
          domains TEXT NOT NULL DEFAULT '[]',
          risk_tags TEXT NOT NULL DEFAULT '[]',
          notes TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          parent_task_id TEXT,
          agent_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          assigned_agent_id TEXT,
          lease_expires_at TEXT,
          channel_id TEXT NOT NULL DEFAULT 'general'
        );
        CREATE TABLE handoffs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          status TEXT NOT NULL,
          changed_files TEXT NOT NULL DEFAULT '[]',
          what_changed TEXT NOT NULL,
          tests_run TEXT NOT NULL DEFAULT '[]',
          known_risks TEXT NOT NULL DEFAULT '[]',
          assumptions TEXT NOT NULL DEFAULT '[]',
          decisions TEXT NOT NULL DEFAULT '[]',
          guardrails_checked TEXT NOT NULL DEFAULT '[]',
          needs_review_from TEXT NOT NULL DEFAULT '[]',
          next_steps TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE TABLE reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          plan_summary TEXT NOT NULL,
          tests_run TEXT NOT NULL DEFAULT '[]',
          diff_size TEXT,
          guardrails_checked TEXT NOT NULL DEFAULT '[]',
          assumptions TEXT NOT NULL DEFAULT '[]',
          open_questions TEXT NOT NULL DEFAULT '[]',
          provenance TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_ownership_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          event TEXT NOT NULL,
          from_agent_id TEXT,
          to_agent_id TEXT,
          detail TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_updates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          agent TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT,
          tool TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL,
          channel_id TEXT NOT NULL DEFAULT 'general'
        );
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          owner TEXT,
          model TEXT,
          pid INTEGER,
          cwd TEXT,
          worktree TEXT,
          branch TEXT,
          summary TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          first_seen TEXT NOT NULL,
          last_seen TEXT NOT NULL,
          heartbeat_at TEXT,
          activity_at TEXT,
          summary_updated_at TEXT,
          execution_status TEXT NOT NULL DEFAULT 'executing',
          parent_agent_id TEXT,
          alias TEXT,
          channel_id TEXT NOT NULL DEFAULT 'general',
          is_ephemeral INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          left_at TEXT
        );
        CREATE TABLE agent_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL REFERENCES agents(agent_id),
          provider TEXT NOT NULL,
          transport TEXT NOT NULL,
          capabilities TEXT NOT NULL DEFAULT '[]',
          address TEXT NOT NULL,
          credential_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'connected',
          last_seen TEXT NOT NULL,
          expires_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE agent_messages (
          message_id TEXT PRIMARY KEY,
          task_id TEXT,
          sender_agent_id TEXT NOT NULL REFERENCES agents(agent_id),
          recipient_agent_id TEXT NOT NULL REFERENCES agents(agent_id),
          reply_to_message_id TEXT,
          content TEXT NOT NULL,
          delivery_mode TEXT NOT NULL DEFAULT 'steer',
          status TEXT NOT NULL DEFAULT 'sent',
          provider TEXT,
          provider_receipt TEXT,
          error_code TEXT,
          error_detail TEXT,
          idempotency_key TEXT NOT NULL,
          created_at TEXT NOT NULL,
          delivered_at TEXT,
          delivered_session TEXT,
          delivered_via TEXT,
          read_at TEXT,
          replied_at TEXT,
          failed_at TEXT,
          expires_at TEXT,
          project TEXT NOT NULL DEFAULT '',
          expects_reply INTEGER NOT NULL DEFAULT 1,
          channel_id TEXT NOT NULL DEFAULT 'general'
        );
        CREATE TABLE agent_message_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_id TEXT NOT NULL REFERENCES agent_messages(message_id),
          event TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE channels (
          project TEXT NOT NULL DEFAULT '',
          channel_id TEXT NOT NULL,
          name TEXT NOT NULL,
          description TEXT,
          branch_hint TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          archived_at TEXT,
          PRIMARY KEY (project, channel_id)
        );
        CREATE TABLE agent_channels (
          agent_id TEXT NOT NULL REFERENCES agents(agent_id) ON DELETE CASCADE,
          channel_id TEXT NOT NULL,
          joined_at TEXT NOT NULL,
          PRIMARY KEY (agent_id, channel_id)
        );
        CREATE TABLE task_collaborators (
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'contributor',
          branch TEXT,
          worktree TEXT,
          joined_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project, task_id, agent_id)
        );
        CREATE TABLE task_contributions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
          pr_number INTEGER NOT NULL,
          author_agent_id TEXT NOT NULL,
          title TEXT NOT NULL,
          what_changed TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open',
          base_version INTEGER NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          changed_files TEXT NOT NULL DEFAULT '[]',
          modules TEXT NOT NULL DEFAULT '[]',
          domains TEXT NOT NULL DEFAULT '[]',
          risk_tags TEXT NOT NULL DEFAULT '[]',
          tests_run TEXT NOT NULL DEFAULT '[]',
          decisions TEXT NOT NULL DEFAULT '[]',
          known_risks TEXT NOT NULL DEFAULT '[]',
          assumptions TEXT NOT NULL DEFAULT '[]',
          next_steps TEXT NOT NULL DEFAULT '[]',
          branch TEXT,
          worktree TEXT,
          merged_by_agent_id TEXT,
          merged_at TEXT,
          merge_commit_version INTEGER,
          closed_by_agent_id TEXT,
          closed_at TEXT,
          close_reason TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE task_contribution_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          contribution_id INTEGER NOT NULL REFERENCES task_contributions(id),
          task_id TEXT NOT NULL,
          pr_number INTEGER NOT NULL,
          reviewer_agent_id TEXT NOT NULL,
          verdict TEXT NOT NULL,
          comment TEXT NOT NULL,
          revision INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );

        INSERT INTO channels (project, channel_id, name, status, created_at)
        VALUES
          ('', 'general', 'general', 'active', '2026-12-10T01:00:00.000Z'),
          ('', 'alpha-sprint', 'alpha-sprint', 'active', '2026-12-10T01:00:00.000Z');

        INSERT INTO agents (agent_id, kind, status, first_seen, last_seen, heartbeat_at, alias, channel_id)
        VALUES
          ('codex:worker1', 'codex', 'active', '2026-12-10T01:00:00.000Z', '2026-12-10T01:05:00.000Z', '2026-12-10T01:05:00.000Z', '后端实现1', 'alpha-sprint'),
          ('qoder:stale1', 'qoder', 'idle', '2026-12-10T00:00:00.000Z', '2026-12-10T00:05:00.000Z', '2026-12-10T00:05:00.000Z', '失联工位', 'alpha-sprint');

        INSERT INTO agent_endpoints (endpoint_id, agent_id, provider, transport, address, credential_hash, status, last_seen, created_at, updated_at)
        VALUES
          ('ep-stale1', 'qoder:stale1', 'qoder', 'stdio', 'local', 'hash', 'connected', '2026-12-10T00:05:00.000Z', '2026-12-10T00:00:00.000Z', '2026-12-10T00:05:00.000Z');

        INSERT INTO tasks (task_id, title, status, created_at, updated_at, agent_id, version, channel_id)
        VALUES
          ('FEAT-01', 'Implement HITL Console', 'active', '2026-12-10T01:00:00.000Z', '2026-12-10T01:00:00.000Z', 'codex:worker1', 2, 'alpha-sprint');

        INSERT INTO task_contributions (
          project, task_id, pr_number, author_agent_id, title, what_changed,
          status, base_version, revision, tests_run, created_at, updated_at
        ) VALUES (
          '', 'FEAT-01', 1, 'codex:worker1', 'Add console actions', 'Initial implementation',
          'open', 2, 1, '["pytest: 12 passed, 0 failed"]', '2026-12-10T01:02:00.000Z', '2026-12-10T01:02:00.000Z'
        );
        """
    )
    conn.commit()
    conn.close()
    return db_path


class ConsoleActionsHttpTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.repo_dir = Path(self.tmpdir.name)
        self.concord_dir = self.repo_dir / ".concord"
        self.db_path = _init_v25_db(self.concord_dir)
        self.token = "hitl-secret-token-2026"
        registry = WorkspaceRegistry([self.repo_dir])
        handler = make_handler(registry, auth_config=AuthConfig(token=self.token))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def _post(self, path: str, payload: dict, *, auth: bool = True) -> tuple[int, dict]:
        headers = {"Content-Type": "application/json"}
        if auth:
            headers["Authorization"] = f"Bearer {self.token}"
        req = Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_actions_require_auth_when_enabled(self) -> None:
        status, body = self._post(
            "/api/actions/pr/review",
            {"task_id": "FEAT-01", "pr_number": 1, "verdict": "approve"},
            auth=False,
        )
        self.assertEqual(status, 401)
        self.assertTrue(body.get("auth_required"))

    def test_query_token_does_not_authorize_write_actions(self) -> None:
        status, body = self._post(
            f"/api/actions/pr/merge?token={self.token}",
            {"task_id": "FEAT-01", "pr_number": 1},
            auth=False,
        )
        self.assertEqual(status, 401)
        self.assertTrue(body.get("auth_required"))

    def test_request_body_cannot_disable_merge_test_gate(self) -> None:
        conn = sqlite3.connect(str(self.db_path))
        conn.execute("UPDATE task_contributions SET tests_run = '[]' WHERE task_id = 'FEAT-01'")
        conn.commit()
        conn.close()
        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "FEAT-01", "pr_number": 1, "require_tests": False},
        )
        self.assertEqual(status, 409)
        self.assertTrue(body.get("gate_blocked"))
        self.assertTrue(body.get("test_gate"))

        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "FEAT-01", "pr_number": 1, "force": "false"},
        )
        self.assertEqual(status, 409)
        self.assertTrue(body.get("gate_blocked"))

    def test_pr_request_changes_approve_and_merge_lifecycle(self) -> None:
        # 1. request_changes without comment -> 400
        status, body = self._post(
            "/api/actions/pr/review",
            {"task_id": "FEAT-01", "pr_number": 1, "verdict": "request_changes", "comment": ""},
        )
        self.assertEqual(status, 400)
        self.assertFalse(body["ok"])

        # 2. request_changes with comment -> 200
        status, body = self._post(
            "/api/actions/pr/review",
            {
                "task_id": "FEAT-01",
                "pr_number": 1,
                "verdict": "request_changes",
                "comment": "请补齐空指针边界测试",
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "changes_requested")

        # 3. approve -> 200
        status, body = self._post(
            "/api/actions/pr/review",
            {"task_id": "FEAT-01", "pr_number": 1, "verdict": "approve"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "approved")

        # 4. merge -> 200 and bumps task version from 2 -> 3
        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "FEAT-01", "pr_number": 1, "comment": "LGTM, merging now"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "merged")
        self.assertEqual(body["merge_commit_version"], 3)
        event_conn = sqlite3.connect(str(self.db_path))
        merge_event = event_conn.execute(
            "SELECT status FROM events WHERE tool = 'dashboard_pr_merge' ORDER BY id DESC LIMIT 1"
        ).fetchone()
        event_conn.close()
        self.assertIsNotNone(merge_event)
        self.assertEqual(merge_event[0], "success")

        # 5. duplicate merge -> 409
        status, _ = self._post(
            "/api/actions/pr/merge",
            {"task_id": "FEAT-01", "pr_number": 1},
        )
        self.assertEqual(status, 409)

        # Verify loaded state reflects merged PR & reviews without adding human:dashboard to active roster
        state = load_concord_state(self.repo_dir, channel="all")
        task = next(t for t in state["tasks"] if t["task_id"] == "FEAT-01")
        self.assertEqual(task["version"], 3)
        pr = task["contributions"][0]
        self.assertEqual(pr["status"], "merged")
        self.assertEqual(len(pr["reviews"]), 3)
        active_ids = {a["agent_id"] for a in state["agents"]}
        self.assertNotIn("human:dashboard", active_ids)

    def test_steer_agent_queues_message_and_event(self) -> None:
        status, body = self._post(
            "/api/actions/agent/steer",
            {
                "recipient_agent_id": "codex:worker1",
                "content": "请先运行单元测试并汇报结果",
                "task_id": "FEAT-01",
                "channel_id": "alpha-sprint",
                "expects_reply": True,
            },
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "sent")
        msg_id = body["message_id"]

        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM agent_messages WHERE message_id = ?", (msg_id,)).fetchone()
        ev = conn.execute("SELECT * FROM agent_message_events WHERE message_id = ?", (msg_id,)).fetchone()
        conn.close()

        self.assertIsNotNone(row)
        self.assertEqual(row["sender_agent_id"], "human:dashboard")
        self.assertEqual(row["recipient_agent_id"], "codex:worker1")
        self.assertEqual(row["channel_id"], "alpha-sprint")
        self.assertEqual(row["delivery_mode"], "steer")
        self.assertIsNotNone(ev)
        self.assertEqual(ev["event"], "sent")

    def test_archive_and_restore_channel_and_guard_general(self) -> None:
        # Reject malformed identifiers instead of inserting unusable channel keys.
        status, _ = self._post(
            "/api/actions/channel/archive",
            {"channel_id": "bad/channel", "archived": True},
        )
        self.assertEqual(status, 400)

        # Cannot archive #general
        status, _ = self._post(
            "/api/actions/channel/archive",
            {"channel_id": "general", "archived": True},
        )
        self.assertEqual(status, 400)

        # Archive alpha-sprint
        status, body = self._post(
            "/api/actions/channel/archive",
            {"channel_id": "alpha-sprint", "archived": True},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "archived")

        # Restore alpha-sprint
        status, body = self._post(
            "/api/actions/channel/archive",
            {"channel_id": "alpha-sprint", "archived": False},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "active")

    def test_kick_stale_agent_archives_and_disconnects_endpoint(self) -> None:
        status, body = self._post(
            "/api/actions/agent/kick",
            {"agent_id": "qoder:stale1", "reason": "stale session"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "archived")

        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        agent = conn.execute("SELECT * FROM agents WHERE agent_id = 'qoder:stale1'").fetchone()
        ep = conn.execute("SELECT * FROM agent_endpoints WHERE agent_id = 'qoder:stale1'").fetchone()
        conn.close()

        self.assertIsNotNone(agent["archived_at"])
        self.assertIsNotNone(agent["left_at"])
        self.assertEqual(ep["status"], "disconnected")


if __name__ == "__main__":
    unittest.main()
