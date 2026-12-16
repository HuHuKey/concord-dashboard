#!/usr/bin/env python3
"""Read-only web dashboard server for a Concord repository."""

from __future__ import annotations

import argparse
import ctypes
from datetime import datetime, timezone
import hashlib
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
import re
import select
import sqlite3
import struct
import threading
import time
from typing import Any
from urllib.parse import parse_qs, unquote, urlencode, urlparse

from console_actions import (
    ConsoleActionError,
    archive_channel,
    evaluate_pr_test_gate,
    kick_agent,
    merge_pr,
    notify_conflict_coordinator,
    review_pr,
    steer_agent,
)
from postmortem import (
    build_postmortem_report,
    render_postmortem_markdown,
)
from auth import (
    AuthConfig,
    is_loopback_host,
    render_login_page,
    resolve_auth_config,
    sanitize_next_path,
    strip_token_from_path,
)
from rules_api import (
    delete_agent_rule,
    delete_role_rule,
    get_agent_rule,
    list_role_rules,
    push_agent_rule,
    upsert_agent_rule,
    upsert_role_rule,
)


STATIC_DIR = Path(__file__).resolve().parent

ICON_CONTENT_TYPES = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".css": "text/css; charset=utf-8",
}

JS_CONTENT_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
}

ASSET_CONTENT_TYPES = {
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
}

_WATCHED_FILES = {"concord.db", "concord.db-wal", "WORK_STATE.json", "channels.json"}
_INOTIFY_EVENT_HDR = struct.Struct("iIII")
_IN_MODIFY = 0x00000002
_IN_CLOSE_WRITE = 0x00000008
_IN_MOVED_TO = 0x00000080
_IN_CREATE = 0x00000100
_IN_DELETE = 0x00000200
_IN_DELETE_SELF = 0x00000400
_IN_MOVE_SELF = 0x00000800
_IN_WATCH_MASK = _IN_MODIFY | _IN_CLOSE_WRITE | _IN_MOVED_TO | _IN_CREATE | _IN_DELETE | _IN_DELETE_SELF | _IN_MOVE_SELF


def _parse_json_field(value: Any, default: Any) -> Any:
    if value is None or value == "":
        return default
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return default


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _age_seconds(ts: str | None, now: datetime) -> int | None:
    dt = _parse_iso(ts)
    if dt is None:
        return None
    return max(0, int((now - dt).total_seconds()))


def _compute_overlaps(tasks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    active_tasks = [t for t in tasks if t.get("status") in {"active", "in_progress", "handoff", "review_ready"}]
    file_owners: dict[str, list[dict[str, str]]] = {}
    for task in active_tasks:
        tid = task["task_id"]
        agent = task.get("assigned_agent_id") or task.get("agent_id") or "unassigned"
        for f in task.get("expected_files", []):
            norm = f.strip().rstrip("/")
            if norm:
                file_owners.setdefault(norm, []).append({"task_id": tid, "agent_id": agent})
    overlaps = []
    for path, owners in sorted(file_owners.items()):
        unique_tasks = {o["task_id"] for o in owners}
        if len(unique_tasks) > 1:
            overlaps.append({"path": path, "tasks": owners})
    return overlaps


ARCHIVE_AGE_SECONDS = 24 * 3600
EPHEMERAL_PRUNE_SECONDS = 2 * 3600
DEFAULT_CHANNEL_ID = "general"


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table,),
    ).fetchone()
    return row is not None


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _load_channels_config(concord_dir: Path) -> tuple[str, list[dict[str, Any]]]:
    """Read per-workspace `.concord/channels.json` if present."""
    cfg_path = concord_dir / "channels.json"
    if not cfg_path.is_file():
        return DEFAULT_CHANNEL_ID, []
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return DEFAULT_CHANNEL_ID, []
    if not isinstance(raw, dict):
        return DEFAULT_CHANNEL_ID, []
    default_ch = str(raw.get("default_channel") or DEFAULT_CHANNEL_ID).strip() or DEFAULT_CHANNEL_ID
    defs: list[dict[str, Any]] = []
    for entry in raw.get("channels") or []:
        if not isinstance(entry, dict):
            continue
        cid = str(entry.get("channel_id") or "").strip()
        if not cid:
            continue
        match = entry.get("match") if isinstance(entry.get("match"), dict) else {}
        defs.append(
            {
                "channel_id": cid,
                "name": str(entry.get("name") or cid).strip() or cid,
                "description": entry.get("description"),
                "branch_hint": entry.get("branch_hint"),
                "status": "archived" if entry.get("status") == "archived" else "active",
                "match": match,
            }
        )
    return default_ch, defs


def _match_channels(
    channel_defs: list[dict[str, Any]],
    *,
    agent_id: str | None = None,
    alias: str | None = None,
    branch: str | None = None,
    task_id: str | None = None,
) -> list[str]:
    aid = (agent_id or "").strip()
    al = (alias or "").strip()
    br = (branch or "").strip()
    tid = (task_id or "").strip()
    matched: list[str] = []
    for ch in channel_defs:
        if ch.get("status") == "archived":
            continue
        m = ch.get("match") or {}
        if not m:
            continue
        hit = (
            (aid and aid in (m.get("agent_ids") or []))
            or (al and al in (m.get("aliases") or []))
            or (al and any(al.startswith(p) for p in (m.get("alias_prefixes") or []) if p))
            or (br and any(br.startswith(p) for p in (m.get("branch_prefixes") or []) if p))
            or (tid and any(tid.startswith(p) for p in (m.get("task_prefixes") or []) if p))
        )
        if hit and ch["channel_id"] not in matched:
            matched.append(ch["channel_id"])
    return matched


def _match_channel(
    channel_defs: list[dict[str, Any]],
    *,
    agent_id: str | None = None,
    alias: str | None = None,
    branch: str | None = None,
    task_id: str | None = None,
) -> str | None:
    hits = _match_channels(
        channel_defs,
        agent_id=agent_id,
        alias=alias,
        branch=branch,
        task_id=task_id,
    )
    return hits[0] if hits else None


