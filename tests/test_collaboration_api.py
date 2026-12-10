import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import server


def _init_base_tables(conn: sqlite3.Connection) -> None:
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
          activity_at TEXT,
          summary_updated_at TEXT,
          execution_status TEXT
        );
        CREATE TABLE agent_endpoints (
          endpoint_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          provider TEXT,
          status TEXT NOT NULL,
          capabilities TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL,
          expires_at TEXT
        );
        CREATE TABLE tasks (
          project TEXT NOT NULL DEFAULT 'local',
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
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (project, task_id)
        );
        CREATE TABLE handoffs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT 'local',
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
          project TEXT NOT NULL DEFAULT 'local',
          task_id TEXT NOT NULL,
          tests_run TEXT NOT NULL DEFAULT '[]',
          guardrails_checked TEXT NOT NULL DEFAULT '[]',
          assumptions TEXT NOT NULL DEFAULT '[]',
          open_questions TEXT NOT NULL DEFAULT '[]',
          provenance TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_updates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT 'local',
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          content TEXT NOT NULL,
          agent TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE task_ownership_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT 'local',
          task_id TEXT NOT NULL,
          transition TEXT NOT NULL,
          actor_agent_id TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE agent_messages (
          message_id TEXT PRIMARY KEY,
          sender_agent_id TEXT NOT NULL,
          recipient_agent_id TEXT NOT NULL,
          content TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT 'local',
          task_id TEXT,
          tool TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT,
          created_at TEXT NOT NULL
        );
        """
    )


def _init_collaboration_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE task_collaborators (
          project TEXT NOT NULL DEFAULT 'local',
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
          project TEXT NOT NULL DEFAULT 'local',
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
          updated_at TEXT NOT NULL,
          UNIQUE (project, task_id, pr_number)
        );
        CREATE TABLE task_contribution_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project TEXT NOT NULL DEFAULT 'local',
          contribution_id INTEGER NOT NULL,
          task_id TEXT NOT NULL,
          pr_number INTEGER NOT NULL,
          reviewer_agent_id TEXT NOT NULL,
          verdict TEXT NOT NULL,
          comment TEXT NOT NULL,
          revision INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        """
    )


class CollaborationApiTests(unittest.TestCase):
    def test_legacy_db_without_collaboration_tables_loads_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            concord_dir = repo / ".concord"
            concord_dir.mkdir()
            conn = sqlite3.connect(concord_dir / "concord.db")
            _init_base_tables(conn)
            ts = "2026-12-09T12:00:00Z"
            conn.execute(
                "INSERT INTO tasks (task_id, title, status, agent_id, version, created_at, updated_at) "
                "VALUES ('TASK-1', '遗留单人任务', 'active', 'codex:owner', 1, ?, ?)",
                (ts, ts),
            )
            conn.commit()
            conn.close()

            state = server.load_concord_state(repo)
            self.assertEqual(len(state["tasks"]), 1)
            task = state["tasks"][0]
            self.assertEqual(task["collaborators"], [])
            self.assertEqual(task["contributions"], [])
            self.assertEqual(task["open_contributions_count"], 0)
            self.assertEqual(state["collaboration_summary"]["total_prs"], 0)

    def test_loads_collaborators_prs_and_latest_review_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            concord_dir = repo / ".concord"
            concord_dir.mkdir()
            conn = sqlite3.connect(concord_dir / "concord.db")
            _init_base_tables(conn)
            _init_collaboration_tables(conn)
            ts = "2026-12-09T12:00:00Z"
            conn.execute(
                "INSERT INTO tasks (task_id, title, status, agent_id, version, expected_files, created_at, updated_at) "
                "VALUES ('TASK-PR', '多人协作核心任务', 'active', 'codex:owner', 2, ?, ?, ?)",
                (json.dumps(["src/core.ts"]), ts, ts),
            )
            conn.execute(
                "INSERT INTO task_collaborators (task_id, agent_id, role, branch, joined_at, updated_at) "
                "VALUES ('TASK-PR', 'claude:worker', 'contributor', 'feat/worker', ?, ?), "
                "('TASK-PR', 'gemini:rev', 'reviewer', NULL, ?, ?)",
                (ts, ts, ts, ts),
            )
            # PR #1 merged
            conn.execute(
                "INSERT INTO task_contributions (id, task_id, pr_number, author_agent_id, title, what_changed, "
                "status, base_version, revision, changed_files, decisions, merged_by_agent_id, merged_at, "
                "merge_commit_version, created_at, updated_at) "
                "VALUES (1, 'TASK-PR', 1, 'claude:worker', '补充核心算子', '实现核心特征标准化', 'merged', "
                "1, 2, ?, ?, 'codex:owner', ?, 2, ?, ?)",
                (json.dumps(["src/norm.ts"]), json.dumps(["采用 MAD 截断"]), ts, ts, ts),
            )
            # PR #2 open with request_changes -> approve override
            conn.execute(
                "INSERT INTO task_contributions (id, task_id, pr_number, author_agent_id, title, what_changed, "
                "status, base_version, revision, changed_files, created_at, updated_at) "
                "VALUES (2, 'TASK-PR', 2, 'claude:worker', '补齐边界单测', '新增全 NaN 测试用例', 'approved', "
                "2, 2, ?, ?, ?)",
                (json.dumps(["test/norm.test.ts"]), ts, ts),
            )
            conn.execute(
                "INSERT INTO task_contribution_reviews (contribution_id, task_id, pr_number, reviewer_agent_id, verdict, comment, revision, created_at) "
                "VALUES (2, 'TASK-PR', 2, 'gemini:rev', 'request_changes', '缺少空数组用例', 1, ?), "
                "(2, 'TASK-PR', 2, 'gemini:rev', 'approve', '修订后边界覆盖完备，LGTM', 2, ?)",
                (ts, ts),
            )
            conn.commit()
            conn.close()

            state = server.load_concord_state(repo)
            task = state["tasks"][0]
            self.assertEqual(len(task["collaborators"]), 2)
            self.assertEqual(len(task["contributions"]), 2)
            self.assertEqual(task["open_contributions_count"], 1)

            pr2 = task["contributions"][0]  # ordered by pr_number DESC
            self.assertEqual(pr2["pr_number"], 2)
            self.assertEqual(pr2["review_summary"]["approved_by"], ["gemini:rev"])
            self.assertEqual(pr2["review_summary"]["changes_requested_by"], [])
            self.assertTrue(pr2["review_summary"]["mergeable"])
            self.assertEqual(len(pr2["reviews"]), 2)

            summary = state["collaboration_summary"]
            self.assertEqual(summary["collaborative_tasks"], 1)
            self.assertEqual(summary["total_prs"], 2)
            self.assertEqual(summary["open_prs"], 1)
            self.assertEqual(summary["approved_prs"], 1)
            self.assertEqual(summary["merged_prs"], 1)


if __name__ == "__main__":
    unittest.main()
