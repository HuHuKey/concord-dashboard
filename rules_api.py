#!/usr/bin/env python3
"""Per-Agent persistent rules, role templates, and session sync status API.

Schema and hashing rules mirror `concord-mcp/src/db/rules.ts` and
`concord-mcp/src/domain/rule-injection.ts` so both processes share the same
`.concord/concord.db` seamlessly.
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
from pathlib import Path
from typing import Any

from console_actions import (
    DEFAULT_HUMAN_ALIAS,
    ConsoleActionError,
    _iso_utc,
    _open_rw,
    _table_columns,
    _table_exists,
    steer_agent,
)

RULE_LENGTH_WARNING_THRESHOLD = 800
DEFAULT_PROJECT = ""
MAX_RULE_CONTENT_LEN = 16000
RULE_KEY_RE = re.compile(r"^[\w][\w.-]{0,63}$")

RULE_CLEARED_NOTICE = (
    "[Concord Rule Cleared] 原 Agent 专属规则已停用或清空，恢复仅遵循 AGENTS.md。"
)

RULES_TABLES_SQL = """
CREATE TABLE IF NOT EXISTS role_rules (
  project    TEXT NOT NULL DEFAULT 'local',
  role_key   TEXT NOT NULL,
  content    TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, role_key)
);

CREATE TABLE IF NOT EXISTS agent_rules (
  project    TEXT NOT NULL DEFAULT 'local',
  agent_id   TEXT NOT NULL,
  role_key   TEXT,
  content    TEXT NOT NULL DEFAULT '',
  enabled    INTEGER NOT NULL DEFAULT 1,
  sha256     TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, agent_id)
);

CREATE TABLE IF NOT EXISTS session_rule_injections (
  project               TEXT NOT NULL DEFAULT 'local',
  session_id            TEXT NOT NULL,
  agent_id              TEXT NOT NULL,
  last_injected_sha256  TEXT NOT NULL DEFAULT '',
  last_trigger          TEXT NOT NULL,
  last_transcript_bytes INTEGER,
  turns_since_inject    INTEGER NOT NULL DEFAULT 0,
  last_injected_at      TEXT NOT NULL,
  PRIMARY KEY (project, session_id, agent_id)
);
"""


def ensure_rules_tables(conn: sqlite3.Connection) -> None:
    """Lazily ensure per-agent rule tables exist without bumping user_version."""
    conn.executescript(RULES_TABLES_SQL)


def normalize_rule_content(raw: str) -> str:
    """Normalize line endings and outer whitespace identically to concord-mcp."""
    return re.sub(r"\r\n?", "\n", str(raw or "")).strip()


def hash_rule_content(normalized: str) -> str:
    """Compute SHA-256 hex digest of normalized rule content, or '' when empty."""
    if normalized == "":
        return ""
    return hashlib.sha256(normalized.encode("utf-8")).hexdigest()


def rule_length_warning(char_count: int) -> str | None:
    """Return a non-blocking warning when merged rule length exceeds 800 chars."""
    if char_count <= RULE_LENGTH_WARNING_THRESHOLD:
        return None
    return (
        f"合并规则长度为 {char_count} 字（建议不超过 {RULE_LENGTH_WARNING_THRESHOLD} 字），"
        "过长会增加压缩重注与冷启动上下文开销，建议精简。"
    )


def format_rule_push_message(effective: dict[str, Any]) -> str:
    """Build steer push payload compatible with concord-mcp's receipt parser."""
    sha = str(effective.get("effective_sha256") or "")
    if sha == "":
        return f"[concord-rule-sync sha256=]\n{RULE_CLEARED_NOTICE}"
    role_key = effective.get("role_key")
    role_tag = f" role={role_key}" if role_key else ""
    agent_id = str(effective.get("agent_id") or "")
    content = str(effective.get("effective_content") or "")
    return (
        f"[concord-rule-sync sha256={sha}]\n"
        f"[Concord Rule Sync agent={agent_id}{role_tag}]\n"
        f"{content}"
    )


def _open_ro_if_exists(concord_dir: Path) -> sqlite3.Connection | None:
    db_path = concord_dir / ".concord" / "concord.db"
    if not db_path.exists():
        return None
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    return conn


