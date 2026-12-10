"""Human-in-the-Loop (HITL) write actions for the Concord Dashboard console.

Each action performs an atomic, validated SQLite transaction against `.concord/concord.db`
and records an audit entry in the `events` table so live SSE watchers and agents pick up
changes immediately.
"""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

HUMAN_AGENT_ID = "human:dashboard"
DEFAULT_HUMAN_ALIAS = "人类控制台"
VALID_PR_VERDICTS = ("approve", "request_changes", "comment")
MAX_TEXT_LEN = 8000


class ConsoleActionError(Exception):
    """Structured error mapped directly to an HTTP status + JSON error payload."""

    def __init__(self, status_code: int, message: str, *, extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.extra = extra or {}


_FAIL_TOKEN_RE = re.compile(r"\b(fail(?:ed|ures?|ing)?|error|errored|err|broken|crashed|panic|timed?\s*out)\b|exit(?:ed)?(?:\s+(?:with\s+)?code)?\s*[1-9]\d*|失败|报错|未通过|异常|超时", re.IGNORECASE)
_ZERO_FAIL_RE = re.compile(
    r"\b(?:0\s+(?:failed|failures?|errors?|err)|(?:failed|failures?|errors?)\s*[:=]\s*0)\b|0\s*(?:个)?(?:失败|报错|异常)",
    re.IGNORECASE,
)
_FILE_PATH_RE = re.compile(
    r"(?:[\w.@~-]+/[\w./@-]+|\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|cpp|cc|c|h|hpp)\b)",
    re.IGNORECASE,
)


def _parse_json_str_list(raw: Any) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    try:
        parsed = json.loads(str(raw))
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    except (ValueError, TypeError):
        pass
    return []


def evaluate_pr_test_gate(tests_run: Any) -> dict[str, Any]:
    """Evaluate PR test evidence (`tests_run`) for Merge Gate readiness."""
    entries = _parse_json_str_list(tests_run)
    if not entries:
        return {
            "status": "missing",
            "test_count": 0,
            "passing_count": 0,
            "failing_entries": [],
            "reason": "PR 尚未附带 tests_run 测试通过凭证。",
        }
    failing: list[str] = []
    for entry in entries:
        cleaned = _ZERO_FAIL_RE.sub(" ", _FILE_PATH_RE.sub(" ", entry))
        if _FAIL_TOKEN_RE.search(cleaned):
            failing.append(entry)
    passing_count = len(entries) - len(failing)
    if failing:
        return {
            "status": "failed",
            "test_count": len(entries),
            "passing_count": passing_count,
            "failing_entries": failing,
            "reason": f"PR 附带的测试记录包含 {len(failing)} 项失败：{failing[0][:120]}",
        }
    return {
        "status": "passed",
        "test_count": len(entries),
        "passing_count": passing_count,
        "failing_entries": [],
        "reason": f"已附带 {len(entries)} 项测试通过凭证。",
    }


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso_utc(dt: datetime | None = None) -> str:
    target = dt or _utc_now()
    return target.strftime("%Y-%m-%dT%H:%M:%S.") + f"{target.microsecond // 1000:03d}Z"


def _open_rw(repo_or_concord_dir: Path) -> sqlite3.Connection:
    direct = repo_or_concord_dir / "concord.db"
    nested = repo_or_concord_dir / ".concord" / "concord.db"
    db_path = direct if direct.is_file() else nested
    if not db_path.is_file():
        raise ConsoleActionError(404, "当前工作区尚未初始化 concord.db")
    conn = sqlite3.connect(str(db_path), timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table,),
    ).fetchone()
    return row is not None


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    if not _table_exists(conn, table):
        return set()
    return {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}


def _record_event(
    conn: sqlite3.Connection,
    *,
    tool: str,
    status: str,
    detail: str,
    created_at: str,
    task_id: str | None = None,
    channel_id: str = "general",
    project: str = "",
) -> None:
    cols = _table_columns(conn, "events")
    if not cols:
        return
    names = ["task_id", "tool", "status", "detail", "created_at"]
    values: list[Any] = [task_id, tool, status, detail, created_at]
    if "channel_id" in cols:
        names.append("channel_id")
        values.append(channel_id or "general")
    if "project" in cols:
        names.append("project")
        values.append(project)
    placeholders = ", ".join("?" for _ in names)
    conn.execute(
        f"INSERT INTO events ({', '.join(names)}) VALUES ({placeholders})",
        values,
    )


