"""Integration tests for Concord Dashboard multi-workspace, channel filtering, and lifecycle views."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import http.client
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402


def _iso(dt: datetime) -> str:
    return dt.isoformat().replace("+00:00", "Z")


def _create_v23_repo(root: Path, now: datetime) -> None:
    concord = root / ".concord"
    concord.mkdir(parents=True, exist_ok=True)
    db_path = concord / "concord.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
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
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          alias TEXT,
          owner TEXT,
          model TEXT,
          pid INTEGER,
          cwd TEXT,
          worktree TEXT,
          branch TEXT,
          summary TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          execution_status TEXT NOT NULL DEFAULT 'not_executing',
          first_seen TEXT NOT NULL,
          last_seen TEXT NOT NULL,
          heartbeat_at TEXT,
          activity_at TEXT,
          summary_updated_at TEXT,
          parent_agent_id TEXT,
          channel_id TEXT NOT NULL DEFAULT 'general',
          is_ephemeral INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          left_at TEXT
        );
        CREATE TABLE agent_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          transport TEXT NOT NULL,
          capabilities TEXT NOT NULL DEFAULT '[]',
          address TEXT NOT NULL,
          credential_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'connected',
          last_seen TEXT NOT NULL,
          expires_at TEXT,
          receiver_expires_at TEXT,
          awaiting_user_since TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tasks (
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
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
          parent_task_id TEXT,
          agent_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          assigned_agent_id TEXT,
          lease_expires_at TEXT,
          channel_id TEXT NOT NULL DEFAULT 'general',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project, task_id)
        );
        CREATE TABLE handoffs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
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
          reported_outcome TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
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
        CREATE TABLE task_updates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          agent TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_ownership_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
          transition TEXT NOT NULL,
          actor_agent_id TEXT NOT NULL,
          from_agent_id TEXT,
          to_agent_id TEXT,
          from_status TEXT NOT NULL,
          to_status TEXT NOT NULL,
          from_version INTEGER NOT NULL,
          to_version INTEGER NOT NULL,
          reason TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE agent_messages (
          message_id TEXT PRIMARY KEY,
          project TEXT NOT NULL DEFAULT '',
          channel_id TEXT NOT NULL DEFAULT 'general',
          task_id TEXT,
          sender_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          reply_to_message_id TEXT,
          content TEXT NOT NULL,
          expects_reply INTEGER NOT NULL DEFAULT 1,
          delivery_mode TEXT NOT NULL DEFAULT 'steer',
          status TEXT NOT NULL DEFAULT 'sent',
          idempotency_key TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT '',
          channel_id TEXT NOT NULL DEFAULT 'general',
          task_id TEXT,
          tool TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL
        );
        """
    )

    t_live = _iso(now - timedelta(seconds=20))
    t_recent_offline = _iso(now - timedelta(minutes=30))
    t_old_ghost = _iso(now - timedelta(hours=3))
    t_archived = _iso(now - timedelta(hours=30))

    conn.execute(
        "INSERT INTO channels (project, channel_id, name, description, status, created_at) VALUES ('', 'general', 'general', '默认频道', 'active', ?)",
        (t_archived,),
    )
    conn.execute(
        "INSERT INTO channels (project, channel_id, name, description, status, created_at) VALUES ('', 'arch-exploration', '架构探索', 'F3 实验', 'active', ?)",
        (t_recent_offline,),
    )
    conn.execute(
        "INSERT INTO channels (project, channel_id, name, description, status, created_at) VALUES ('', 'ope-diagnostic', 'OPE诊断', '诊断线', 'active', ?)",
        (t_recent_offline,),
    )

    # Online parent & child in arch-exploration
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, branch, summary, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'arch-exploration', 0)",
        ("antigravity:lead01", "antigravity", "架构总控", "main", "统筹实验", t_recent_offline, t_live, t_live),
    )
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, branch, summary, status, first_seen, last_seen, heartbeat_at, parent_agent_id, channel_id, is_ephemeral) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 'arch-exploration', 0)",
        ("codex:child01", "codex", "子构建师", "feat/vsn", "实现 VSN", t_recent_offline, t_live, t_live, "antigravity:lead01"),
    )
    # Recent offline in arch-exploration
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral) VALUES (?, ?, ?, 'active', ?, ?, ?, 'arch-exploration', 0)",
        ("codex:off01", "codex", "暂离评审", t_archived, t_recent_offline, t_recent_offline),
    )
    # Archived collaborator (left_at set) in arch-exploration
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral, archived_at, left_at) VALUES (?, ?, ?, 'done', ?, ?, ?, 'arch-exploration', 0, ?, ?)",
        ("codex:left01", "codex", "已退场成员", t_archived, t_recent_offline, t_recent_offline, t_recent_offline, t_recent_offline),
    )
    # Live ephemeral ghost in general (should appear in ephemeral, NOT online)
    conn.execute(
        "INSERT INTO agents (agent_id, kind, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral) VALUES (?, ?, 'active', ?, ?, ?, 'general', 1)",
        ("antigravity:32e2886b", "antigravity", t_live, t_live, t_live),
    )
    # Old ephemeral ghost (> 2h offline, 0 msgs/tasks -> auto-hidden)
    conn.execute(
        "INSERT INTO agents (agent_id, kind, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral) VALUES (?, ?, 'active', ?, ?, ?, 'general', 1)",
        ("antigravity:deadghost", "antigravity", t_old_ghost, t_old_ghost, t_old_ghost),
    )
    # Online collaborator in ope-diagnostic
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, branch, summary, status, first_seen, last_seen, heartbeat_at, channel_id, is_ephemeral) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, 'ope-diagnostic', 0)",
        ("codex:ope01", "codex", "OPE诊断员", "feature/ope", "复核诊断", t_live, t_live, t_live),
    )

    conn.execute(
        "INSERT INTO tasks (project, task_id, title, agent_id, channel_id, status, created_at, updated_at) VALUES ('', 'T-ARCH', 'VSN 实现', 'codex:child01', 'arch-exploration', 'active', ?, ?)",
        (t_live, t_live),
    )
    conn.execute(
        "INSERT INTO tasks (project, task_id, title, agent_id, channel_id, status, created_at, updated_at) VALUES ('', 'T-OPE', 'OPE 复核', 'codex:ope01', 'ope-diagnostic', 'active', ?, ?)",
        (t_live, t_live),
    )
    conn.execute(
        "INSERT INTO agent_messages (message_id, project, channel_id, task_id, sender_agent_id, recipient_agent_id, content, idempotency_key, created_at) VALUES ('m1', '', 'arch-exploration', 'T-ARCH', 'antigravity:lead01', 'codex:child01', '开始 M1', 'k1', ?)",
        (t_live,),
    )
    conn.execute(
        "INSERT INTO agent_messages (message_id, project, channel_id, task_id, sender_agent_id, recipient_agent_id, content, idempotency_key, created_at) VALUES ('m2', '', 'ope-diagnostic', 'T-OPE', 'codex:ope01', 'antigravity:lead01', 'OPE 报告', 'k2', ?)",
        (t_live,),
    )
    conn.execute(
        "INSERT INTO events (project, channel_id, task_id, tool, status, detail, created_at) VALUES ('', 'arch-exploration', 'T-ARCH', 'claim_work', 'success', NULL, ?)",
        (t_live,),
    )
    conn.commit()
    conn.close()