def _classify_session_sync(effective_sha256: str, last_injected_sha256: str) -> tuple[bool, str]:
    eff = effective_sha256 or ""
    last = last_injected_sha256 or ""
    if eff == "" and last == "":
        return True, "synced"
    if eff != "" and last == eff:
        return True, "synced"
    if eff == "" and last != "":
        return False, "pending_clear"
    return False, "pending_sync"


def _compute_effective_from_conn(
    conn: sqlite3.Connection | None,
    agent_id: str,
    *,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    clean_agent = agent_id.strip()
    base: dict[str, Any] = {
        "agent_id": clean_agent,
        "role_key": None,
        "role_content": "",
        "content": "",
        "enabled": False,
        "has_record": False,
        "sha256": "",
        "updated_at": None,
        "effective_content": "",
        "effective_sha256": "",
        "char_count": 0,
        "length_threshold": RULE_LENGTH_WARNING_THRESHOLD,
        "warning": None,
    }
    if conn is None or not _table_exists(conn, "agent_rules"):
        return base

    row = conn.execute(
        """
        SELECT agent_id, role_key, content, enabled, sha256, updated_at
          FROM agent_rules
         WHERE project = ? AND agent_id = ?
        """,
        (project, clean_agent),
    ).fetchone()
    if row is None:
        return base

    role_key = str(row["role_key"]).strip() if row["role_key"] is not None else None
    if role_key == "":
        role_key = None
    role_content = ""
    if role_key is not None and _table_exists(conn, "role_rules"):
        rrow = conn.execute(
            "SELECT content FROM role_rules WHERE project = ? AND role_key = ?",
            (project, role_key),
        ).fetchone()
        if rrow is not None:
            role_content = str(rrow["content"] or "")

    agent_content = str(row["content"] or "")
    enabled = bool(row["enabled"])
    base.update(
        {
            "role_key": role_key,
            "role_content": role_content,
            "content": agent_content,
            "enabled": enabled,
            "has_record": True,
            "sha256": str(row["sha256"] or ""),
            "updated_at": str(row["updated_at"] or "") or None,
        }
    )
    if not enabled:
        return base

    parts = [p for p in (role_content, agent_content) if p != ""]
    effective_content = normalize_rule_content("\n\n".join(parts))
    effective_sha256 = hash_rule_content(effective_content)
    char_count = len(effective_content)
    base.update(
        {
            "effective_content": effective_content,
            "effective_sha256": effective_sha256,
            "char_count": char_count,
            "warning": rule_length_warning(char_count),
        }
    )
    return base


def _list_agent_sessions(
    conn: sqlite3.Connection | None,
    agent_id: str,
    effective_sha256: str,
    *,
    project: str = DEFAULT_PROJECT,
) -> list[dict[str, Any]]:
    if conn is None:
        return []
    clean_agent = agent_id.strip()
    by_session: dict[str, dict[str, Any]] = {}

    if _table_exists(conn, "session_identity_bindings"):
        cols = _table_columns(conn, "session_identity_bindings")
        has_project = "project" in cols
        has_provider = "provider" in cols
        has_updated = "updated_at" in cols
        select_cols = ["session_id"]
        if has_provider:
            select_cols.append("provider")
        if has_updated:
            select_cols.append("updated_at")
        where = "WHERE project = ? AND agent_id = ?" if has_project else "WHERE agent_id = ?"
        params: tuple[Any, ...] = (project, clean_agent) if has_project else (clean_agent,)
        rows = conn.execute(
            f"SELECT {', '.join(select_cols)} FROM session_identity_bindings {where}",
            params,
        ).fetchall()
        for r in rows:
            sid = str(r["session_id"] or "").strip()
            if not sid:
                continue
            by_session[sid] = {
                "session_id": sid,
                "provider": str(r["provider"] or "") if has_provider else "",
                "bound_updated_at": str(r["updated_at"] or "") if has_updated else None,
                "last_injected_sha256": "",
                "last_trigger": None,
                "last_transcript_bytes": None,
                "turns_since_inject": 0,
                "last_injected_at": None,
            }

    if _table_exists(conn, "session_rule_injections"):
        rows = conn.execute(
            """
            SELECT session_id, last_injected_sha256, last_trigger,
                   last_transcript_bytes, turns_since_inject, last_injected_at
              FROM session_rule_injections
             WHERE project = ? AND agent_id = ?
             ORDER BY last_injected_at DESC
            """,
            (project, clean_agent),
        ).fetchall()
        for r in rows:
            sid = str(r["session_id"] or "").strip()
            if not sid:
                continue
            entry = by_session.setdefault(
                sid,
                {
                    "session_id": sid,
                    "provider": "",
                    "bound_updated_at": None,
                },
            )
            entry.update(
                {
                    "last_injected_sha256": str(r["last_injected_sha256"] or ""),
                    "last_trigger": str(r["last_trigger"] or "") or None,
                    "last_transcript_bytes": r["last_transcript_bytes"],
                    "turns_since_inject": int(r["turns_since_inject"] or 0),
                    "last_injected_at": str(r["last_injected_at"] or "") or None,
                }
            )

    if not by_session and _table_exists(conn, "agent_endpoints"):
        cols = _table_columns(conn, "agent_endpoints")
        has_project = "project" in cols
        has_provider = "provider" in cols
        has_updated = "updated_at" in cols
        has_status = "status" in cols
        select_cols = ["agent_id"]
        if has_provider:
            select_cols.append("provider")
        if has_updated:
            select_cols.append("updated_at")
        where_parts = ["agent_id = ?"]
        params_ep: list[Any] = [clean_agent]
        if has_project:
            where_parts.append("project = ?")
            params_ep.append(project)
        if has_status:
            where_parts.append("status = 'connected'")
        ep_row = conn.execute(
            f"SELECT {', '.join(select_cols)} FROM agent_endpoints WHERE {' AND '.join(where_parts)} LIMIT 1",
            tuple(params_ep),
        ).fetchone()
        if ep_row is not None:
            fallback_sid = f"agent:{clean_agent}"
            by_session[fallback_sid] = {
                "session_id": fallback_sid,
                "provider": str(ep_row["provider"] or "") if has_provider else "",
                "bound_updated_at": str(ep_row["updated_at"] or "") if has_updated else None,
                "last_injected_sha256": "",
                "last_trigger": None,
                "last_transcript_bytes": None,
                "turns_since_inject": 0,
                "last_injected_at": None,
            }

    has_real_session = any(
        not sid.startswith("mcp:") and not sid.startswith("agent:") for sid in by_session
    )
    if has_real_session:
        by_session = {
            sid: entry
            for sid, entry in by_session.items()
            if not sid.startswith("mcp:") and not sid.startswith("agent:")
        }

    result: list[dict[str, Any]] = []
    for entry in by_session.values():
        last_sha = str(entry.get("last_injected_sha256") or "")
        is_synced, sync_state = _classify_session_sync(effective_sha256, last_sha)
        entry["is_synced"] = is_synced
        entry["sync_state"] = sync_state
        result.append(entry)

    result.sort(
        key=lambda item: (
            item.get("last_injected_at") or item.get("bound_updated_at") or "",
            item["session_id"],
        ),
        reverse=True,
    )
    return result


def list_role_rules(concord_dir: Path, *, project: str = DEFAULT_PROJECT) -> dict[str, Any]:
    """List all role rule templates with referencing agent counts."""
    conn = _open_ro_if_exists(concord_dir)
    if conn is None:
        return {
            "ok": True,
            "length_threshold": RULE_LENGTH_WARNING_THRESHOLD,
            "role_rules": [],
        }
    try:
        if not _table_exists(conn, "role_rules"):
            return {
                "ok": True,
                "length_threshold": RULE_LENGTH_WARNING_THRESHOLD,
                "role_rules": [],
            }
        counts: dict[str, int] = {}
        if _table_exists(conn, "agent_rules"):
            for crow in conn.execute(
                """
                SELECT role_key, COUNT(*) AS cnt
                  FROM agent_rules
                 WHERE project = ? AND role_key IS NOT NULL AND role_key != ''
                 GROUP BY role_key
                """,
                (project,),
            ).fetchall():
                counts[str(crow["role_key"])] = int(crow["cnt"] or 0)

        rows = conn.execute(
            """
            SELECT role_key, content, sha256, updated_at
              FROM role_rules
             WHERE project = ?
             ORDER BY role_key ASC
            """,
            (project,),
        ).fetchall()
        items = []
        for r in rows:
            content = str(r["content"] or "")
            char_count = len(content)
            rkey = str(r["role_key"])
            items.append(
                {
                    "role_key": rkey,
                    "content": content,
                    "sha256": str(r["sha256"] or ""),
                    "char_count": char_count,
                    "updated_at": str(r["updated_at"] or ""),
                    "agent_count": counts.get(rkey, 0),
                    "warning": rule_length_warning(char_count),
                }
            )
        return {
            "ok": True,
            "length_threshold": RULE_LENGTH_WARNING_THRESHOLD,
            "role_rules": items,
        }
    finally:
        conn.close()


def upsert_role_rule(
    concord_dir: Path,
    *,
    role_key: str,
    content: str,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Create or update a reusable role rule template."""
    clean_key = str(role_key or "").strip()
    if not clean_key:
        raise ConsoleActionError(400, "缺少角色模板名称 role_key")
    if not RULE_KEY_RE.fullmatch(clean_key):
        raise ConsoleActionError(
            400,
            "role_key 只能包含字母、数字、下划线、点或连字符（最长 64 字符）",
        )
    normalized = normalize_rule_content(content)
    if len(normalized) > MAX_RULE_CONTENT_LEN:
        raise ConsoleActionError(400, f"规则内容过长（最多 {MAX_RULE_CONTENT_LEN} 字）")

    sha256 = hash_rule_content(normalized)
    now = _iso_utc()
    conn = _open_rw(concord_dir)
    try:
        ensure_rules_tables(conn)
        with conn:
            conn.execute(
                """
                INSERT INTO role_rules (project, role_key, content, sha256, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(project, role_key) DO UPDATE SET
                  content = excluded.content,
                  sha256 = excluded.sha256,
                  updated_at = excluded.updated_at
                """,
                (project, clean_key, normalized, sha256, now),
            )
            crow = conn.execute(
                "SELECT COUNT(*) AS cnt FROM agent_rules WHERE project = ? AND role_key = ?",
                (project, clean_key),
            ).fetchone()
            agent_count = int(crow["cnt"] or 0) if crow is not None else 0
        char_count = len(normalized)
        warning = rule_length_warning(char_count)
        return {
            "ok": True,
            "length_threshold": RULE_LENGTH_WARNING_THRESHOLD,
            "warning": warning,
            "role_rule": {
                "role_key": clean_key,
                "content": normalized,
                "sha256": sha256,
                "char_count": char_count,
                "updated_at": now,
                "agent_count": agent_count,
                "warning": warning,
            },
        }
    finally:
        conn.close()


def delete_role_rule(
    concord_dir: Path,
    *,
    role_key: str,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Delete a role rule template and report referencing agents."""
    clean_key = str(role_key or "").strip()
    if not clean_key:
        raise ConsoleActionError(400, "缺少角色模板名称 role_key")
    conn = _open_rw(concord_dir)
    try:
        ensure_rules_tables(conn)
        with conn:
            affected = [
                str(r["agent_id"])
                for r in conn.execute(
                    "SELECT agent_id FROM agent_rules WHERE project = ? AND role_key = ? ORDER BY agent_id ASC",
                    (project, clean_key),
                ).fetchall()
            ]
            cur = conn.execute(
                "DELETE FROM role_rules WHERE project = ? AND role_key = ?",
                (project, clean_key),
            )
            deleted = cur.rowcount > 0
        return {
            "ok": True,
            "role_key": clean_key,
            "deleted": deleted,
            "affected_agents": affected,
            "affected_count": len(affected),
        }
    finally:
        conn.close()


def get_agent_rule(
    concord_dir: Path,
    *,
    agent_id: str,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Read an agent's rule configuration, effective merged text, and session sync statuses."""
    clean_agent = str(agent_id or "").strip()
    if not clean_agent:
        raise ConsoleActionError(400, "缺少 agent_id")
    conn = _open_ro_if_exists(concord_dir)
    try:
        effective = _compute_effective_from_conn(conn, clean_agent, project=project)
        sessions = _list_agent_sessions(
            conn,
            clean_agent,
            effective["effective_sha256"],
            project=project,
        )
        return {
            "ok": True,
            **effective,
            "sessions": sessions,
        }
    finally:
        conn.close()


def upsert_agent_rule(
    concord_dir: Path,
    *,
    agent_id: str,
    role_key: str | None = None,
    content: str | None = None,
    enabled: bool | None = None,
    role_key_provided: bool = False,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Create or update a per-agent rule and return updated effective & session sync info."""
    clean_agent = str(agent_id or "").strip()
    if not clean_agent:
        raise ConsoleActionError(400, "缺少 agent_id")

    conn = _open_rw(concord_dir)
    try:
        ensure_rules_tables(conn)
        now = _iso_utc()
        with conn:
            existing = conn.execute(
                "SELECT role_key, content, enabled FROM agent_rules WHERE project = ? AND agent_id = ?",
                (project, clean_agent),
            ).fetchone()

            if role_key_provided:
                next_role = str(role_key or "").strip() or None
            else:
                next_role = str(existing["role_key"]).strip() if existing and existing["role_key"] else None

            if content is not None:
                next_content = normalize_rule_content(content)
            else:
                next_content = str(existing["content"] or "") if existing else ""

            if len(next_content) > MAX_RULE_CONTENT_LEN:
                raise ConsoleActionError(400, f"规则内容过长（最多 {MAX_RULE_CONTENT_LEN} 字）")

            if enabled is not None:
                next_enabled = bool(enabled)
            else:
                next_enabled = bool(existing["enabled"]) if existing else True

            if next_role is not None:
                rrow = conn.execute(
                    "SELECT 1 FROM role_rules WHERE project = ? AND role_key = ?",
                    (project, next_role),
                ).fetchone()
                if rrow is None:
                    raise ConsoleActionError(404, f"未找到角色模板 {next_role}")

            sha256 = hash_rule_content(next_content)
            conn.execute(
                """
                INSERT INTO agent_rules (project, agent_id, role_key, content, enabled, sha256, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(project, agent_id) DO UPDATE SET
                  role_key = excluded.role_key,
                  content = excluded.content,
                  enabled = excluded.enabled,
                  sha256 = excluded.sha256,
                  updated_at = excluded.updated_at
                """,
                (project, clean_agent, next_role, next_content, 1 if next_enabled else 0, sha256, now),
            )
            effective = _compute_effective_from_conn(conn, clean_agent, project=project)
            sessions = _list_agent_sessions(
                conn,
                clean_agent,
                effective["effective_sha256"],
                project=project,
            )
        return {
            "ok": True,
            **effective,
            "sessions": sessions,
        }
    finally:
        conn.close()


def delete_agent_rule(
    concord_dir: Path,
    *,
    agent_id: str,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Delete a per-agent rule record and return updated session sync status."""
    clean_agent = str(agent_id or "").strip()
    if not clean_agent:
        raise ConsoleActionError(400, "缺少 agent_id")
    conn = _open_rw(concord_dir)
    try:
        ensure_rules_tables(conn)
        with conn:
            cur = conn.execute(
                "DELETE FROM agent_rules WHERE project = ? AND agent_id = ?",
                (project, clean_agent),
            )
            deleted = cur.rowcount > 0
            effective = _compute_effective_from_conn(conn, clean_agent, project=project)
            sessions = _list_agent_sessions(
                conn,
                clean_agent,
                effective["effective_sha256"],
                project=project,
            )
        return {
            "ok": True,
            "deleted": deleted,
            **effective,
            "sessions": sessions,
        }
    finally:
        conn.close()


def push_agent_rule(
    concord_dir: Path,
    *,
    agent_id: str,
    sender_alias: str = DEFAULT_HUMAN_ALIAS,
    project: str = DEFAULT_PROJECT,
) -> dict[str, Any]:
    """Queue a steer rule-sync message without prematurely mutating last_injected_sha256."""
    clean_agent = str(agent_id or "").strip()
    if not clean_agent:
        raise ConsoleActionError(400, "缺少 agent_id")

    state = get_agent_rule(concord_dir, agent_id=clean_agent, project=project)
    push_message = format_rule_push_message(state)
    steer_res = steer_agent(
        concord_dir,
        recipient_agent_id=clean_agent,
        content=push_message,
        expects_reply=False,
        sender_alias=sender_alias,
    )
    # Re-read sessions without mutating session_rule_injections so the UI
    # never falsely marks sessions synced before a read receipt is committed.
    refreshed = get_agent_rule(concord_dir, agent_id=clean_agent, project=project)
    return {
        "ok": True,
        "action": "agent_rule_push",
        "agent_id": clean_agent,
        "message_id": steer_res["message_id"],
        "status": steer_res["status"],
        "created_at": steer_res["created_at"],
        "pending_confirmation": True,
        "effective_sha256": refreshed["effective_sha256"],
        "sessions": refreshed["sessions"],
    }