def _ensure_human_agent(
    conn: sqlite3.Connection,
    *,
    now: str,
    alias: str = DEFAULT_HUMAN_ALIAS,
) -> None:
    """Ensure `human:dashboard` exists in `agents` to satisfy FKs without cluttering live roster."""
    cols = _table_columns(conn, "agents")
    if not cols:
        return
    clean_alias = (alias or DEFAULT_HUMAN_ALIAS).strip()[:64] or DEFAULT_HUMAN_ALIAS
    existing = conn.execute(
        "SELECT agent_id FROM agents WHERE agent_id = ?",
        (HUMAN_AGENT_ID,),
    ).fetchone()
    if existing is not None:
        updates = ["last_seen = ?"]
        params: list[Any] = [now]
        if "alias" in cols:
            updates.append("alias = ?")
            params.append(clean_alias)
        if "is_ephemeral" in cols:
            updates.append("is_ephemeral = 1")
        if "archived_at" in cols:
            updates.append("archived_at = COALESCE(archived_at, ?)")
            params.append(now)
        if "left_at" in cols:
            updates.append("left_at = COALESCE(left_at, ?)")
            params.append(now)
        params.append(HUMAN_AGENT_ID)
        conn.execute(f"UPDATE agents SET {', '.join(updates)} WHERE agent_id = ?", params)
        return

    fields: dict[str, Any] = {
        "agent_id": HUMAN_AGENT_ID,
        "kind": "human",
        "owner": "human",
        "status": "idle",
        "first_seen": now,
        "last_seen": now,
    }
    if "alias" in cols:
        fields["alias"] = clean_alias
    if "heartbeat_at" in cols:
        fields["heartbeat_at"] = now
    if "activity_at" in cols:
        fields["activity_at"] = now
    if "execution_status" in cols:
        fields["execution_status"] = "not_executing"
    if "channel_id" in cols:
        fields["channel_id"] = "general"
    if "is_ephemeral" in cols:
        fields["is_ephemeral"] = 1
    if "archived_at" in cols:
        fields["archived_at"] = now
    if "left_at" in cols:
        fields["left_at"] = now

    names = list(fields.keys())
    placeholders = ", ".join("?" for _ in names)
    conn.execute(
        f"INSERT INTO agents ({', '.join(names)}) VALUES ({placeholders})",
        [fields[k] for k in names],
    )


def _lookup_task_channel(conn: sqlite3.Connection, task_id: str | None) -> str:
    if not task_id:
        return "general"
    cols = _table_columns(conn, "tasks")
    if "channel_id" not in cols:
        return "general"
    row = conn.execute("SELECT channel_id FROM tasks WHERE task_id = ?", (task_id,)).fetchone()
    if row and row["channel_id"]:
        return str(row["channel_id"])
    return "general"