def _create_legacy_v22_repo(root: Path, now: datetime) -> None:
    concord = root / ".concord"
    concord.mkdir(parents=True, exist_ok=True)
    db_path = concord / "concord.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          alias TEXT,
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
          parent_agent_id TEXT
        );
        CREATE TABLE agent_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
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
        CREATE TABLE tasks (
          project TEXT NOT NULL DEFAULT '',
          task_id TEXT NOT NULL,
          title TEXT NOT NULL,
          expected_files TEXT NOT NULL DEFAULT '[]',
          modules TEXT NOT NULL DEFAULT '[]',
          domains TEXT NOT NULL DEFAULT '[]',
          risk_tags TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active',
          agent_id TEXT,
          assigned_agent_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project, task_id)
        );
        CREATE TABLE handoffs (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT DEFAULT '', task_id TEXT, status TEXT, what_changed TEXT DEFAULT '', created_at TEXT);
        CREATE TABLE reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT DEFAULT '', task_id TEXT, plan_summary TEXT DEFAULT '', created_at TEXT);
        CREATE TABLE task_updates (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT DEFAULT '', task_id TEXT, kind TEXT, content TEXT, created_at TEXT);
        CREATE TABLE task_ownership_events (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT DEFAULT '', task_id TEXT, transition TEXT, actor_agent_id TEXT, from_status TEXT, to_status TEXT, from_version INTEGER, to_version INTEGER, created_at TEXT);
        CREATE TABLE agent_messages (message_id TEXT PRIMARY KEY, project TEXT DEFAULT '', task_id TEXT, sender_agent_id TEXT, recipient_agent_id TEXT, content TEXT, status TEXT DEFAULT 'sent', created_at TEXT);
        CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT DEFAULT '', task_id TEXT, tool TEXT, status TEXT, detail TEXT, created_at TEXT);
        """
    )
    t_live = _iso(now - timedelta(seconds=10))
    conn.execute(
        "INSERT INTO agents (agent_id, kind, status, first_seen, last_seen, heartbeat_at) VALUES ('antigravity:95a5404c', 'antigravity', 'active', ?, ?, ?)",
        (t_live, t_live, t_live),
    )
    conn.execute(
        "INSERT INTO agents (agent_id, kind, alias, branch, status, first_seen, last_seen, heartbeat_at) VALUES ('codex:main01', 'codex', '主控', 'main', 'active', ?, ?, ?)",
        (t_live, t_live, t_live),
    )
    conn.commit()
    conn.close()


class DashboardChannelsAndWorkspacesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        now = datetime.now(timezone.utc)
        self.repo_alpha = self.root / "repo-alpha"
        self.repo_beta = self.root / "repo-beta"
        _create_v23_repo(self.repo_alpha, now)
        _create_legacy_v22_repo(self.repo_beta, now)

        self.registry = server.WorkspaceRegistry([self.repo_alpha, self.repo_beta])
        self.httpd = server.ConcordHTTPServer(("127.0.0.1", 0), server.make_handler(self.registry))
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.registry.stop_all()
        self.tmp.cleanup()

    def _get_json(self, path: str) -> tuple[int, dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", path)
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            return resp.status, body
        finally:
            conn.close()

    def test_workspaces_endpoint_lists_both_repos(self) -> None:
        status, payload = self._get_json("/api/workspaces")
        self.assertEqual(status, 200)
        self.assertEqual(payload["default_workspace"], "repo-alpha")
        ids = [w["id"] for w in payload["workspaces"]]
        self.assertEqual(ids, ["repo-alpha", "repo-beta"])
        self.assertEqual(payload["workspaces"][0]["live_count"], 3)
        self.assertEqual(payload["workspaces"][0]["channel_count"], 3)
        self.assertEqual(payload["workspaces"][1]["live_count"], 1)

    def test_channel_filtering_and_lifecycle_isolation(self) -> None:
        status, all_state = self._get_json("/api/state?workspace=repo-alpha&channel=all")
        self.assertEqual(status, 200)
        self.assertEqual(all_state["counts"], {"online": 3, "offline": 1, "ephemeral": 1, "archived": 1})
        ids = {a["agent_id"] for a in all_state["agents"]}
        # Dead >2h ephemeral ghost is hidden; archived agent is omitted unless include_archived=1
        self.assertNotIn("antigravity:deadghost", ids)
        self.assertNotIn("codex:left01", ids)
        self.assertIn("antigravity:32e2886b", ids)

        # Channel filter strictly isolates agents, tasks, messages, events
        status, arch_state = self._get_json("/api/state?workspace=repo-alpha&channel=arch-exploration")
        self.assertEqual(status, 200)
        self.assertEqual([t["task_id"] for t in arch_state["tasks"]], ["T-ARCH"])
        self.assertEqual([m["message_id"] for m in arch_state["messages"]], ["m1"])
        self.assertEqual(len(arch_state["events"]), 1)
        self.assertEqual(arch_state["counts"], {"online": 2, "offline": 1, "ephemeral": 0, "archived": 1})

        # include_archived=1 reveals left/archived agent
        status, arch_inc = self._get_json(
            "/api/state?workspace=repo-alpha&channel=arch-exploration&include_archived=1"
        )
        self.assertEqual(status, 200)
        self.assertIn("codex:left01", {a["agent_id"] for a in arch_inc["agents"]})

    def test_legacy_v22_db_compat_and_static_assets(self) -> None:
        status, beta = self._get_json("/api/state?workspace=repo-beta")
        self.assertEqual(status, 200)
        self.assertEqual([c["channel_id"] for c in beta["channels"]], ["general"])
        self.assertEqual(beta["counts"]["online"], 1)
        self.assertEqual(beta["counts"]["ephemeral"], 1)

        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            for asset in ("/", "/app.js", "/js/sidebar.js", "/js/state.js", "/js/stream.js", "/style.css"):
                conn.request("GET", asset)
                resp = conn.getresponse()
                resp.read()
                self.assertEqual(resp.status, 200, f"Asset failed: {asset}")
        finally:
            conn.close()

    def test_workspace_channels_json_rules_on_legacy_v22_db(self) -> None:
        cfg_path = self.repo_beta / ".concord" / "channels.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "default_channel": "general",
                    "channels": [
                        {
                            "channel_id": "core-dev",
                            "name": "工程研发组",
                            "status": "active",
                            "match": {"aliases": ["主控"], "branch_prefixes": ["main"]},
                        },
                        {
                            "channel_id": "general",
                            "name": "通用广场",
                            "status": "active",
                            "match": {},
                        },
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        status, core_view = self._get_json("/api/state?workspace=repo-beta&channel=core-dev")
        self.assertEqual(status, 200)
        self.assertEqual([c["channel_id"] for c in core_view["channels"]], ["core-dev", "general"])
        self.assertEqual(core_view["counts"]["online"], 1)
        self.assertEqual(core_view["counts"]["ephemeral"], 0)
        self.assertEqual([a["agent_id"] for a in core_view["agents"]], ["codex:main01"])

        # Unnamed ephemeral session remains isolated in general
        status, gen_view = self._get_json("/api/state?workspace=repo-beta&channel=general")
        self.assertEqual(status, 200)
        self.assertEqual(gen_view["counts"]["ephemeral"], 1)

    def test_agent_multi_channel_membership(self) -> None:
        conn = sqlite3.connect(self.repo_alpha / ".concord" / "concord.db")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS agent_channels (
              agent_id TEXT NOT NULL,
              channel_id TEXT NOT NULL,
              joined_at TEXT NOT NULL,
              PRIMARY KEY (agent_id, channel_id)
            )
            """
        )
        now_str = _iso(datetime.now(timezone.utc))
        conn.execute(
            "INSERT OR IGNORE INTO agent_channels (agent_id, channel_id, joined_at) VALUES ('antigravity:lead01', 'arch-exploration', ?)",
            (now_str,),
        )
        conn.execute(
            "INSERT OR IGNORE INTO agent_channels (agent_id, channel_id, joined_at) VALUES ('antigravity:lead01', 'ope-diagnostic', ?)",
            (now_str,),
        )
        conn.commit()
        conn.close()

        status, ope_view = self._get_json("/api/state?workspace=repo-alpha&channel=ope-diagnostic")
        self.assertEqual(status, 200)
        ope_ids = {a["agent_id"] for a in ope_view["agents"]}
        self.assertIn("antigravity:lead01", ope_ids)
        self.assertIn("codex:ope01", ope_ids)
        lead = next(a for a in ope_view["agents"] if a["agent_id"] == "antigravity:lead01")
        self.assertEqual(lead["channel_ids"], ["arch-exploration", "ope-diagnostic"])


if __name__ == "__main__":
    unittest.main()
