from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

DASHBOARD_DIR = Path(__file__).resolve().parents[1]
if str(DASHBOARD_DIR) not in sys.path:
    sys.path.insert(0, str(DASHBOARD_DIR))

from auth import AuthConfig
from console_actions import evaluate_pr_test_gate
from postmortem import build_postmortem_report, render_postmortem_markdown
from server import WorkspaceRegistry, make_handler


def _init_rich_db(concord_dir: Path) -> Path:
    concord_dir.mkdir(parents=True, exist_ok=True)
    db_path = concord_dir / "concord.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE agents (
          agent_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          owner TEXT NOT NULL DEFAULT 'local',
          alias TEXT,
          status TEXT NOT NULL DEFAULT 'active',
          summary TEXT,
          branch TEXT,
          first_seen TEXT NOT NULL,
          last_seen TEXT NOT NULL,
          heartbeat_at TEXT,
          activity_at TEXT,
          execution_status TEXT,
          channel_id TEXT DEFAULT 'general',
          is_ephemeral INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT,
          left_at TEXT
        );
        CREATE TABLE agent_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          transport TEXT NOT NULL,
          address TEXT NOT NULL,
          credential_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'connected',
          last_seen TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE tasks (
          task_id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          agent_id TEXT,
          assigned_agent_id TEXT,
          version INTEGER NOT NULL DEFAULT 1,
          expected_files TEXT NOT NULL DEFAULT '[]',
          modules TEXT NOT NULL DEFAULT '[]',
          domains TEXT NOT NULL DEFAULT '[]',
          risk_tags TEXT NOT NULL DEFAULT '[]',
          branch TEXT,
          channel_id TEXT NOT NULL DEFAULT 'general'
        );
        CREATE TABLE task_updates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_ownership_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          actor_agent_id TEXT,
          target_agent_id TEXT,
          note TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE handoffs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          agent_id TEXT,
          what_changed TEXT,
          files_changed TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE TABLE reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT,
          tool TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL,
          channel_id TEXT NOT NULL DEFAULT 'general',
          project TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE agent_messages (
          message_id TEXT PRIMARY KEY,
          task_id TEXT,
          sender_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          content TEXT NOT NULL,
          delivery_mode TEXT NOT NULL DEFAULT 'steer',
          status TEXT NOT NULL DEFAULT 'sent',
          idempotency_key TEXT NOT NULL,
          created_at TEXT NOT NULL,
          delivered_at TEXT,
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
          message_id TEXT NOT NULL,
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
          agent_id TEXT NOT NULL,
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
          contribution_id INTEGER NOT NULL,
          task_id TEXT NOT NULL,
          pr_number INTEGER NOT NULL,
          reviewer_agent_id TEXT NOT NULL,
          verdict TEXT NOT NULL,
          comment TEXT NOT NULL,
          revision INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );

        INSERT INTO channels (project, channel_id, name, status, created_at)
        VALUES ('', 'general', 'General', 'active', '2026-12-10T00:00:00.000Z');

        INSERT INTO agents (agent_id, kind, alias, status, first_seen, last_seen, channel_id)
        VALUES
          ('codex:lead', 'codex', '主控架构师', 'active', '2026-12-10T00:00:00.000Z', '2026-12-10T02:00:00.000Z', 'general'),
          ('claude:worker', 'claude-code', '因子研发', 'active', '2026-12-10T00:00:00.000Z', '2026-12-10T02:00:00.000Z', 'general'),
          ('gemini:reviewer', 'gemini', '双审专家', 'active', '2026-12-10T00:00:00.000Z', '2026-12-10T02:00:00.000Z', 'general');

        INSERT INTO tasks (task_id, title, status, created_at, updated_at, agent_id, assigned_agent_id, version, expected_files, channel_id)
        VALUES
          ('QUANT-1', '特征工程流水线', 'active', '2026-12-10T00:10:00.000Z', '2026-12-10T01:30:00.000Z', 'codex:lead', 'codex:lead', 2, '["src/core/engine.py", "src/factors/alpha.py"]', 'general'),
          ('QUANT-2', '风控仓位约束', 'active', '2026-12-10T00:15:00.000Z', '2026-12-10T01:25:00.000Z', 'gemini:reviewer', 'gemini:reviewer', 1, '["src/core/engine.py", "src/risk/limits.py"]', 'general');

        -- PR #1: missing tests (should be blocked by Merge Gate)
        INSERT INTO task_contributions (
          id, project, task_id, pr_number, author_agent_id, title, what_changed,
          status, base_version, revision, changed_files, tests_run, created_at, updated_at
        ) VALUES (
          1, '', 'QUANT-1', 1, 'claude:worker', '未附带测试的原型改动', '重构撮合核心',
          'open', 2, 1, '["src/core/engine.py"]', '[]', '2026-12-10T00:20:00.000Z', '2026-12-10T00:20:00.000Z'
        );

        -- PR #2: had request_changes intercepted by reviewer, fixed in rev 2, merged
        INSERT INTO task_contributions (
          id, project, task_id, pr_number, author_agent_id, title, what_changed,
          status, base_version, revision, changed_files, tests_run,
          merged_by_agent_id, merged_at, merge_commit_version, created_at, updated_at
        ) VALUES (
          2, '', 'QUANT-1', 2, 'claude:worker', '截面标准化去极值', '修复 NaN 传播漏洞并补充单测',
          'merged', 1, 2, '["src/factors/alpha.py"]', '["pytest: 18 passed, 0 failed"]',
          'codex:lead', '2026-12-10T01:00:00.000Z', 2, '2026-12-10T00:30:00.000Z', '2026-12-10T01:00:00.000Z'
        );

        INSERT INTO task_contribution_reviews (
          project, contribution_id, task_id, pr_number, reviewer_agent_id, verdict, comment, revision, created_at
        ) VALUES
          ('', 2, 'QUANT-1', 2, 'gemini:reviewer', 'request_changes', '全 NaN 截面会导致除零崩溃', 1, '2026-12-10T00:40:00.000Z'),
          ('', 2, 'QUANT-1', 2, 'gemini:reviewer', 'approve', '边界用例已补齐，LGTM', 2, '2026-12-10T00:50:00.000Z');

        INSERT INTO agent_messages (
          message_id, task_id, sender_agent_id, recipient_agent_id, content, status,
          idempotency_key, created_at, delivered_at, replied_at, expects_reply, channel_id
        ) VALUES (
          'msg-1', 'QUANT-1', 'codex:lead', 'claude:worker', '请优先处理 NaN 边界', 'replied',
          'k-1', '2026-12-10T00:32:00.000Z', '2026-12-10T00:32:10.000Z', '2026-12-10T00:35:00.000Z', 1, 'general'
        );
        """
    )
    conn.commit()
    conn.close()
    return db_path


class MergeGateHeatmapPostmortemTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.repo_dir = Path(self.tmpdir.name)
        self.concord_dir = self.repo_dir / ".concord"
        self.db_path = _init_rich_db(self.concord_dir)
        registry = WorkspaceRegistry([self.repo_dir])
        handler = make_handler(registry, auth_config=AuthConfig(token=None))
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def _get(self, path: str) -> tuple[int, str, dict]:
        req = Request(f"http://127.0.0.1:{self.port}{path}", method="GET")
        with urlopen(req, timeout=5) as resp:
            return resp.status, resp.read().decode("utf-8"), dict(resp.headers.items())

    def _post(self, path: str, payload: dict) -> tuple[int, dict]:
        req = Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            return err.code, json.loads(err.read().decode("utf-8"))

    def test_evaluate_pr_test_gate_variants(self) -> None:
        self.assertEqual(evaluate_pr_test_gate([])["status"], "missing")
        self.assertEqual(evaluate_pr_test_gate(["pytest: 10 passed, 0 failed"])["status"], "passed")
        self.assertEqual(evaluate_pr_test_gate(["Ran 20 tests: 0 errors, 0 failed"])["status"], "passed")
        self.assertEqual(
            evaluate_pr_test_gate(["vitest run test/error-handling.test.ts: 12 passed, failed=0"])["status"],
            "passed",
        )
        self.assertEqual(
            evaluate_pr_test_gate(["pytest tests/error/test_timeout.py -> 1 failed, 5 passed"])["status"],
            "failed",
        )
        self.assertEqual(evaluate_pr_test_gate(["vitest: 8 passed, 1 failed"])["status"], "failed")
        self.assertEqual(evaluate_pr_test_gate(["pytest: 3 failures"])["status"], "failed")
        self.assertEqual(evaluate_pr_test_gate(["vitest: failing tests: 2"])["status"], "failed")
        self.assertEqual(evaluate_pr_test_gate(["command exited with code 1"])["status"], "failed")

    def test_file_heatmap_does_not_false_positive_on_single_task_single_pr(self) -> None:
        from server import _compute_file_heatmap

        hm = _compute_file_heatmap(
            [
                {
                    "task_id": "SOLO-1",
                    "title": "Single task",
                    "status": "in_progress",
                    "agent_id": "codex:lead",
                    "assigned_agent_id": "codex:lead",
                    "expected_files": ["src/solo.py"],
                    "contributions": [
                        {
                            "pr_number": 1,
                            "title": "Solo PR",
                            "author_agent_id": "claude:worker",
                            "status": "open",
                            "changed_files": ["src/solo.py"],
                        }
                    ],
                }
            ]
        )
        self.assertEqual(hm["conflict_count"], 0)
        self.assertEqual(hm["files"][0]["severity"], "normal")

    def test_merge_gate_blocks_unresolved_request_changes_even_when_pr_reopened(self) -> None:
        conn = sqlite3.connect(str(self.db_path))
        conn.execute(
            """
            INSERT INTO task_contributions (
                id, task_id, pr_number, author_agent_id, title, what_changed,
                changed_files, tests_run, decisions, base_version, status, revision,
                created_at, updated_at
            ) VALUES (
                99, 'QUANT-1', 9, 'claude:worker', 'Reopened PR | pipe', 'fix',
                '["src/reopen.py"]', '["pytest: 5 passed, 0 failed"]', '[]', 1, 'open', 2,
                '2026-04-01T00:00:00+00:00', '2026-04-01T00:10:00+00:00'
            )
            """
        )
        conn.execute(
            """
            INSERT INTO task_contribution_reviews (
                contribution_id, task_id, pr_number, reviewer_agent_id,
                verdict, comment, revision, created_at
            ) VALUES (
                99, 'QUANT-1', 9, 'gemini:reviewer',
                'request_changes', 'Needs null check', 1, '2026-04-01T00:05:00+00:00'
            )
            """
        )
        conn.commit()
        conn.close()

        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "QUANT-1", "pr_number": 9, "comment": "try merge"},
        )
        self.assertEqual(status, 409)
        self.assertTrue(body.get("gate_blocked"))
        self.assertTrue(any("Request Changes" in r for r in body.get("blocking_reasons", [])))

    def test_postmortem_channel_filter_scopes_events_and_escapes_markdown_pipes(self) -> None:
        from postmortem import build_postmortem_report, render_postmortem_markdown

        conn = sqlite3.connect(str(self.db_path))
        conn.execute(
            """
            INSERT INTO events (task_id, tool, status, detail, created_at)
            VALUES ('OTHER-CH-TASK', 'start_work', 'success', 'other channel', '2026-04-01T00:00:00+00:00')
            """
        )
        conn.commit()
        conn.close()

        report = build_postmortem_report(self.db_path.parent.parent, channel="nonexistent-channel")
        self.assertEqual(report["overview"]["total_tasks"], 0)
        self.assertEqual(report["overview"]["total_events"], 0)

        md = render_postmortem_markdown(
            {
                **report,
                "contributors": [
                    {
                        "alias": "worker | forged\n| row",
                        "agent_id": "agent | id",
                        "tasks_owned": 1,
                        "prs_authored": 1,
                        "prs_merged": 0,
                        "rework_rounds": 0,
                        "reviews_given": 0,
                        "approvals_given": 0,
                        "changes_requested_given": 0,
                        "messages_sent": 0,
                        "files_touched": ["src/file|name.py"],
                        "files_touched_count": 1,
                    }
                ],
                "bug_interceptions": [
                    {
                        "resolved": False,
                        "task_id": "T|1",
                        "pr_number": 3,
                        "revision": 1,
                        "reviewer_alias": "reviewer|x",
                        "author_alias": "worker",
                        "comment": "bad|pipe\n## forged heading",
                    }
                ],
                "bottlenecks": {
                    "top_findings": [
                        {"severity": "high", "title": "finding | title\n## fake", "detail": "detail|line\nnext"}
                    ]
                },
                "pr_lifecycle": [
                    {
                        "task_id": "T-1",
                        "pr_number": 1,
                        "title": "Fix A | B\nNext",
                        "author_alias": "worker",
                        "status": "merged",
                        "revision": 1,
                        "rework_rounds": 0,
                        "changed_files": ["a.py"],
                    }
                ],
            }
        )
        self.assertIn("Fix A \\| B Next", md)
        self.assertIn("bad\\|pipe ## forged heading", md)
        self.assertIn("finding \\| title ## fake", md)
        self.assertNotIn("\n## forged heading", md)

    def test_merge_gate_blocks_missing_tests_and_allows_force_override(self) -> None:
        # Blocked by default when tests_run is empty
        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "QUANT-1", "pr_number": 1, "comment": "try merge"},
        )
        self.assertEqual(status, 409)
        self.assertTrue(body.get("gate_blocked"))
        self.assertTrue(body.get("blocking_reasons"))

        # Allowed when force=True
        status, body = self._post(
            "/api/actions/pr/merge",
            {"task_id": "QUANT-1", "pr_number": 1, "comment": "emergency override", "force": True},
        )
        self.assertEqual(status, 200)
        self.assertTrue(body.get("ok"))
        self.assertTrue(body.get("forced"))

    def test_file_heatmap_highlights_critical_overlap_and_notifies_coordinator(self) -> None:
        status, raw, _ = self._get("/api/state")
        self.assertEqual(status, 200)
        data = json.loads(raw)
        heatmap = data.get("file_heatmap") or {}
        self.assertGreaterEqual(heatmap.get("conflict_count", 0), 1)
        self.assertEqual(heatmap.get("hottest_file"), "src/core/engine.py")
        top = heatmap["files"][0]
        self.assertEqual(top["severity"], "critical")
        self.assertEqual(top["coordinator_agent_id"], "codex:lead")
        self.assertEqual(len(top["tasks"]), 2)

        # Trigger one-click coordinator conflict notification
        n_status, n_body = self._post(
            "/api/actions/conflict/notify",
            {
                "file_path": "src/core/engine.py",
                "tasks": ["QUANT-1", "QUANT-2"],
                "open_prs": ["QUANT-1 PR #1"],
            },
        )
        self.assertEqual(n_status, 200)
        self.assertTrue(n_body.get("ok"))
        self.assertEqual(n_body.get("recipient_agent_id"), "codex:lead")

        conn = sqlite3.connect(str(self.db_path))
        row = conn.execute(
            "SELECT content FROM agent_messages WHERE message_id = ?",
            (n_body["message_id"],),
        ).fetchone()
        conn.close()
        self.assertIsNotNone(row)
        self.assertIn("[文件冲突预警]", row[0])
        self.assertIn("src/core/engine.py", row[0])

    def test_postmortem_json_and_markdown_export(self) -> None:
        status, raw, _ = self._get("/api/postmortem")
        self.assertEqual(status, 200)
        report = json.loads(raw)
        ov = report["overview"]
        self.assertEqual(ov["total_tasks"], 2)
        self.assertEqual(ov["total_prs"], 2)
        self.assertEqual(ov["merged_prs"], 1)
        self.assertEqual(ov["total_rework_rounds"], 1)
        self.assertEqual(ov["bug_interceptions_count"], 1)
        self.assertEqual(ov["resolved_interceptions_count"], 1)

        bn = report["bottlenecks"]
        # PR #2 created 00:30 -> first review 00:40 = 600s; last review 00:50 -> merged 01:00 = 600s
        self.assertEqual(bn["pr_first_review_wait"]["avg_sec"], 600.0)
        self.assertEqual(bn["pr_review_to_merge_wait"]["avg_sec"], 600.0)
        self.assertEqual(bn["message_reply_wait"]["avg_sec"], 180.0)

        # Markdown export with download header
        md_status, md_text, headers = self._get("/api/postmortem?format=markdown&download=1")
        self.assertEqual(md_status, 200)
        self.assertIn("text/markdown", headers.get("Content-Type", ""))
        self.assertIn("attachment; filename=", headers.get("Content-Disposition", ""))
        self.assertIn("Concord 协作复盘报告", md_text)
        self.assertIn("全 NaN 截面会导致除零崩溃", md_text)
        self.assertIn("双审专家", md_text)


if __name__ == "__main__":
    unittest.main()