def review_pr(
    concord_dir: Path,
    *,
    task_id: str,
    pr_number: int,
    verdict: str,
    comment: str = "",
    reviewer_alias: str = DEFAULT_HUMAN_ALIAS,
) -> dict[str, Any]:
    """Record a human PR review (approve / request_changes / comment) and update PR status."""
    clean_task_id = str(task_id or "").strip()
    clean_verdict = str(verdict or "").strip().lower()
    clean_comment = str(comment or "").strip()
    if not clean_task_id:
        raise ConsoleActionError(400, "缺少 task_id")
    if not isinstance(pr_number, int) or isinstance(pr_number, bool) or pr_number < 1:
        raise ConsoleActionError(400, "pr_number 必须是大于 0 的整数")
    if clean_verdict not in VALID_PR_VERDICTS:
        raise ConsoleActionError(400, f"verdict 必须是 {', '.join(VALID_PR_VERDICTS)} 之一")
    if len(clean_comment) > MAX_TEXT_LEN:
        raise ConsoleActionError(400, f"评审意见过长（最多 {MAX_TEXT_LEN} 字）")
    if not clean_comment:
        if clean_verdict == "approve":
            clean_comment = "Approved via Concord Dashboard"
        else:
            raise ConsoleActionError(400, "打回修改或评论时请填写评审说明")

    now = _iso_utc()
    conn = _open_rw(concord_dir)
    try:
        with conn:
            if not _table_exists(conn, "task_contributions") or not _table_exists(
                conn, "task_contribution_reviews"
            ):
                raise ConsoleActionError(409, "当前数据库尚未升级到支持 PR 协作的 schema（v25+）")

            pr_row = conn.execute(
                "SELECT * FROM task_contributions WHERE task_id = ? AND pr_number = ?",
                (clean_task_id, pr_number),
            ).fetchone()
            if pr_row is None:
                raise ConsoleActionError(404, f"未找到 {clean_task_id} 的 PR #{pr_number}")

            cur_status = str(pr_row["status"])
            if cur_status in ("merged", "closed"):
                raise ConsoleActionError(409, f"PR #{pr_number} 当前状态为 {cur_status}，无法继续评审")

            _ensure_human_agent(conn, now=now, alias=reviewer_alias)

            project = str(pr_row["project"] or "")
            revision = int(pr_row["revision"] or 1)
            next_status = cur_status
            if clean_verdict == "approve":
                next_status = "approved"
            elif clean_verdict == "request_changes":
                next_status = "changes_requested"

            cur = conn.execute(
                """
                INSERT INTO task_contribution_reviews (
                  project, contribution_id, task_id, pr_number, reviewer_agent_id,
                  verdict, comment, revision, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project,
                    int(pr_row["id"]),
                    clean_task_id,
                    pr_number,
                    HUMAN_AGENT_ID,
                    clean_verdict,
                    clean_comment,
                    revision,
                    now,
                ),
            )
            review_id = int(cur.lastrowid or 0)

            conn.execute(
                "UPDATE task_contributions SET status = ?, updated_at = ? WHERE id = ?",
                (next_status, now, int(pr_row["id"])),
            )

            channel_id = _lookup_task_channel(conn, clean_task_id)
            _record_event(
                conn,
                tool="dashboard_pr_review",
                status="success",
                task_id=clean_task_id,
                channel_id=channel_id,
                project=project,
                detail=json.dumps(
                    {
                        "pr_number": pr_number,
                        "verdict": clean_verdict,
                        "status": next_status,
                        "reviewer": HUMAN_AGENT_ID,
                        "comment": clean_comment[:240],
                    },
                    ensure_ascii=False,
                ),
                created_at=now,
            )

            return {
                "ok": True,
                "action": "pr_review",
                "task_id": clean_task_id,
                "pr_number": pr_number,
                "review_id": review_id,
                "verdict": clean_verdict,
                "status": next_status,
                "updated_at": now,
            }
    finally:
        conn.close()


def merge_pr(
    concord_dir: Path,
    *,
    task_id: str,
    pr_number: int,
    comment: str = "",
    reviewer_alias: str = DEFAULT_HUMAN_ALIAS,
    force: bool = False,
) -> dict[str, Any]:
    """Merge an open/approved PR directly from the Dashboard with the test gate enforced.

    Only `force=True` can override test or unresolved-review blockers, and the
    force decision is recorded in the audit event.
    """
    clean_task_id = str(task_id or "").strip()
    clean_comment = str(comment or "").strip()
    if not clean_task_id:
        raise ConsoleActionError(400, "缺少 task_id")
    if not isinstance(pr_number, int) or isinstance(pr_number, bool) or pr_number < 1:
        raise ConsoleActionError(400, "pr_number 必须是大于 0 的整数")
    if len(clean_comment) > MAX_TEXT_LEN:
        raise ConsoleActionError(400, f"合并说明过长（最多 {MAX_TEXT_LEN} 字）")

    now = _iso_utc()
    conn = _open_rw(concord_dir)
    try:
        with conn:
            if not _table_exists(conn, "task_contributions"):
                raise ConsoleActionError(409, "当前数据库尚未升级到支持 PR 协作的 schema（v25+）")

            pr_row = conn.execute(
                "SELECT * FROM task_contributions WHERE task_id = ? AND pr_number = ?",
                (clean_task_id, pr_number),
            ).fetchone()
            if pr_row is None:
                raise ConsoleActionError(404, f"未找到 {clean_task_id} 的 PR #{pr_number}")

            cur_status = str(pr_row["status"])
            if cur_status == "merged":
                raise ConsoleActionError(409, f"PR #{pr_number} 已经合并")
            if cur_status == "closed":
                raise ConsoleActionError(409, f"PR #{pr_number} 已关闭，无法合并")

            test_gate = evaluate_pr_test_gate(pr_row["tests_run"] if "tests_run" in pr_row.keys() else "[]")
            blocking_reasons: list[str] = []
            unresolved_reviewers: list[str] = []
            if _table_exists(conn, "task_contribution_reviews"):
                rev_rows = conn.execute(
                    "SELECT reviewer_agent_id, verdict FROM task_contribution_reviews "
                    "WHERE contribution_id = ? ORDER BY created_at ASC, id ASC",
                    (int(pr_row["id"]),),
                ).fetchall()
                latest_verdict: dict[str, str] = {}
                for rv in rev_rows:
                    v = str(rv["verdict"] or "")
                    if v in ("approve", "request_changes"):
                        latest_verdict[str(rv["reviewer_agent_id"])] = v
                unresolved_reviewers = [r for r, v in latest_verdict.items() if v == "request_changes"]
            if cur_status == "changes_requested" or unresolved_reviewers:
                if unresolved_reviewers:
                    blocking_reasons.append(
                        f"PR 仍有未解决的 Request Changes 评审意见（{', '.join(unresolved_reviewers)}）。"
                    )
                else:
                    blocking_reasons.append("PR 仍有未解决的 Request Changes 评审意见。")
            if test_gate["status"] != "passed":
                blocking_reasons.append(test_gate["reason"])
            if blocking_reasons and not force:
                raise ConsoleActionError(
                    409,
                    f"Merge Gate 拦截：{' '.join(blocking_reasons)}（可先补充测试/修改后合并，或勾选强制合并）",
                    extra={
                        "gate_blocked": True,
                        "blocking_reasons": blocking_reasons,
                        "test_gate": test_gate,
                    },
                )

            _ensure_human_agent(conn, now=now, alias=reviewer_alias)

            project = str(pr_row["project"] or "")
            task_cols = _table_columns(conn, "tasks")
            next_version = int(pr_row["base_version"] or 1) + 1
            if "version" in task_cols:
                trow = conn.execute(
                    "SELECT version FROM tasks WHERE task_id = ?",
                    (clean_task_id,),
                ).fetchone()
                if trow is not None and trow["version"] is not None:
                    next_version = int(trow["version"]) + 1
                conn.execute(
                    "UPDATE tasks SET version = ?, updated_at = ? WHERE task_id = ?",
                    (next_version, now, clean_task_id),
                )

            conn.execute(
                """
                UPDATE task_contributions
                SET status = 'merged',
                    merged_by_agent_id = ?,
                    merged_at = ?,
                    merge_commit_version = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (HUMAN_AGENT_ID, now, next_version, now, int(pr_row["id"])),
            )

            if clean_comment and _table_exists(conn, "task_contribution_reviews"):
                conn.execute(
                    """
                    INSERT INTO task_contribution_reviews (
                      project, contribution_id, task_id, pr_number, reviewer_agent_id,
                      verdict, comment, revision, created_at
                    ) VALUES (?, ?, ?, ?, ?, 'comment', ?, ?, ?)
                    """,
                    (
                        project,
                        int(pr_row["id"]),
                        clean_task_id,
                        pr_number,
                        HUMAN_AGENT_ID,
                        clean_comment,
                        int(pr_row["revision"] or 1),
                        now,
                    ),
                )

            channel_id = _lookup_task_channel(conn, clean_task_id)
            _record_event(
                conn,
                tool="dashboard_pr_merge",
                status="success",
                task_id=clean_task_id,
                channel_id=channel_id,
                project=project,
                detail=json.dumps(
                    {
                        "pr_number": pr_number,
                        "merged_by": HUMAN_AGENT_ID,
                        "merge_commit_version": next_version,
                        "forced": bool(force),
                        "test_gate": test_gate["status"],
                        "require_tests": True,
                    },
                    ensure_ascii=False,
                ),
                created_at=now,
            )

            return {
                "ok": True,
                "action": "pr_merge",
                "task_id": clean_task_id,
                "pr_number": pr_number,
                "status": "merged",
                "merge_commit_version": next_version,
                "merged_at": now,
                "forced": bool(force),
                "test_gate": test_gate,
            }
    finally:
        conn.close()