def load_concord_state(
    repo_path: Path,
    *,
    channel: str | None = None,
    include_archived: bool = False,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    """Read Concord SQLite database in strict read-only mode with channel & lifecycle views."""
_FRONTMATTER_RE = re.compile(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$")


def _unquote_yaml_scalar(raw: str) -> Any:
    text = raw.strip()
    if not text:
        return ""
    if (text.startswith("'") and text.endswith("'")) or (text.startswith('"') and text.endswith('"')):
        inner = text[1:-1]
        return inner.replace("''", "'") if text.startswith("'") else inner
    low = text.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    if low in {"null", "~"}:
        return None
    if re.fullmatch(r"-?\d+", text):
        try:
            return int(text)
        except ValueError:
            pass
    if text.startswith("[") and text.endswith("]"):
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            inner = text[1:-1].strip()
            if not inner:
                return []
            return [_unquote_yaml_scalar(part) for part in inner.split(",")]
    if text == "{}":
        return {}
    return text


def _parse_simple_yaml(raw_yaml: str) -> Any:
    """Parse YAML via PyYAML when available, falling back to a stdlib indentation parser."""
    try:
        import yaml  # type: ignore[import-not-found]

        return yaml.safe_load(raw_yaml)
    except ImportError:
        pass

    lines: list[tuple[int, str]] = []
    for raw_line in raw_yaml.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        lines.append((indent, stripped))

    if not lines:
        return {}

    def parse_block(idx: int, base_indent: int) -> tuple[Any, int]:
        if idx >= len(lines):
            return {}, idx
        if lines[idx][1].startswith("- ") or lines[idx][1] == "-":
            items: list[Any] = []
            while idx < len(lines):
                ind, content = lines[idx]
                if ind < base_indent or not (content.startswith("- ") or content == "-"):
                    break
                rest = content[1:].strip()
                idx += 1
                if not rest:
                    if idx < len(lines) and lines[idx][0] > ind:
                        child, idx = parse_block(idx, lines[idx][0])
                        items.append(child)
                    else:
                        items.append(None)
                elif ":" in rest and not rest.startswith(("'", '"')):
                    k, v = rest.split(":", 1)
                    entry: dict[str, Any] = {}
                    v_str = v.strip()
                    if v_str:
                        entry[k.strip()] = _unquote_yaml_scalar(v_str)
                    if idx < len(lines) and lines[idx][0] > ind:
                        extra, idx = parse_block(idx, lines[idx][0])
                        if isinstance(extra, dict):
                            entry.update(extra)
                    items.append(entry)
                else:
                    items.append(_unquote_yaml_scalar(rest))
            return items, idx

        mapping: dict[str, Any] = {}
        while idx < len(lines):
            ind, content = lines[idx]
            if ind < base_indent or content.startswith("- ") or content == "-":
                break
            if ":" not in content:
                idx += 1
                continue
            key, val_part = content.split(":", 1)
            key = _unquote_yaml_scalar(key.strip())
            val_str = val_part.strip()
            idx += 1
            if val_str in {"|", ">", "|-", ">-"}:
                block_lines: list[str] = []
                child_indent = lines[idx][0] if idx < len(lines) and lines[idx][0] > ind else ind + 2
                while idx < len(lines) and lines[idx][0] >= child_indent:
                    block_lines.append(lines[idx][1])
                    idx += 1
                sep = "\n" if val_str.startswith("|") else " "
                mapping[str(key)] = sep.join(block_lines).strip()
            elif not val_str:
                if idx < len(lines) and lines[idx][0] > ind:
                    child, idx = parse_block(idx, lines[idx][0])
                    mapping[str(key)] = child
                else:
                    mapping[str(key)] = {}
            else:
                mapping[str(key)] = _unquote_yaml_scalar(val_str)
        return mapping, idx

    parsed, _ = parse_block(0, lines[0][0])
    return parsed


def _parse_role_markdown(raw_md: str, source: str, file_path: str) -> dict[str, Any]:
    match = _FRONTMATTER_RE.match(raw_md.lstrip())
    if not match:
        raise ValueError(f"Role template {file_path} missing YAML frontmatter")
    fm = _parse_simple_yaml(match.group(1))
    body = match.group(2).strip()
    if not isinstance(fm, dict) or not fm.get("id") or not body:
        raise ValueError(f"Role template {file_path} missing id or body")
    out_contract = fm.get("output_contract") if isinstance(fm.get("output_contract"), dict) else {}
    role_id = str(fm["id"]).strip()
    default_alias = str(fm.get("default_alias") or fm.get("defaultAlias") or role_id).strip()
    role: dict[str, Any] = {
        "id": role_id,
        "name": str(fm.get("name") or default_alias).strip(),
        "defaultAlias": default_alias,
        "accessMode": str(fm.get("access_mode") or fm.get("accessMode") or "read_only").strip(),
        "capabilities": list(fm.get("capabilities") or []),
        "mustRecord": list(out_contract.get("must_record") or fm.get("mustRecord") or []),
        "body": body,
        "source": source,
        "filePath": file_path,
    }
    if fm.get("summary"):
        role["summary"] = str(fm["summary"]).strip()
    hint = out_contract.get("deliverable_hint") or fm.get("deliverableHint")
    if hint:
        role["deliverableHint"] = str(hint).strip()
    return role


def _parse_data_file(path: Path) -> Any:
    raw = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        return json.loads(raw)
    return _parse_simple_yaml(raw)


def load_template_catalog(
    repo_path: Path,
    *,
    user_templates_dir: Path | None = None,
) -> dict[str, Any]:
    """Load built-in multi-agent templates and merge read-only user/workspace overrides."""
    catalog_file = STATIC_DIR / "assets" / "templates-catalog.json"
    base: dict[str, Any] = {
        "roles": [],
        "formations": [],
        "topics": [],
        "runtimes": [],
        "recipes": [],
    }
    if catalog_file.is_file():
        base = json.loads(catalog_file.read_text(encoding="utf-8"))

    roles_by_id = {r["id"]: dict(r) for r in base.get("roles", []) if isinstance(r, dict) and r.get("id")}
    formations_by_id = {f["id"]: dict(f) for f in base.get("formations", []) if isinstance(f, dict) and f.get("id")}
    topics_by_id = {t["id"]: dict(t) for t in base.get("topics", []) if isinstance(t, dict) and t.get("id")}
    runtimes_by_id = {r["id"]: dict(r) for r in base.get("runtimes", []) if isinstance(r, dict) and r.get("id")}
    recipes_by_id = {r["id"]: dict(r) for r in base.get("recipes", []) if isinstance(r, dict) and r.get("id")}

    searched_roots: list[dict[str, Any]] = [
        {"source": "builtin", "path": "assets/templates-catalog.json", "exists": catalog_file.is_file()}
    ]
    warnings: list[str] = []

    user_dir = user_templates_dir if user_templates_dir is not None else (Path.home() / ".concord" / "templates")
    workspace_dir = repo_path / ".concord" / "templates"

    for source_name, root_dir in (("user", user_dir), ("workspace", workspace_dir)):
        exists = root_dir.is_dir()
        searched_roots.append({"source": source_name, "path": str(root_dir), "exists": exists})
        if not exists:
            continue

        roles_dir = root_dir / "roles"
        if roles_dir.is_dir():
            for md_file in sorted(roles_dir.glob("*.md")):
                try:
                    role = _parse_role_markdown(md_file.read_text(encoding="utf-8"), source_name, str(md_file))
                    roles_by_id[role["id"]] = role
                except Exception as exc:
                    warnings.append(f"{md_file.name}: {exc}")

        for subdir, target_map in (
            ("formations", formations_by_id),
            ("topics", topics_by_id),
            ("recipes", recipes_by_id),
        ):
            folder = root_dir / subdir
            if not folder.is_dir():
                continue
            for item_file in sorted(folder.iterdir()):
                if not item_file.is_file() or item_file.suffix.lower() not in {".yaml", ".yml", ".json"}:
                    continue
                try:
                    parsed = _parse_data_file(item_file)
                    if isinstance(parsed, dict) and parsed.get("id"):
                        entry = dict(parsed)
                        entry["source"] = source_name
                        entry["filePath"] = str(item_file)
                        target_map[str(entry["id"])] = entry
                except Exception as exc:
                    warnings.append(f"{item_file.name}: {exc}")

        runtimes_dir = root_dir / "runtimes"
        if runtimes_dir.is_dir():
            for rt_file in sorted(runtimes_dir.iterdir()):
                if not rt_file.is_file() or rt_file.suffix.lower() not in {".yaml", ".yml", ".json"}:
                    continue
                try:
                    parsed = _parse_data_file(rt_file)
                    rt_list = parsed.get("runtimes") if isinstance(parsed, dict) else None
                    if isinstance(rt_list, list):
                        for rt in rt_list:
                            if isinstance(rt, dict) and rt.get("id"):
                                entry = dict(rt)
                                entry["source"] = source_name
                                entry["filePath"] = str(rt_file)
                                runtimes_by_id[str(entry["id"])] = entry
                except Exception as exc:
                    warnings.append(f"{rt_file.name}: {exc}")

    return {
        "schemaVersion": base.get("schemaVersion", 1),
        "repo": str(repo_path),
        "repo_name": repo_path.name,
        "searchedRoots": searched_roots,
        "warnings": warnings,
        "roles": list(roles_by_id.values()),
        "formations": list(formations_by_id.values()),
        "topics": list(topics_by_id.values()),
        "runtimes": list(runtimes_by_id.values()),
        "recipes": list(recipes_by_id.values()),
    }


def _table_exists(conn: sqlite3.Connection, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table_name,),
    ).fetchone()
    return row is not None


def _summarize_contribution_reviews(
    contribution: dict[str, Any],
    reviews: list[dict[str, Any]],
) -> dict[str, Any]:
    latest_decision: dict[str, str] = {}
    commenters: list[str] = []
    seen_commenters: set[str] = set()

    for review in reviews:
        reviewer = str(review.get("reviewer_agent_id") or "")
        verdict = str(review.get("verdict") or "")
        if not reviewer:
            continue
        if verdict == "comment":
            if reviewer not in seen_commenters:
                seen_commenters.add(reviewer)
                commenters.append(reviewer)
        elif verdict in {"approve", "request_changes"}:
            latest_decision[reviewer] = verdict

    approved_by = [r for r, v in latest_decision.items() if v == "approve"]
    changes_requested_by = [r for r, v in latest_decision.items() if v == "request_changes"]

    status = str(contribution.get("status") or "open")
    test_gate = evaluate_pr_test_gate(contribution.get("tests_run"))
    blocking_reasons: list[str] = []
    if status == "merged":
        blocking_reasons.append("PR is already merged.")
    elif status == "closed":
        blocking_reasons.append("PR is closed.")
    if changes_requested_by:
        blocking_reasons.append(f"Changes requested by: {', '.join(changes_requested_by)}.")
    if status not in {"merged", "closed"} and test_gate["status"] != "passed":
        blocking_reasons.append(test_gate["reason"])

    mergeable = status not in {"merged", "closed"} and len(changes_requested_by) == 0
    merge_gate_ready = mergeable and test_gate["status"] == "passed"

    return {
        "approved_by": approved_by,
        "changes_requested_by": changes_requested_by,
        "commented_by": commenters,
        "review_count": len(reviews),
        "mergeable": mergeable,
        "test_gate": test_gate,
        "merge_gate_ready": merge_gate_ready,
        "blocking_reasons": blocking_reasons,
    }


def _compute_file_heatmap(tasks: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate expected_files (active/review tasks) & changed_files (open PRs) into a conflict heatmap."""
    active_statuses = {"active", "in_progress", "review_ready", "handoff", "handoff_offered", "claimed"}
    by_file: dict[str, dict[str, Any]] = {}

    def _entry(path: str) -> dict[str, Any]:
        if path not in by_file:
            by_file[path] = {
                "file": path,
                "tasks": [],
                "open_prs": [],
                "agents": [],
                "_seen_tasks": set(),
                "_seen_prs": set(),
                "_seen_agents": set(),
                "coordinator_agent_id": None,
            }
        return by_file[path]

    for task in tasks:
        t_id = str(task.get("task_id") or "")
        t_status = str(task.get("status") or "")
        t_owner = str(task.get("assigned_agent_id") or task.get("agent_id") or "").strip()
        if t_status in active_statuses:
            for raw_f in task.get("expected_files") or []:
                fp = str(raw_f or "").strip()
                if not fp:
                    continue
                rec = _entry(fp)
                if t_id and t_id not in rec["_seen_tasks"]:
                    rec["_seen_tasks"].add(t_id)
                    rec["tasks"].append(
                        {
                            "task_id": t_id,
                            "title": str(task.get("title") or ""),
                            "status": t_status,
                            "agent_id": t_owner,
                        }
                    )
                if t_owner:
                    if not rec["coordinator_agent_id"]:
                        rec["coordinator_agent_id"] = t_owner
                    if t_owner not in rec["_seen_agents"]:
                        rec["_seen_agents"].add(t_owner)
                        rec["agents"].append(t_owner)

        for pr in task.get("contributions") or []:
            pr_status = str(pr.get("status") or "")
            if pr_status in {"merged", "closed"}:
                continue
            pr_num = int(pr.get("pr_number") or 0)
            pr_author = str(pr.get("author_agent_id") or "").strip()
            pr_key = f"{t_id}#{pr_num}"
            for raw_f in pr.get("changed_files") or []:
                fp = str(raw_f or "").strip()
                if not fp:
                    continue
                rec = _entry(fp)
                if pr_key not in rec["_seen_prs"]:
                    rec["_seen_prs"].add(pr_key)
                    rec["open_prs"].append(
                        {
                            "task_id": t_id,
                            "pr_number": pr_num,
                            "title": str(pr.get("title") or ""),
                            "author_agent_id": pr_author,
                            "status": pr_status,
                        }
                    )
                if t_id and t_id not in rec["_seen_tasks"]:
                    rec["_seen_tasks"].add(t_id)
                    rec["tasks"].append(
                        {
                            "task_id": t_id,
                            "title": str(task.get("title") or ""),
                            "status": t_status,
                            "agent_id": t_owner,
                        }
                    )
                if t_owner and not rec["coordinator_agent_id"]:
                    rec["coordinator_agent_id"] = t_owner
                for aid in (pr_author, t_owner):
                    if aid and aid not in rec["_seen_agents"]:
                        rec["_seen_agents"].add(aid)
                        rec["agents"].append(aid)

    files: list[dict[str, Any]] = []
    for rec in by_file.values():
        rec.pop("_seen_tasks", None)
        rec.pop("_seen_prs", None)
        rec.pop("_seen_agents", None)
        t_cnt = len(rec["tasks"])
        p_cnt = len(rec["open_prs"])
        a_cnt = len(rec["agents"])
        if p_cnt >= 2 or (t_cnt >= 2 and p_cnt >= 1):
            severity = "critical"
        elif t_cnt >= 2:
            severity = "warning"
        else:
            severity = "normal"
        rec["touch_count"] = t_cnt + p_cnt
        rec["heat_score"] = a_cnt * 3 + p_cnt * 2 + t_cnt
        rec["severity"] = severity
        files.append(rec)

    sev_rank = {"critical": 0, "warning": 1, "normal": 2}
    files.sort(key=lambda item: (sev_rank.get(item["severity"], 9), -item["heat_score"], item["file"]))
    conflict_count = sum(1 for f in files if f["severity"] in {"critical", "warning"})
    return {
        "files": files[:40],
        "total_files": len(files),
        "conflict_count": conflict_count,
        "hottest_file": files[0]["file"] if files else None,
    }


def load_concord_state(
    repo_path: Path,
    *,
    channel: str | None = None,
    include_archived: bool = False,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    """Read Concord SQLite database in strict read-only mode with channel & lifecycle views."""
    concord_dir = repo_path / ".concord"
    db_path = concord_dir / "concord.db"
    now = datetime.now(timezone.utc)
    default_channel_id, channel_defs = _load_channels_config(concord_dir)

    if not db_path.exists():
        return {
            "error": f"Concord database not found at {db_path}",
            "workspace_id": workspace_id or repo_path.name,
            "repo": str(repo_path),
            "repo_name": repo_path.name,
            "generated_at": now.isoformat(),
            "channels": [],
            "agents": [],
            "tasks": [],
            "messages": [],
            "events": [],
            "counts": {"online": 0, "offline": 0, "archived": 0, "ephemeral": 0},
            "file_heatmap": {"files": [], "total_files": 0, "conflict_count": 0, "hottest_file": None},
            "alerts": {"overlaps": [], "failed_messages": []},
        }

    uri = f"file:{db_path}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only = ON")
        agent_cols = _table_columns(conn, "agents")
        has_channels_table = _table_exists(conn, "channels")
        has_agent_channels_table = _table_exists(conn, "agent_channels")
        has_ephemeral_col = "is_ephemeral" in agent_cols

        agent_channels_map: dict[str, list[str]] = {}
        if has_agent_channels_table:
            for row in conn.execute(
                "SELECT agent_id, channel_id FROM agent_channels ORDER BY joined_at ASC, channel_id ASC"
            ):
                cid = (row["channel_id"] or "").strip()
                if cid:
                    agent_channels_map.setdefault(row["agent_id"], [])
                    if cid not in agent_channels_map[row["agent_id"]]:
                        agent_channels_map[row["agent_id"]].append(cid)

        endpoints_by_agent: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute("SELECT * FROM agent_endpoints ORDER BY updated_at DESC"):
            item = dict(row)
            item["capabilities"] = _parse_json_field(item.get("capabilities"), [])
            item["expired"] = (
                (_parse_iso(item.get("expires_at")) is not None and _parse_iso(item.get("expires_at")) < now)
                if item.get("expires_at")
                else False
            )
            endpoints_by_agent.setdefault(item["agent_id"], []).append(item)

        handoffs_by_task: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute("SELECT * FROM handoffs ORDER BY id DESC"):
            h = dict(row)
            for field in (
                "changed_files",
                "tests_run",
                "known_risks",
                "assumptions",
                "decisions",
                "guardrails_checked",
                "needs_review_from",
                "next_steps",
            ):
                h[field] = _parse_json_field(h.get(field), [])
            h["reported_outcome"] = _parse_json_field(h.get("reported_outcome"), h.get("reported_outcome"))
            handoffs_by_task.setdefault(h["task_id"], []).append(h)

        reviews_by_task: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute("SELECT * FROM reviews ORDER BY id DESC"):
            r = dict(row)
            for field in ("tests_run", "guardrails_checked", "assumptions", "open_questions", "provenance"):
                r[field] = _parse_json_field(r.get(field), [])
            reviews_by_task.setdefault(r["task_id"], []).append(r)

        updates_by_task: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute("SELECT * FROM task_updates ORDER BY id DESC"):
            u = dict(row)
            updates_by_task.setdefault(u["task_id"], []).append(u)

        ownership_by_task: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute("SELECT * FROM task_ownership_events ORDER BY id DESC"):
            o = dict(row)
            ownership_by_task.setdefault(o["task_id"], []).append(o)

        all_tasks: list[dict[str, Any]] = []
        task_counts_by_agent: dict[str, int] = {}
        task_channel_map: dict[str, str] = {}
        agent_task_channel_map: dict[str, str] = {}

        collaborators_by_task: dict[str, list[dict[str, Any]]] = {}
        if _table_exists(conn, "task_collaborators"):
            for row in conn.execute(
                "SELECT * FROM task_collaborators ORDER BY joined_at ASC, agent_id ASC"
            ):
                c = dict(row)
                collaborators_by_task.setdefault(c["task_id"], []).append(c)

        contribution_reviews_by_id: dict[int, list[dict[str, Any]]] = {}
        if _table_exists(conn, "task_contribution_reviews"):
            for row in conn.execute("SELECT * FROM task_contribution_reviews ORDER BY id ASC"):
                rv = dict(row)
                contribution_reviews_by_id.setdefault(int(rv["contribution_id"]), []).append(rv)

        contributions_by_task: dict[str, list[dict[str, Any]]] = {}
        if _table_exists(conn, "task_contributions"):
            for row in conn.execute(
                "SELECT * FROM task_contributions ORDER BY pr_number DESC, id DESC"
            ):
                pr = dict(row)
                for field in (
                    "changed_files",
                    "modules",
                    "domains",
                    "risk_tags",
                    "tests_run",
                    "decisions",
                    "known_risks",
                    "assumptions",
                    "next_steps",
                ):
                    pr[field] = _parse_json_field(pr.get(field), [])
                pr_reviews = contribution_reviews_by_id.get(int(pr["id"]), [])
                pr["reviews"] = pr_reviews
                pr["review_summary"] = _summarize_contribution_reviews(pr, pr_reviews)
                contributions_by_task.setdefault(pr["task_id"], []).append(pr)

        for row in conn.execute("SELECT * FROM tasks ORDER BY updated_at DESC"):
            t = dict(row)
            for field in ("expected_files", "modules", "domains", "risk_tags"):
                t[field] = _parse_json_field(t.get(field), [])
            raw_ch = (t.get("channel_id") or "").strip()
            matched_ch = (
                _match_channel(
                    channel_defs,
                    task_id=t.get("task_id"),
                    branch=t.get("branch"),
                    agent_id=t.get("agent_id") or t.get("assigned_agent_id"),
                )
                if raw_ch in ("", default_channel_id)
                else None
            )
            t["channel_id"] = raw_ch if raw_ch and raw_ch != default_channel_id else (matched_ch or raw_ch or default_channel_id)
            tid = t["task_id"]
            task_channel_map[tid] = t["channel_id"]
            t["handoffs"] = handoffs_by_task.get(tid, [])
            t["reviews"] = reviews_by_task.get(tid, [])
            t["updates"] = updates_by_task.get(tid, [])
            t["ownership_events"] = ownership_by_task.get(tid, [])
            t["collaborators"] = collaborators_by_task.get(tid, [])
            task_prs = contributions_by_task.get(tid, [])
            t["contributions"] = task_prs
            t["open_contributions_count"] = sum(
                1 for pr in task_prs if pr.get("status") not in {"merged", "closed"}
            )
            all_tasks.append(t)
            for owner_id in (t.get("agent_id"), t.get("assigned_agent_id")):
                if owner_id:
                    task_counts_by_agent[owner_id] = task_counts_by_agent.get(owner_id, 0) + 1
                    if t["channel_id"] != default_channel_id and owner_id not in agent_task_channel_map:
                        agent_task_channel_map[owner_id] = t["channel_id"]

        raw_messages = [
            dict(row) for row in conn.execute("SELECT * FROM agent_messages ORDER BY created_at DESC LIMIT 300")
        ]
        msg_counts_by_agent: dict[str, int] = {}
        for m in raw_messages:
            for aid in (m.get("sender_agent_id"), m.get("recipient_agent_id")):
                if aid:
                    msg_counts_by_agent[aid] = msg_counts_by_agent.get(aid, 0) + 1

        raw_events = [dict(row) for row in conn.execute("SELECT * FROM events ORDER BY id DESC LIMIT 300")]

        all_agents: list[dict[str, Any]] = []
        agent_channel_map: dict[str, str] = {}
        agent_task_channels_all: dict[str, list[str]] = {}
        for t in all_tasks:
            for owner_id in (t.get("agent_id"), t.get("assigned_agent_id")):
                if owner_id and t["channel_id"] != default_channel_id:
                    lst = agent_task_channels_all.setdefault(owner_id, [])
                    if t["channel_id"] not in lst:
                        lst.append(t["channel_id"])

        for row in conn.execute("SELECT * FROM agents ORDER BY first_seen ASC, agent_id ASC"):
            item = dict(row)
            aid = item["agent_id"]
            eps = endpoints_by_agent.get(aid, [])
            connected = any(ep["status"] == "connected" and not ep["expired"] for ep in eps)
            hb_age = _age_seconds(item.get("heartbeat_at") or item.get("last_seen"), now)
            alias = (item.get("alias") or "").strip()
            summary = (item.get("summary") or "").strip()
            branch = (item.get("branch") or "").strip()
            has_activity = task_counts_by_agent.get(aid, 0) > 0 or msg_counts_by_agent.get(aid, 0) > 0

            is_bare_unnamed = not alias and not summary and not branch and not has_activity
            if has_ephemeral_col:
                is_ephemeral = (bool(item.get("is_ephemeral")) or is_bare_unnamed) and not alias and not has_activity
            else:
                # Legacy v22 DB heuristic: unnamed bare session with no branch/summary/work.
                is_ephemeral = is_bare_unnamed

            is_archived = bool(item.get("left_at")) or bool(item.get("archived_at")) or (
                not connected and hb_age is not None and hb_age > ARCHIVE_AGE_SECONDS
            )

            raw_ch = (item.get("channel_id") or "").strip()
            db_chs = agent_channels_map.get(aid, [])
            explicit_non_default = [c for c in db_chs if c != default_channel_id]
            if is_ephemeral:
                resolved_channels = [default_channel_id]
            elif len(db_chs) > 1 or explicit_non_default:
                resolved_channels = list(dict.fromkeys(db_chs))
            elif raw_ch and raw_ch != default_channel_id:
                resolved_channels = [raw_ch]
            else:
                matched_list = _match_channels(channel_defs, agent_id=aid, alias=alias, branch=branch)
                for tc in agent_task_channels_all.get(aid, []):
                    if tc not in matched_list:
                        matched_list.append(tc)
                resolved_channels = matched_list if matched_list else [raw_ch or default_channel_id]

            resolved_ch = resolved_channels[0]
            agent_channel_map[aid] = resolved_ch

            # Empty unnamed ephemeral sessions unseen > 2h are hidden as pruned ghosts.
            if is_ephemeral and not connected and not has_activity and hb_age is not None and hb_age > EPHEMERAL_PRUNE_SECONDS:
                continue

            item["channel_id"] = resolved_ch
            item["channel_ids"] = resolved_channels
            item["parent_agent_id"] = item.get("parent_agent_id")
            item["is_ephemeral"] = is_ephemeral
            item["archived_at"] = item.get("archived_at")
            item["left_at"] = item.get("left_at")
            item["endpoints"] = eps
            item["reachable"] = connected
            item["heartbeat_age_seconds"] = hb_age
            if is_archived:
                item["liveness"] = "archived"
            elif connected or (hb_age is not None and hb_age <= 180):
                item["liveness"] = "live"
            else:
                item["liveness"] = "idle"
            all_agents.append(item)

        for t in all_tasks:
            if t["channel_id"] == default_channel_id:
                owner_id = t.get("agent_id") or t.get("assigned_agent_id") or ""
                if owner_id and agent_channel_map.get(owner_id, default_channel_id) != default_channel_id:
                    t["channel_id"] = agent_channel_map[owner_id]
                    task_channel_map[t["task_id"]] = t["channel_id"]

        all_messages: list[dict[str, Any]] = []
        for m in raw_messages:
            raw_ch = (m.get("channel_id") or "").strip()
            if raw_ch and raw_ch != default_channel_id:
                msg_ch = raw_ch
            else:
                msg_ch = task_channel_map.get(m.get("task_id") or "")
                if not msg_ch or msg_ch == default_channel_id:
                    s_ch = agent_channel_map.get(m.get("sender_agent_id") or "", default_channel_id)
                    r_ch = agent_channel_map.get(m.get("recipient_agent_id") or "", default_channel_id)
                    msg_ch = s_ch if s_ch != default_channel_id else r_ch
            m["channel_id"] = msg_ch or default_channel_id
            all_messages.append(m)

        all_events: list[dict[str, Any]] = []
        for ev in raw_events:
            raw_ch = (ev.get("channel_id") or "").strip()
            if raw_ch and raw_ch != default_channel_id:
                ev["channel_id"] = raw_ch
            else:
                ev["channel_id"] = task_channel_map.get(ev.get("task_id") or "", default_channel_id)
            all_events.append(ev)

        channels_map: dict[str, dict[str, Any]] = {}
        config_order: dict[str, int] = {}
        for idx, ch in enumerate(channel_defs):
            cid = ch["channel_id"]
            config_order[cid] = idx
            channels_map[cid] = {
                "channel_id": cid,
                "name": ch.get("name") or cid,
                "description": ch.get("description"),
                "branch_hint": ch.get("branch_hint"),
                "status": ch.get("status") or "active",
                "created_at": "",
                "archived_at": None,
                "live_count": 0,
                "offline_count": 0,
                "archived_count": 0,
                "ephemeral_count": 0,
                "task_count": 0,
                "message_count": 0,
            }
        if default_channel_id not in channels_map:
            channels_map[default_channel_id] = {
                "channel_id": default_channel_id,
                "name": default_channel_id,
                "description": "默认工作区协作频道",
                "branch_hint": None,
                "status": "active",
                "created_at": "",
                "archived_at": None,
                "live_count": 0,
                "offline_count": 0,
                "archived_count": 0,
                "ephemeral_count": 0,
                "task_count": 0,
                "message_count": 0,
            }
        if has_channels_table:
            for row in conn.execute("SELECT * FROM channels ORDER BY created_at ASC, channel_id ASC"):
                c = dict(row)
                cid = c["channel_id"]
                existing = channels_map.get(cid)
                channels_map[cid] = {
                    "channel_id": cid,
                    "name": (existing.get("name") if existing else None) or c.get("name") or cid,
                    "description": (existing.get("description") if existing else None) or c.get("description"),
                    "branch_hint": (existing.get("branch_hint") if existing else None) or c.get("branch_hint"),
                    "status": c.get("status") or (existing.get("status") if existing else "active"),
                    "created_at": c.get("created_at") or "",
                    "archived_at": c.get("archived_at"),
                    "live_count": 0,
                    "offline_count": 0,
                    "archived_count": 0,
                    "ephemeral_count": 0,
                    "task_count": 0,
                    "message_count": 0,
                }
    finally:
        conn.close()

    def ensure_channel_entry(cid: str) -> dict[str, Any]:
        if cid not in channels_map:
            channels_map[cid] = {
                "channel_id": cid,
                "name": cid,
                "description": None,
                "branch_hint": None,
                "status": "active",
                "created_at": "",
                "archived_at": None,
                "live_count": 0,
                "offline_count": 0,
                "archived_count": 0,
                "ephemeral_count": 0,
                "task_count": 0,
                "message_count": 0,
            }
        return channels_map[cid]

    for a in all_agents:
        for cid in a.get("channel_ids") or [a["channel_id"]]:
            ch = ensure_channel_entry(cid)
            if a["liveness"] == "archived":
                ch["archived_count"] += 1
            elif a["is_ephemeral"]:
                ch["ephemeral_count"] += 1
            elif a["liveness"] == "live":
                ch["live_count"] += 1
            else:
                ch["offline_count"] += 1

    for t in all_tasks:
        ensure_channel_entry(t["channel_id"])["task_count"] += 1
    for m in all_messages:
        ensure_channel_entry(m["channel_id"])["message_count"] += 1

    active_channel = channel if (channel and channel != "all") else None
    scoped_agents = [
        a for a in all_agents
        if active_channel is None or active_channel in (a.get("channel_ids") or [a["channel_id"]])
    ]
    tasks = [t for t in all_tasks if active_channel is None or t["channel_id"] == active_channel]
    messages = [m for m in all_messages if active_channel is None or m["channel_id"] == active_channel][:200]
    events = [e for e in all_events if active_channel is None or e["channel_id"] == active_channel][:200]

    online_agents = [a for a in scoped_agents if a["liveness"] == "live" and not a["is_ephemeral"]]
    offline_agents = [a for a in scoped_agents if a["liveness"] == "idle" and not a["is_ephemeral"]]
    ephemeral_agents = [a for a in scoped_agents if a["liveness"] != "archived" and a["is_ephemeral"]]
    archived_agents = [a for a in scoped_agents if a["liveness"] == "archived"]

    online_agents.sort(
        key=lambda a: (
            0 if (a.get("alias") or "").strip() else 1,
            a.get("first_seen") or "",
            a.get("agent_id") or "",
        )
    )
    offline_agents.sort(
        key=lambda a: (a.get("last_seen") or "", a.get("agent_id") or ""),
        reverse=True,
    )
    ephemeral_agents.sort(
        key=lambda a: (a.get("last_seen") or "", a.get("agent_id") or ""),
        reverse=True,
    )
    archived_agents.sort(
        key=lambda a: (a.get("archived_at") or a.get("left_at") or a.get("last_seen") or "", a.get("agent_id") or ""),
        reverse=True,
    )

    agents = online_agents + offline_agents + ephemeral_agents
    if include_archived:
        agents = agents + archived_agents

    overlaps = _compute_overlaps(tasks)
    failed_messages = [m for m in messages if m.get("status") == "failed"]
    all_prs = [pr for t in tasks for pr in t.get("contributions", [])]
    collaboration_summary = {
        "collaborative_tasks": sum(
            1 for t in tasks if t.get("collaborators") or t.get("contributions")
        ),
        "total_prs": len(all_prs),
        "open_prs": sum(1 for pr in all_prs if pr.get("status") not in {"merged", "closed"}),
        "changes_requested_prs": sum(1 for pr in all_prs if pr.get("status") == "changes_requested"),
        "approved_prs": sum(1 for pr in all_prs if pr.get("status") == "approved"),
        "merged_prs": sum(1 for pr in all_prs if pr.get("status") == "merged"),
    }

    work_state_meta: dict[str, Any] = {}
    work_state_path = concord_dir / "WORK_STATE.json"
    if work_state_path.exists():
        try:
            work_state_meta = json.loads(work_state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            work_state_meta = {}

    channels_list = sorted(
        channels_map.values(),
        key=lambda c: (
            0 if c["status"] == "active" else 1,
            config_order.get(c["channel_id"], 9999),
            0 if c["channel_id"] == default_channel_id else 1,
            c["created_at"],
            c["channel_id"],
        ),
    )

    return {
        "workspace_id": workspace_id or repo_path.name,
        "repo": str(repo_path),
        "repo_name": repo_path.name,
        "channel": active_channel or "all",
        "generated_at": now.isoformat(),
        "work_state_generated_at": work_state_meta.get("generated_at"),
        "channels": channels_list,
        "agents": agents,
        "tasks": tasks,
        "messages": messages,
        "events": events,
        "counts": {
            "online": len(online_agents),
            "offline": len(offline_agents),
            "ephemeral": len(ephemeral_agents),
            "archived": len(archived_agents),
        },
        "collaboration_summary": collaboration_summary,
        "file_heatmap": _compute_file_heatmap(tasks),
        "alerts": {
            "overlaps": overlaps,
            "failed_messages": failed_messages,
        },
    }


class _InotifyWatcher:
    """Zero-dependency Linux inotify directory watcher with graceful unavailability."""

    def __init__(self) -> None:
        self._libc = ctypes.CDLL("libc.so.6", use_errno=True)
        self._libc.inotify_init1.argtypes = [ctypes.c_int]
        self._libc.inotify_init1.restype = ctypes.c_int
        self._libc.inotify_add_watch.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_uint32]
        self._libc.inotify_add_watch.restype = ctypes.c_int
        self._libc.inotify_rm_watch.argtypes = [ctypes.c_int, ctypes.c_int]
        self._libc.inotify_rm_watch.restype = ctypes.c_int
        self.fd = self._libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
        if self.fd < 0:
            raise OSError(ctypes.get_errno(), "inotify_init1 failed")
        self.wd = -1

    def watch_dir(self, path: Path) -> None:
        if self.wd >= 0:
            self._libc.inotify_rm_watch(self.fd, self.wd)
            self.wd = -1
        wd = self._libc.inotify_add_watch(self.fd, os.fsencode(str(path)), _IN_WATCH_MASK)
        if wd < 0:
            raise OSError(ctypes.get_errno(), f"inotify_add_watch failed for {path}")
        self.wd = wd

    def wait_relevant_change(self, timeout_s: float) -> tuple[bool, bool]:
        """Wait up to timeout_s. Returns (relevant_changed, dir_invalidated)."""
        rlist, _, _ = select.select([self.fd], [], [], timeout_s)
        if not rlist:
            return False, False
        relevant = False
        invalidated = False
        while True:
            try:
                buf = os.read(self.fd, 8192)
            except BlockingIOError:
                break
            if not buf:
                break
            offset = 0
            while offset + _INOTIFY_EVENT_HDR.size <= len(buf):
                _wd, mask, _cookie, name_len = _INOTIFY_EVENT_HDR.unpack_from(buf, offset)
                offset += _INOTIFY_EVENT_HDR.size
                raw_name = buf[offset : offset + name_len]
                offset += name_len
                if mask & (_IN_DELETE_SELF | _IN_MOVE_SELF):
                    invalidated = True
                name = raw_name.split(b"\x00", 1)[0].decode("utf-8", errors="ignore")
                if name in _WATCHED_FILES or invalidated:
                    relevant = True
        return relevant, invalidated

    def close(self) -> None:
        if self.fd >= 0:
            os.close(self.fd)
            self.fd = -1


class StateBroadcaster:
    """Single-thread .concord watcher that broadcasts DB state changes to SSE clients."""

    def __init__(self, repo_path: Path) -> None:
        self.repo_path = repo_path
        self.concord_dir = repo_path / ".concord"
        self.db_path = self.concord_dir / "concord.db"
        self.work_state_path = self.concord_dir / "WORK_STATE.json"
        self.channels_config_path = self.concord_dir / "channels.json"
        self._lock = threading.Lock()
        self._clients: set[queue.Queue[tuple[str, dict[str, Any]]]] = set()
        self._stop = threading.Event()
        self._rev = 0
        self._mode = "inotify"
        self._conn: sqlite3.Connection | None = None
        self._db_ino: int | None = None
        self._last_data_version: int | None = None
        self._last_ws_sig: tuple[int, int] | None = None
        self._last_content_sig: Any = None
        self._last_hb_sig: Any = None
        self._last_hb_push = 0.0
        self._thread = threading.Thread(target=self._watch_loop, name="concord-watcher", daemon=True)
        self._thread.start()

    def subscribe(self) -> tuple[queue.Queue[tuple[str, dict[str, Any]]], int, str]:
        q: queue.Queue[tuple[str, dict[str, Any]]] = queue.Queue(maxsize=32)
        with self._lock:
            self._clients.add(q)
            return q, self._rev, self._mode

    def unsubscribe(self, q: queue.Queue[tuple[str, dict[str, Any]]]) -> None:
        with self._lock:
            self._clients.discard(q)

    def stop(self) -> None:
        self._stop.set()
        self._close_conn()

    def _close_conn(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass
            self._conn = None
            self._db_ino = None
            self._last_data_version = None

    def _ensure_conn(self) -> sqlite3.Connection | None:
        if not self.db_path.exists():
            self._close_conn()
            return None
        try:
            ino = self.db_path.stat().st_ino
        except OSError:
            self._close_conn()
            return None
        if self._conn is not None and self._db_ino == ino:
            return self._conn
        self._close_conn()
        try:
            conn = sqlite3.connect(f"file:{self.db_path}?mode=ro", uri=True, timeout=2.0)
            conn.execute("PRAGMA query_only = ON")
            self._conn = conn
            self._db_ino = ino
            return conn
        except sqlite3.Error:
            return None

    def _sample_signatures(self) -> tuple[Any, Any] | None:
        ws_sig_parts: list[tuple[int, int] | None] = []
        for p in (self.work_state_path, self.channels_config_path):
            try:
                st = p.stat()
                ws_sig_parts.append((st.st_mtime_ns, st.st_size))
            except OSError:
                ws_sig_parts.append(None)
        ws_sig: tuple[Any, ...] = tuple(ws_sig_parts)

        conn = self._ensure_conn()
        if conn is None:
            if ws_sig != self._last_ws_sig:
                self._last_ws_sig = ws_sig
                return ("no_db", ws_sig), None
            return None

        try:
            dv = conn.execute("PRAGMA data_version").fetchone()[0]
            if self._last_data_version == dv and self._last_ws_sig == ws_sig:
                return None

            t_sig = conn.execute(
                "SELECT COUNT(*), COALESCE(MAX(updated_at), ''), COALESCE(SUM(version), 0) FROM tasks"
            ).fetchone()
            m_sig = conn.execute(
                "SELECT COUNT(*), COALESCE(MAX(created_at), ''), "
                "COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END), 0), "
                "COALESCE(SUM(CASE WHEN status IN ('read','replied') THEN 1 ELSE 0 END), 0) "
                "FROM agent_messages"
            ).fetchone()
            e_sig = conn.execute("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM events").fetchone()
            h_sig = conn.execute("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM handoffs").fetchone()
            r_sig = conn.execute("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM reviews").fetchone()
            agent_cols = _table_columns(conn, "agents")
            extra_agent_cols = [
                f"COALESCE({c}, '')" if c != "is_ephemeral" else "COALESCE(is_ephemeral, 0)"
                for c in ("channel_id", "is_ephemeral", "archived_at", "left_at")
                if c in agent_cols
            ]
            agent_select = ", ".join(
                [
                    "agent_id",
                    "COALESCE(alias,'')",
                    "COALESCE(status,'')",
                    "COALESCE(summary,'')",
                    "COALESCE(branch,'')",
                    *extra_agent_cols,
                ]
            )
            a_rows = conn.execute(f"SELECT {agent_select} FROM agents ORDER BY agent_id").fetchall()
            ch_sig = (
                conn.execute(
                    "SELECT COUNT(*), COALESCE(MAX(archived_at), '') FROM channels"
                ).fetchone()
                if _table_exists(conn, "channels")
                else ()
            )
            ac_sig = (
                conn.execute("SELECT COUNT(*) FROM agent_channels").fetchone()
                if _table_exists(conn, "agent_channels")
                else ()
            )
            ep_sig = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(CASE WHEN status='connected' THEN 1 ELSE 0 END), 0), "
                "COALESCE(MAX(updated_at), '') FROM agent_endpoints"
            ).fetchone()
            collab_sig: tuple[Any, ...] = ()
            if _table_exists(conn, "task_contributions"):
                c1 = conn.execute(
                    "SELECT COUNT(*), COALESCE(MAX(updated_at), '') FROM task_collaborators"
                ).fetchone() if _table_exists(conn, "task_collaborators") else (0, "")
                c2 = conn.execute(
                    "SELECT COUNT(*), COALESCE(MAX(updated_at), ''), COALESCE(SUM(revision), 0) FROM task_contributions"
                ).fetchone()
                c3 = conn.execute(
                    "SELECT COUNT(*), COALESCE(MAX(id), 0) FROM task_contribution_reviews"
                ).fetchone() if _table_exists(conn, "task_contribution_reviews") else (0, 0)
                collab_sig = (tuple(c1), tuple(c2), tuple(c3))
            hb_row = conn.execute(
                "SELECT COALESCE(MAX(heartbeat_at), ''), COALESCE(MAX(last_seen), '') FROM agents"
            ).fetchone()
        except sqlite3.Error:
            self._close_conn()
            return None

        self._last_data_version = dv
        self._last_ws_sig = ws_sig
        content_sig = (
            tuple(t_sig),
            tuple(m_sig),
            tuple(e_sig),
            tuple(h_sig),
            tuple(r_sig),
            tuple(ch_sig),
            tuple(ac_sig),
            tuple(tuple(r) for r in a_rows),
            tuple(ep_sig),
            collab_sig,
            ws_sig,
        )
        hb_sig = tuple(hb_row)
        return content_sig, hb_sig

    def _broadcast(self, event_name: str, payload: dict[str, Any]) -> None:
        with self._lock:
            clients = list(self._clients)
        for q in clients:
            try:
                q.put_nowait((event_name, payload))
            except queue.Full:
                # Drop oldest queued signal so slow consumers always receive the latest wake
                try:
                    q.get_nowait()
                except queue.Empty:
                    pass
                try:
                    q.put_nowait((event_name, payload))
                except queue.Full:
                    pass

    def _check_and_emit(self, force_liveness_tick: bool = False) -> None:
        sampled = self._sample_signatures()
        now_mono = time.monotonic()
        if sampled is not None:
            content_sig, hb_sig = sampled
            if self._last_content_sig is None:
                self._last_content_sig = content_sig
                self._last_hb_sig = hb_sig
                return
            if content_sig != self._last_content_sig:
                self._last_content_sig = content_sig
                self._last_hb_sig = hb_sig
                self._last_hb_push = now_mono
                self._rev += 1
                self._broadcast(
                    "state_changed",
                    {"rev": self._rev, "kind": "state_changed", "ts": datetime.now(timezone.utc).isoformat()},
                )
                return
            if hb_sig != self._last_hb_sig and now_mono - self._last_hb_push >= 10.0:
                self._last_hb_sig = hb_sig
                self._last_hb_push = now_mono
                self._rev += 1
                self._broadcast(
                    "heartbeat",
                    {"rev": self._rev, "kind": "heartbeat", "ts": datetime.now(timezone.utc).isoformat()},
                )
                return

        # Even without DB writes, an online agent's 180s liveness window can age out over time.
        if force_liveness_tick and now_mono - self._last_hb_push >= 20.0:
            with self._lock:
                has_clients = bool(self._clients)
            if has_clients:
                self._last_hb_push = now_mono
                self._rev += 1
                self._broadcast(
                    "heartbeat",
                    {"rev": self._rev, "kind": "liveness_tick", "ts": datetime.now(timezone.utc).isoformat()},
                )

    def _watch_loop(self) -> None:
        self._check_and_emit()
        watcher: _InotifyWatcher | None = None
        try:
            watcher = _InotifyWatcher()
        except OSError:
            watcher = None
            self._mode = "stat"

        if watcher is None:
            self._stat_loop()
            return

        attached = False
        try:
            while not self._stop.is_set():
                if not attached:
                    if self.concord_dir.is_dir():
                        try:
                            watcher.watch_dir(self.concord_dir)
                            attached = True
                            self._check_and_emit()
                        except OSError:
                            attached = False
                    if not attached:
                        self._stop.wait(1.0)
                        continue

                changed, invalidated = watcher.wait_relevant_change(timeout_s=15.0)
                if self._stop.is_set():
                    break
                if invalidated:
                    attached = False
                    self._close_conn()
                if changed:
                    # Coalesce rapid multi-table WAL writes from a single tool call
                    self._stop.wait(0.12)
                    watcher.wait_relevant_change(timeout_s=0.0)
                    self._check_and_emit()
                else:
                    self._check_and_emit(force_liveness_tick=True)
        finally:
            watcher.close()

    def _stat_loop(self) -> None:
        last_stat: tuple[Any, ...] | None = None
        last_tick = time.monotonic()
        while not self._stop.is_set():
            snap = []
            for p in (self.db_path, self.concord_dir / "concord.db-wal", self.work_state_path, self.channels_config_path):
                try:
                    st = p.stat()
                    snap.append((st.st_mtime_ns, st.st_size))
                except OSError:
                    snap.append(None)
            cur = tuple(snap)
            if last_stat is not None and cur != last_stat:
                self._check_and_emit()
                last_tick = time.monotonic()
            elif time.monotonic() - last_tick >= 15.0:
                self._check_and_emit(force_liveness_tick=True)
                last_tick = time.monotonic()
            last_stat = cur
            self._stop.wait(0.5)


class WorkspaceRegistry:
    """Manages one or more Concord workspace repositories and their SSE broadcasters."""

    def __init__(self, repo_paths: list[Path]) -> None:
        self._lock = threading.Lock()
        self._entries: dict[str, Path] = {}
        self._order: list[str] = []
        self._broadcasters: dict[str, StateBroadcaster] = {}
        used_names: dict[str, int] = {}
        for raw in repo_paths:
            resolved = raw.expanduser().resolve()
            if resolved in self._entries.values():
                continue
            base = resolved.name or "workspace"
            if base not in used_names:
                used_names[base] = 1
                ws_id = base
            else:
                used_names[base] += 1
                suffix = hashlib.sha1(str(resolved).encode("utf-8")).hexdigest()[:6]
                ws_id = f"{base}-{suffix}"
            self._entries[ws_id] = resolved
            self._order.append(ws_id)
        if not self._order:
            fallback = Path("/home/hqj/StockPrediction").resolve()
            self._entries[fallback.name] = fallback
            self._order.append(fallback.name)
        self.default_id = self._order[0]

    def resolve(self, workspace_id: str | None) -> tuple[str, Path]:
        if workspace_id and workspace_id in self._entries:
            return workspace_id, self._entries[workspace_id]
        return self.default_id, self._entries[self.default_id]

    def broadcaster_for(self, workspace_id: str | None) -> StateBroadcaster:
        ws_id, path = self.resolve(workspace_id)
        with self._lock:
            hub = self._broadcasters.get(ws_id)
            if hub is None:
                hub = StateBroadcaster(path)
                self._broadcasters[ws_id] = hub
            return hub

    def list_workspaces(self) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for ws_id in self._order:
            path = self._entries[ws_id]
            db_path = path / ".concord" / "concord.db"
            has_db = db_path.exists()
            live_count = 0
            channel_count = 0
            if has_db:
                snap = load_concord_state(path, workspace_id=ws_id)
                live_count = int(snap.get("counts", {}).get("online", 0))
                channel_count = len([c for c in snap.get("channels", []) if c.get("status") == "active"])
            result.append(
                {
                    "id": ws_id,
                    "name": path.name,
                    "path": str(path),
                    "has_db": has_db,
                    "live_count": live_count,
                    "channel_count": channel_count,
                }
            )
        return result

    def stop_all(self) -> None:
        with self._lock:
            hubs = list(self._broadcasters.values())
            self._broadcasters.clear()
        for hub in hubs:
            hub.stop()


def discover_workspaces(explicit_repos: list[Path], *, auto_discover: bool = True) -> list[Path]:
    """Combine explicit --repo paths with discovered Concord repositories."""
    repos: list[Path] = []
    seen: set[Path] = set()

    def add(p: Path) -> None:
        resolved = p.expanduser().resolve()
        if resolved not in seen:
            seen.add(resolved)
            repos.append(resolved)

    for p in explicit_repos:
        add(p)

    if auto_discover:
        home = Path.home()
        try:
            candidates = sorted(
                (
                    child
                    for child in home.iterdir()
                    if child.is_dir() and not child.name.startswith(".") and (child / ".concord" / "concord.db").is_file()
                ),
                key=lambda p: p.name.lower(),
            )
            for c in candidates:
                add(c)
        except OSError:
            pass

    if not repos:
        add(Path("/home/hqj/StockPrediction"))
    return repos


class ConcordHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_handler(
    repo_path_or_registry: Path | WorkspaceRegistry,
    broadcaster: StateBroadcaster | None = None,
    *,
    auth_config: AuthConfig | None = None,
) -> type[BaseHTTPRequestHandler]:
    if isinstance(repo_path_or_registry, WorkspaceRegistry):
        registry = repo_path_or_registry
    else:
        registry = WorkspaceRegistry([repo_path_or_registry])
        if broadcaster is not None:
            registry._broadcasters[registry.default_id] = broadcaster

    effective_auth = auth_config if auth_config is not None else AuthConfig()

    class ConcordDashboardHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_bytes(
            self,
            status: int,
            content_type: str,
            body: bytes,
            cache_control: str = "no-store",
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            if extra_headers:
                for key, value in extra_headers.items():
                    self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)

        def _send_json(
            self,
            status: int,
            payload: Any,
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self._send_bytes(
                status,
                "application/json; charset=utf-8",
                body,
                extra_headers=extra_headers,
            )

        def _is_secure_request(self) -> bool:
            proto = self.headers.get("X-Forwarded-Proto", "")
            return proto.split(",")[0].strip().lower() == "https"

        def _send_redirect(self, location: str, *, set_cookie: str | None = None) -> None:
            headers: dict[str, str] = {"Location": location}
            if set_cookie is not None:
                headers["Set-Cookie"] = set_cookie
            self._send_bytes(
                HTTPStatus.FOUND,
                "text/plain; charset=utf-8",
                b"",
                cache_control="no-store",
                extra_headers=headers,
            )

        def _is_authenticated(self, query_token: str | None = None) -> bool:
            return effective_auth.is_authenticated(
                authorization=self.headers.get("Authorization"),
                token_header=self.headers.get("X-Concord-Token"),
                cookie_header=self.headers.get("Cookie"),
                query_token=query_token,
            )

        def _require_auth_or_respond(self, parsed: Any, qs: dict[str, list[str]]) -> bool:
            if not effective_auth.enabled:
                return True
            query_token = (qs.get("token") or [None])[0]
            is_api = parsed.path.startswith("/api/")
            # Write endpoints never accept credentials from the URL: query
            # tokens leak into logs/history/Referer, so they are header or
            # cookie only.
            allow_query_token = is_api and self.command == "GET" and not parsed.path.startswith("/api/actions/")
            if not is_api and query_token and effective_auth.verify_token(query_token):
                clean_target = strip_token_from_path(self.path)
                self._send_redirect(
                    clean_target,
                    set_cookie=effective_auth.build_set_cookie_header(secure=self._is_secure_request()),
                )
                return False
            if self._is_authenticated(query_token=query_token if allow_query_token else None):
                return True
            if is_api:
                self._send_json(
                    HTTPStatus.UNAUTHORIZED,
                    {"error": "Unauthorized", "auth_required": True},
                    extra_headers={"WWW-Authenticate": 'Bearer realm="Concord Dashboard"'},
                )
                return False
            clean_next = sanitize_next_path(strip_token_from_path(self.path))
            login_url = "/login" if clean_next == "/" else f"/login?{urlencode({'next': clean_next})}"
            self._send_redirect(login_url)
            return False

        def _serve_sse(self, workspace_id: str | None = None) -> None:
            stream_hub = registry.broadcaster_for(workspace_id)
            q, rev, mode = stream_hub.subscribe()
            try:
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache, no-store")
                self.send_header("Connection", "keep-alive")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()

                ready_payload = json.dumps({"rev": rev, "mode": mode})
                self.wfile.write(f"event: ready\ndata: {ready_payload}\n\n".encode("utf-8"))
                self.wfile.flush()

                while True:
                    try:
                        event_name, payload = q.get(timeout=20.0)
                        msg = (
                            f"id: {payload.get('rev', '')}\n"
                            f"event: {event_name}\n"
                            f"data: {json.dumps(payload)}\n\n"
                        )
                        self.wfile.write(msg.encode("utf-8"))
                        self.wfile.flush()
                    except queue.Empty:
                        self.wfile.write(b": keepalive\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                return
            finally:
                stream_hub.unsubscribe(q)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            req_workspace = (qs.get("workspace") or [None])[0]
            req_channel = (qs.get("channel") or [None])[0]
            include_archived = (qs.get("include_archived") or ["0"])[0] in ("1", "true", "yes")

            if parsed.path == "/api/health":
                query_token = (qs.get("token") or [None])[0]
                if effective_auth.enabled and not self._is_authenticated(query_token=query_token):
                    self._send_json(
                        HTTPStatus.OK,
                        {"ok": True, "auth_required": True},
                    )
                    return
                ws_id, ws_path = registry.resolve(req_workspace)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "auth_required": effective_auth.enabled,
                        "default_workspace": registry.default_id,
                        "workspace": ws_id,
                        "repo": str(ws_path),
                    },
                )
                return
            if parsed.path == "/login":
                next_target = sanitize_next_path((qs.get("next") or ["/"])[0])
                if not effective_auth.enabled or self._is_authenticated():
                    self._send_redirect(next_target)
                    return
                self._send_bytes(
                    HTTPStatus.OK,
                    "text/html; charset=utf-8",
                    render_login_page(next_path=next_target),
                )
                return
            if not self._require_auth_or_respond(parsed, qs):
                return
            if parsed.path == "/api/workspaces":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "default_workspace": registry.default_id,
                        "workspaces": registry.list_workspaces(),
                    },
                )
                return
            if parsed.path == "/api/stream":
                self._serve_sse(req_workspace)
                return
            if parsed.path == "/api/state":
                try:
                    ws_id, ws_path = registry.resolve(req_workspace)
                    data = load_concord_state(
                        ws_path,
                        channel=req_channel,
                        include_archived=include_archived,
                        workspace_id=ws_id,
                    )
                    self._send_json(HTTPStatus.OK, data)
                except Exception as exc:  # pragma: no cover
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                return
            if parsed.path == "/api/role-rules":
                try:
                    _, ws_path = registry.resolve(req_workspace)
                    self._send_json(HTTPStatus.OK, list_role_rules(ws_path))
                except ConsoleActionError as exc:
                    self._send_json(exc.status_code, {"ok": False, "error": exc.message})
                except Exception as exc:  # pragma: no cover
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
                return
            if parsed.path.startswith("/api/agent-rules/"):
                raw_agent_id = parsed.path[len("/api/agent-rules/") :]
                if raw_agent_id and "/" not in raw_agent_id:
                    try:
                        _, ws_path = registry.resolve(req_workspace)
                        agent_id = unquote(raw_agent_id)
                        self._send_json(HTTPStatus.OK, get_agent_rule(ws_path, agent_id=agent_id))
                    except ConsoleActionError as exc:
                        self._send_json(exc.status_code, {"ok": False, "error": exc.message})
                    except Exception as exc:  # pragma: no cover
                        self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})
                    return
            if parsed.path == "/api/templates":
                try:
                    _, ws_path = registry.resolve(req_workspace)
                    catalog = load_template_catalog(ws_path)
                    self._send_json(HTTPStatus.OK, catalog)
                except Exception as exc:  # pragma: no cover
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                return
            if parsed.path == "/api/postmortem":
                try:
                    _, ws_path = registry.resolve(req_workspace)
                    req_task_id = (qs.get("task_id") or [None])[0]
                    req_fmt = ((qs.get("format") or ["json"])[0] or "json").strip().lower()
                    want_download = (qs.get("download") or ["0"])[0] in ("1", "true", "yes")
                    report = build_postmortem_report(
                        ws_path,
                        task_id=req_task_id,
                        channel=req_channel,
                    )
                    if req_fmt in ("markdown", "md"):
                        md_text = render_postmortem_markdown(report)
                        raw = md_text.encode("utf-8")
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "text/markdown; charset=utf-8")
                        self.send_header("Content-Length", str(len(raw)))
                        self.send_header("Cache-Control", "no-store")
                        if want_download:
                            slug = re.sub(r"[^A-Za-z0-9._-]+", "-", (req_task_id or req_channel or ws_path.name)).strip("-") or "postmortem"
                            self.send_header("Content-Disposition", f'attachment; filename="concord-postmortem-{slug}.md"')
                        self.end_headers()
                        self.wfile.write(raw)
                        return
                    self._send_json(HTTPStatus.OK, report)
                except Exception as exc:  # pragma: no cover
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                return

            file_map = {
                "/": ("index.html", "text/html; charset=utf-8"),
                "/index.html": ("index.html", "text/html; charset=utf-8"),
                "/style.css": ("style.css", "text/css; charset=utf-8"),
                "/composer.css": ("composer.css", "text/css; charset=utf-8"),
                "/collaboration.css": ("collaboration.css", "text/css; charset=utf-8"),
                "/rules.css": ("rules.css", "text/css; charset=utf-8"),
                "/app.js": ("app.js", "application/javascript; charset=utf-8"),
            }
            target = file_map.get(parsed.path)
            if target is not None:
                filename, ctype = target
                file_path = STATIC_DIR / filename
                if not file_path.exists():
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Missing {filename}"})
                    return
                self._send_bytes(HTTPStatus.OK, ctype, file_path.read_bytes())
                return

            if parsed.path.startswith("/icons/"):
                self._serve_static_dir(
                    parsed.path,
                    prefix="/icons/",
                    subdir="icons",
                    allowed_types=ICON_CONTENT_TYPES,
                    cache_control="public, max-age=86400",
                )
                return

            if parsed.path.startswith("/js/"):
                self._serve_static_dir(
                    parsed.path,
                    prefix="/js/",
                    subdir="js",
                    allowed_types=JS_CONTENT_TYPES,
                    cache_control="no-store",
                    require_allowed_ext=True,
                )
                return

            if parsed.path.startswith("/assets/"):
                self._serve_static_dir(
                    parsed.path,
                    prefix="/assets/",
                    subdir="assets",
                    allowed_types=ASSET_CONTENT_TYPES,
                    cache_control="no-store",
                    require_allowed_ext=True,
                )
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path == "/login":
                if not effective_auth.enabled:
                    self._send_redirect("/")
                    return
                try:
                    content_length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    content_length = 0
                raw_body = self.rfile.read(min(max(content_length, 0), 4096)).decode("utf-8", errors="replace")
                form = parse_qs(raw_body, keep_blank_values=True)
                token = (form.get("token") or [""])[0].strip()
                next_target = sanitize_next_path((form.get("next") or ["/"])[0])
                if effective_auth.verify_token(token):
                    self._send_redirect(
                        next_target,
                        set_cookie=effective_auth.build_set_cookie_header(secure=self._is_secure_request()),
                    )
                    return
                self._send_bytes(
                    HTTPStatus.UNAUTHORIZED,
                    "text/html; charset=utf-8",
                    render_login_page(next_path=next_target, error="Invalid access token."),
                )
                return
            if parsed.path == "/logout":
                self._send_redirect(
                    "/login" if effective_auth.enabled else "/",
                    set_cookie=effective_auth.build_set_cookie_header(
                        secure=self._is_secure_request(),
                        clear=True,
                    ),
                )
                return
            if parsed.path.startswith("/api/actions/"):
                qs = parse_qs(parsed.query)
                if not self._require_auth_or_respond(parsed, qs):
                    return
                self._handle_console_action(parsed.path, qs)
                return
            if parsed.path.startswith("/api/agent-rules/") and parsed.path.endswith("/push"):
                qs = parse_qs(parsed.query)
                if not self._require_auth_or_respond(parsed, qs):
                    return
                raw_agent_id = parsed.path[len("/api/agent-rules/") : -len("/push")]
                if raw_agent_id and "/" not in raw_agent_id:
                    self._handle_agent_rule_push(unquote(raw_agent_id), qs)
                    return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_PUT(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            if not self._require_auth_or_respond(parsed, qs):
                return
            if parsed.path == "/api/role-rules" or parsed.path.startswith("/api/role-rules/"):
                path_role = ""
                if parsed.path.startswith("/api/role-rules/"):
                    path_role = unquote(parsed.path[len("/api/role-rules/") :])
                    if not path_role or "/" in path_role:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})
                        return
                self._handle_role_rule_put(path_role, qs)
                return
            if parsed.path.startswith("/api/agent-rules/"):
                raw_agent_id = parsed.path[len("/api/agent-rules/") :]
                if raw_agent_id and "/" not in raw_agent_id:
                    self._handle_agent_rule_put(unquote(raw_agent_id), qs)
                    return
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})

        def do_DELETE(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            if not self._require_auth_or_respond(parsed, qs):
                return
            if parsed.path == "/api/role-rules" or parsed.path.startswith("/api/role-rules/"):
                path_role = ""
                if parsed.path.startswith("/api/role-rules/"):
                    path_role = unquote(parsed.path[len("/api/role-rules/") :])
                    if not path_role or "/" in path_role:
                        self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})
                        return
                self._handle_role_rule_delete(path_role, qs)
                return
            if parsed.path.startswith("/api/agent-rules/"):
                raw_agent_id = parsed.path[len("/api/agent-rules/") :]
                if raw_agent_id and "/" not in raw_agent_id:
                    self._handle_agent_rule_delete(unquote(raw_agent_id), qs)
                    return
            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Not found"})

        def _handle_role_rule_put(self, path_role: str, qs: dict[str, list[str]]) -> None:
            try:
                body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (qs.get("workspace", [None])[0])
                _, ws_path = registry.resolve(req_workspace)
                role_key = path_role or str(body.get("role_key") or "")
                result = upsert_role_rule(
                    ws_path,
                    role_key=role_key,
                    content=str(body.get("content") or ""),
                )
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": exc.message})
            except Exception as exc:  # pragma: no cover
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

        def _handle_role_rule_delete(self, path_role: str, qs: dict[str, list[str]]) -> None:
            try:
                body: dict[str, Any] = {}
                if int(self.headers.get("Content-Length", "0") or "0") > 0:
                    body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (qs.get("workspace", [None])[0])
                _, ws_path = registry.resolve(req_workspace)
                role_key = path_role or str(body.get("role_key") or "") or str((qs.get("role_key") or [""])[0])
                result = delete_role_rule(ws_path, role_key=role_key)
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": exc.message})
            except Exception as exc:  # pragma: no cover
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

        def _handle_agent_rule_put(self, agent_id: str, qs: dict[str, list[str]]) -> None:
            try:
                body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (qs.get("workspace", [None])[0])
                _, ws_path = registry.resolve(req_workspace)
                role_key_provided = "role_key" in body
                raw_role = body.get("role_key") if role_key_provided else None
                raw_content = body.get("content") if "content" in body else None
                raw_enabled = body.get("enabled") if "enabled" in body else None
                result = upsert_agent_rule(
                    ws_path,
                    agent_id=agent_id,
                    role_key=None if raw_role is None else str(raw_role),
                    content=None if raw_content is None else str(raw_content),
                    enabled=None if raw_enabled is None else bool(raw_enabled),
                    role_key_provided=role_key_provided,
                )
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": exc.message})
            except Exception as exc:  # pragma: no cover
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

        def _handle_agent_rule_delete(self, agent_id: str, qs: dict[str, list[str]]) -> None:
            try:
                body: dict[str, Any] = {}
                if int(self.headers.get("Content-Length", "0") or "0") > 0:
                    body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (qs.get("workspace", [None])[0])
                _, ws_path = registry.resolve(req_workspace)
                result = delete_agent_rule(ws_path, agent_id=agent_id)
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": exc.message})
            except Exception as exc:  # pragma: no cover
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

        def _handle_agent_rule_push(self, agent_id: str, qs: dict[str, list[str]]) -> None:
            try:
                body: dict[str, Any] = {}
                if int(self.headers.get("Content-Length", "0") or "0") > 0:
                    body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (qs.get("workspace", [None])[0])
                _, ws_path = registry.resolve(req_workspace)
                result = push_agent_rule(
                    ws_path,
                    agent_id=agent_id,
                    sender_alias=str(body.get("sender_alias") or "人类控制台"),
                )
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": exc.message})
            except Exception as exc:  # pragma: no cover
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": str(exc)})

        def _read_json_body(self, max_bytes: int = 65536) -> dict[str, Any]:
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                raise ConsoleActionError(400, "无效的 Content-Length")
            if content_length < 0 or content_length > max_bytes:
                raise ConsoleActionError(413, "请求体过大")
            raw = self.rfile.read(content_length) if content_length > 0 else b"{}"
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise ConsoleActionError(400, "请求体必须是合法 JSON")
            if not isinstance(data, dict):
                raise ConsoleActionError(400, "请求体必须是 JSON 对象")
            return data

        def _handle_console_action(self, action_path: str, qs: dict[str, list[str]]) -> None:
            try:
                body = self._read_json_body()
                req_workspace = str(body.get("workspace") or "").strip() or (
                    qs.get("workspace", [None])[0]
                )
                _, ws_path = registry.resolve(req_workspace)

                if action_path == "/api/actions/pr/review":
                    raw_pr = body.get("pr_number")
                    try:
                        pr_number = int(raw_pr) if not isinstance(raw_pr, bool) else -1
                    except (TypeError, ValueError):
                        pr_number = -1
                    result = review_pr(
                        ws_path,
                        task_id=str(body.get("task_id") or ""),
                        pr_number=pr_number,
                        verdict=str(body.get("verdict") or ""),
                        comment=str(body.get("comment") or ""),
                        reviewer_alias=str(body.get("reviewer_alias") or "人类控制台"),
                    )
                elif action_path == "/api/actions/pr/merge":
                    raw_pr = body.get("pr_number")
                    try:
                        pr_number = int(raw_pr) if not isinstance(raw_pr, bool) else -1
                    except (TypeError, ValueError):
                        pr_number = -1
                    result = merge_pr(
                        ws_path,
                        task_id=str(body.get("task_id") or ""),
                        pr_number=pr_number,
                        comment=str(body.get("comment") or ""),
                        reviewer_alias=str(body.get("reviewer_alias") or "人类控制台"),
                        force=body.get("force") is True,
                    )
                elif action_path == "/api/actions/conflict/notify":
                    result = notify_conflict_coordinator(
                        ws_path,
                        file_path=str(body.get("file_path") or ""),
                        tasks=body.get("tasks") if isinstance(body.get("tasks"), list) else [],
                        open_prs=body.get("open_prs") if isinstance(body.get("open_prs"), list) else [],
                        recipient_agent_id=str(body.get("recipient_agent_id") or "") or None,
                        note=str(body.get("note") or ""),
                        channel_id=str(body.get("channel_id") or "") or None,
                        sender_alias=str(body.get("sender_alias") or "人类控制台"),
                    )
                elif action_path == "/api/actions/agent/steer":
                    result = steer_agent(
                        ws_path,
                        recipient_agent_id=str(body.get("recipient_agent_id") or ""),
                        content=str(body.get("content") or ""),
                        task_id=str(body.get("task_id") or "") or None,
                        channel_id=str(body.get("channel_id") or "") or None,
                        expects_reply=body.get("expects_reply") is not False,
                        sender_alias=str(body.get("sender_alias") or "人类控制台"),
                    )
                elif action_path == "/api/actions/channel/archive":
                    result = archive_channel(
                        ws_path,
                        channel_id=str(body.get("channel_id") or ""),
                        archived=body.get("archived") is not False,
                    )
                elif action_path == "/api/actions/agent/kick":
                    result = kick_agent(
                        ws_path,
                        agent_id=str(body.get("agent_id") or ""),
                        reason=str(body.get("reason") or ""),
                    )
                else:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "Unknown console action"})
                    return
                self._send_json(HTTPStatus.OK, result)
            except ConsoleActionError as exc:
                payload: dict[str, Any] = {"ok": False, "error": exc.message}
                if getattr(exc, "extra", None):
                    payload.update(exc.extra)
                self._send_json(exc.status_code, payload)
            except Exception as exc:  # pragma: no cover
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "error": str(exc)},
                )

        def _serve_static_dir(
            self,
            url_path: str,
            *,
            prefix: str,
            subdir: str,
            allowed_types: dict[str, str],
            cache_control: str,
            require_allowed_ext: bool = False,
        ) -> None:
            """Serve static files under a fixed subdirectory, refusing path traversal."""
            rel = url_path[len(prefix) :]
            root = (STATIC_DIR / subdir).resolve()
            try:
                file_path = (root / rel).resolve()
            except (OSError, ValueError):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            if root not in file_path.parents or not file_path.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            suffix = file_path.suffix.lower()
            if require_allowed_ext and suffix not in allowed_types:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            ctype = allowed_types.get(suffix, "application/octet-stream")
            self._send_bytes(
                HTTPStatus.OK,
                ctype,
                file_path.read_bytes(),
                cache_control=cache_control,
            )

    return ConcordDashboardHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Read-only web dashboard for Concord")
    parser.add_argument(
        "--repo",
        action="append",
        default=[],
        help="Path to repository containing .concord/concord.db (repeatable)",
    )
    parser.add_argument(
        "--no-discover",
        action="store_true",
        help="Disable automatic discovery of sibling repositories under $HOME",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8788, help="Bind port (default: 8788)")
    parser.add_argument(
        "--token",
        default=None,
        help="Optional access token (or set CONCORD_DASHBOARD_TOKEN)",
    )
    parser.add_argument(
        "--no-auth",
        action="store_true",
        help="Disable automatic token auth when binding a non-loopback host",
    )
    args = parser.parse_args()

    auth_config = resolve_auth_config(
        host=args.host,
        cli_token=args.token,
        no_auth=args.no_auth,
    )
    explicit = [Path(r) for r in args.repo]
    repos = discover_workspaces(explicit, auto_discover=not args.no_discover)
    registry = WorkspaceRegistry(repos)
    registry.broadcaster_for(registry.default_id)
    server = ConcordHTTPServer(
        (args.host, args.port),
        make_handler(registry, auth_config=auth_config),
    )
    base_url = f"http://{args.host}:{args.port}"
    print(
        f"Concord Web Dashboard running at {base_url} "
        f"(default: {registry.default_id}, workspaces: {len(repos)})",
        flush=True,
    )
    if auth_config.enabled:
        if auth_config.auto_generated:
            print(
                f"Auth: auto-generated token for non-loopback bind. Open: {base_url}/?token={auth_config.token}",
                flush=True,
            )
        else:
            print("Auth: enabled (session cookie or Bearer/X-Concord-Token required)", flush=True)
    elif auth_config.disabled_explicitly and not is_loopback_host(args.host):
        print(
            "Warning: authentication explicitly disabled (--no-auth) on non-loopback bind.",
            flush=True,
        )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        registry.stop_all()
        server.server_close()


if __name__ == "__main__":
    main()