def steer_agent(
    concord_dir: Path,
    *,
    recipient_agent_id: str,
    content: str,
    task_id: str | None = None,
    channel_id: str | None = None,
    expects_reply: bool = True,
    sender_alias: str = DEFAULT_HUMAN_ALIAS,
) -> dict[str, Any]:
    """Queue a durable Prompt / Steer directive to an agent via `agent_messages`."""
    clean_recipient = str(recipient_agent_id or "").strip()
    clean_content = str(content or "").strip()
    if not clean_recipient:
        raise ConsoleActionError(400, "缺少目标 recipient_agent_id")
    if clean_recipient == HUMAN_AGENT_ID:
        raise ConsoleActionError(400, "不能向控制台自身发送指令")
    if not clean_content:
        raise ConsoleActionError(400, "指令内容不能为空")
    if len(clean_content) > MAX_TEXT_LEN:
        raise ConsoleActionError(400, f"指令内容过长（最多 {MAX_TEXT_LEN} 字）")

    now_dt = _utc_now()
    now = _iso_utc(now_dt)
    expires_at = _iso_utc(now_dt + timedelta(hours=24))
    message_id = f"msg_{uuid.uuid4().hex[:16]}"
    idem_key = f"dash-steer-{uuid.uuid4().hex}"

    conn = _open_rw(concord_dir)
    try:
        with conn:
            if not _table_exists(conn, "agent_messages"):
                raise ConsoleActionError(409, "当前数据库缺少 agent_messages 表")

            target = conn.execute(
                "SELECT * FROM agents WHERE agent_id = ?",
                (clean_recipient,),
            ).fetchone()
            if target is None:
                raise ConsoleActionError(404, f"未找到目标智能体 {clean_recipient}")

            _ensure_human_agent(conn, now=now, alias=sender_alias)

            resolved_task_id: str | None = None
            clean_task_id = str(task_id or "").strip()
            if clean_task_id:
                trow = conn.execute(
                    "SELECT task_id FROM tasks WHERE task_id = ?",
                    (clean_task_id,),
                ).fetchone()
                if trow is not None:
                    resolved_task_id = clean_task_id

            target_keys = set(target.keys())
            resolved_channel = (
                str(channel_id or "").strip()
                or (str(target["channel_id"]) if "channel_id" in target_keys and target["channel_id"] else "")
                or "general"
            )
            if resolved_channel == "all":
                resolved_channel = "general"

            msg_cols = _table_columns(conn, "agent_messages")
            # Migration 015+ uses status='sent'; legacy pre-015 uses status='pending'.
            initial_status = "sent" if "expires_at" in msg_cols else "pending"
            fields: dict[str, Any] = {
                "message_id": message_id,
                "task_id": resolved_task_id,
                "sender_agent_id": HUMAN_AGENT_ID,
                "recipient_agent_id": clean_recipient,
                "content": clean_content,
                "delivery_mode": "steer",
                "status": initial_status,
                "idempotency_key": idem_key,
                "created_at": now,
            }
            if "expires_at" in msg_cols:
                fields["expires_at"] = expires_at
            if "expects_reply" in msg_cols:
                fields["expects_reply"] = 1 if expects_reply else 0
            if "channel_id" in msg_cols:
                fields["channel_id"] = resolved_channel
            if "project" in msg_cols:
                fields["project"] = ""

            names = list(fields.keys())
            placeholders = ", ".join("?" for _ in names)
            conn.execute(
                f"INSERT INTO agent_messages ({', '.join(names)}) VALUES ({placeholders})",
                [fields[k] for k in names],
            )

            if _table_exists(conn, "agent_message_events"):
                event_name = "sent" if initial_status == "sent" else "accepted"
                conn.execute(
                    """
                    INSERT INTO agent_message_events (message_id, event, detail, created_at)
                    VALUES (?, ?, ?, ?)
                    """,
                    (message_id, event_name, "human dashboard steer", now),
                )

            _record_event(
                conn,
                tool="dashboard_steer",
                status="success",
                task_id=resolved_task_id,
                channel_id=resolved_channel,
                detail=json.dumps(
                    {
                        "message_id": message_id,
                        "recipient_agent_id": clean_recipient,
                        "expects_reply": bool(expects_reply),
                        "preview": clean_content[:200],
                    },
                    ensure_ascii=False,
                ),
                created_at=now,
            )

            return {
                "ok": True,
                "action": "agent_steer",
                "message_id": message_id,
                "recipient_agent_id": clean_recipient,
                "channel_id": resolved_channel,
                "status": initial_status,
                "created_at": now,
            }
    finally:
        conn.close()


def archive_channel(
    concord_dir: Path,
    *,
    channel_id: str,
    archived: bool = True,
) -> dict[str, Any]:
    """Archive (or restore) a workspace channel in the `channels` table."""
    clean_channel = str(channel_id or "").strip()
    if not clean_channel or clean_channel == "all":
        raise ConsoleActionError(400, "缺少有效的 channel_id")
    if not re.fullmatch(r"[\w][\w.-]{0,63}", clean_channel):
        raise ConsoleActionError(400, "channel_id 只能包含字母、数字、下划线、点或连字符（最长 64 字符）")
    if archived and clean_channel == "general":
        raise ConsoleActionError(400, "默认频道 #general 不允许归档")

    now = _iso_utc()
    target_status = "archived" if archived else "active"
    conn = _open_rw(concord_dir)
    try:
        with conn:
            if not _table_exists(conn, "channels"):
                raise ConsoleActionError(409, "当前数据库尚未升级到支持多频道的 schema（v23+）")

            existing = conn.execute(
                "SELECT channel_id, status FROM channels WHERE channel_id = ?",
                (clean_channel,),
            ).fetchone()
            if existing is None:
                conn.execute(
                    """
                    INSERT INTO channels (project, channel_id, name, description, status, created_at, archived_at)
                    VALUES ('', ?, ?, NULL, ?, ?, ?)
                    """,
                    (clean_channel, clean_channel, target_status, now, now if archived else None),
                )
            else:
                if archived:
                    conn.execute(
                        """
                        UPDATE channels
                        SET status = 'archived', archived_at = COALESCE(archived_at, ?)
                        WHERE channel_id = ?
                        """,
                        (now, clean_channel),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE channels
                        SET status = 'active', archived_at = NULL
                        WHERE channel_id = ?
                        """,
                        (clean_channel,),
                    )

            _record_event(
                conn,
                tool="dashboard_channel_archive",
                status="success",
                channel_id=clean_channel,
                detail=json.dumps(
                    {"channel_id": clean_channel, "status": target_status},
                    ensure_ascii=False,
                ),
                created_at=now,
            )

            return {
                "ok": True,
                "action": "channel_archive",
                "channel_id": clean_channel,
                "status": target_status,
                "updated_at": now,
            }
    finally:
        conn.close()


def kick_agent(
    concord_dir: Path,
    *,
    agent_id: str,
    reason: str = "",
) -> dict[str, Any]:
    """Archive/dismiss a stale or disconnected agent session and mark its endpoint disconnected."""
    clean_agent = str(agent_id or "").strip()
    clean_reason = str(reason or "").strip()[:300]
    if not clean_agent:
        raise ConsoleActionError(400, "缺少 agent_id")
    if clean_agent == HUMAN_AGENT_ID:
        raise ConsoleActionError(400, "不能踢出控制台内置身份")

    now = _iso_utc()
    conn = _open_rw(concord_dir)
    try:
        with conn:
            agent_row = conn.execute(
                "SELECT * FROM agents WHERE agent_id = ?",
                (clean_agent,),
            ).fetchone()
            if agent_row is None:
                raise ConsoleActionError(404, f"未找到智能体会话 {clean_agent}")

            cols = _table_columns(conn, "agents")
            updates = ["status = 'idle'", "last_seen = ?"]
            params: list[Any] = [now]
            if "execution_status" in cols:
                updates.append("execution_status = 'not_executing'")
            if "left_at" in cols:
                updates.append("left_at = COALESCE(left_at, ?)")
                params.append(now)
            if "archived_at" in cols:
                updates.append("archived_at = COALESCE(archived_at, ?)")
                params.append(now)
            params.append(clean_agent)
            conn.execute(f"UPDATE agents SET {', '.join(updates)} WHERE agent_id = ?", params)

            if _table_exists(conn, "agent_endpoints"):
                conn.execute(
                    "UPDATE agent_endpoints SET status = 'disconnected', updated_at = ? WHERE agent_id = ?",
                    (now, clean_agent),
                )

            agent_keys = set(agent_row.keys())
            channel_id = (
                str(agent_row["channel_id"])
                if "channel_id" in agent_keys and agent_row["channel_id"]
                else "general"
            )
            _record_event(
                conn,
                tool="dashboard_agent_kick",
                status="success",
                channel_id=channel_id,
                detail=json.dumps(
                    {
                        "agent_id": clean_agent,
                        "reason": clean_reason or "kicked via dashboard",
                    },
                    ensure_ascii=False,
                ),
                created_at=now,
            )

            return {
                "ok": True,
                "action": "agent_kick",
                "agent_id": clean_agent,
                "status": "archived",
                "updated_at": now,
            }
    finally:
        conn.close()


def notify_conflict_coordinator(
    concord_dir: Path,
    *,
    file_path: str,
    tasks: list[str] | None = None,
    open_prs: list[str] | None = None,
    recipient_agent_id: str | None = None,
    note: str = "",
    channel_id: str | None = None,
    sender_alias: str = DEFAULT_HUMAN_ALIAS,
) -> dict[str, Any]:
    """Send a structured file-conflict warning steer message to the coordinator/lead agent."""
    clean_file = str(file_path or "").strip()
    if not clean_file:
        raise ConsoleActionError(400, "缺少冲突文件路径 file_path")
    clean_tasks = [str(t).strip() for t in (tasks or []) if str(t).strip()]
    clean_prs = [str(p).strip() for p in (open_prs or []) if str(p).strip()]
    clean_note = str(note or "").strip()

    resolved_recipient = str(recipient_agent_id or "").strip()
    resolved_task_id = clean_tasks[0] if clean_tasks else None
    resolved_channel = str(channel_id or "").strip() or None

    if not resolved_recipient:
        conn = _open_rw(concord_dir)
        try:
            if clean_tasks and _table_exists(conn, "tasks"):
                placeholders = ", ".join("?" for _ in clean_tasks)
                t_cols = _table_columns(conn, "tasks")
                sel = "task_id, agent_id, assigned_agent_id" + (", channel_id" if "channel_id" in t_cols else "")
                rows = conn.execute(
                    f"SELECT {sel} FROM tasks WHERE task_id IN ({placeholders})",
                    clean_tasks,
                ).fetchall()
                for r in rows:
                    cand = (r["assigned_agent_id"] if "assigned_agent_id" in r.keys() else None) or r["agent_id"]
                    if cand and str(cand).strip() != HUMAN_AGENT_ID:
                        resolved_recipient = str(cand).strip()
                        if not resolved_channel and "channel_id" in r.keys() and r["channel_id"]:
                            resolved_channel = str(r["channel_id"])
                        break
            if not resolved_recipient and _table_exists(conn, "agents"):
                a_cols = _table_columns(conn, "agents")
                where = "WHERE agent_id != ?"
                params: list[Any] = [HUMAN_AGENT_ID]
                if "archived_at" in a_cols:
                    where += " AND archived_at IS NULL"
                if "left_at" in a_cols:
                    where += " AND left_at IS NULL"
                arow = conn.execute(
                    f"SELECT agent_id FROM agents {where} ORDER BY last_seen DESC LIMIT 1",
                    params,
                ).fetchone()
                if arow:
                    resolved_recipient = str(arow["agent_id"])
        finally:
            conn.close()

    if not resolved_recipient:
        raise ConsoleActionError(404, "未找到可提醒的主控 Agent，请手动指定接收者")

    lines = [
        f"[文件冲突预警] 多个并行任务/PR 正在同时修改核心文件 `{clean_file}`：",
    ]
    if clean_tasks:
        lines.append(f"- 涉及任务：{', '.join(clean_tasks)}")
    if clean_prs:
        lines.append(f"- 涉及开放 PR：{', '.join(clean_prs)}")
    if clean_note:
        lines.append(f"- 补充说明：{clean_note}")
    lines.append("请主控 Agent 协调修改顺序或拆分接口边界，避免并行改崩同一模块。")
    content = "\n".join(lines)

    res = steer_agent(
        concord_dir,
        recipient_agent_id=resolved_recipient,
        content=content,
        task_id=resolved_task_id,
        channel_id=resolved_channel,
        expects_reply=False,
        sender_alias=sender_alias,
    )
    res["action"] = "conflict_notify"
    res["file_path"] = clean_file
    return res
