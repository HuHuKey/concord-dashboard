"""Structured collaboration postmortem & bottleneck analytics for Concord Dashboard.

Reads `.concord/concord.db` in strict read-only mode and aggregates:
- Who changed what (per-agent tasks, PRs, changed files, reviews, messages)
- PR rework rounds & review lifecycle durations
- Reviewer bug interceptions (`request_changes` -> resolved)
- Stage wait-time bottlenecks (PR first-review wait, review-to-merge wait, message latency)

Exports both structured JSON (for UI rendering) and clean Markdown (for one-click copy/download).
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    raw = str(ts).strip()
    if not raw:
        return None
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _diff_sec(start_ts: str | None, end_ts: str | None) -> float | None:
    s = _parse_iso(start_ts)
    e = _parse_iso(end_ts)
    if s is None or e is None:
        return None
    delta = (e - s).total_seconds()
    return round(delta, 2) if delta >= 0 else None


def _parse_json_list(raw: Any) -> list[str]:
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


def _fmt_duration(seconds: float | None) -> str:
    if seconds is None:
        return "—"
    sec = int(round(seconds))
    if sec < 60:
        return f"{sec}s"
    if sec < 3600:
        mins, rem = divmod(sec, 60)
        return f"{mins}m {rem}s" if rem else f"{mins}m"
    hours, rem = divmod(sec, 3600)
    mins = rem // 60
    return f"{hours}h {mins}m" if mins else f"{hours}h"


def _summarize_wait(samples: list[tuple[float, str]]) -> dict[str, Any]:
    if not samples:
        return {"count": 0, "avg_sec": None, "max_sec": None, "slowest": None}
    values = [v for v, _ in samples]
    max_val, slowest_label = max(samples, key=lambda item: item[0])
    return {
        "count": len(values),
        "avg_sec": round(sum(values) / len(values), 2),
        "max_sec": round(max_val, 2),
        "slowest": slowest_label,
    }


def _open_readonly(repo_path: Path) -> sqlite3.Connection | None:
    db_path = repo_path / ".concord" / "concord.db"
    if not db_path.is_file():
        return None
    uri = f"file:{db_path.resolve().as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def build_postmortem_report(
    repo_path: Path,
    *,
    task_id: str | None = None,
    channel: str | None = None,
) -> dict[str, Any]:
    """Generate a structured collaboration postmortem & bottleneck report."""
    now = datetime.now(timezone.utc)
    clean_task_id = (task_id or "").strip() or None
    clean_channel = (channel or "").strip() or None
    if clean_channel == "all":
        clean_channel = None

    empty_report: dict[str, Any] = {
        "scope": {
            "repo_name": repo_path.name,
            "task_id": clean_task_id,
            "channel": clean_channel or "all",
            "generated_at": now.isoformat(),
            "window_start": None,
            "window_end": None,
            "wall_clock_sec": None,
        },
        "overview": {
            "total_tasks": 0,
            "completed_tasks": 0,
            "active_tasks": 0,
            "review_tasks": 0,
            "total_prs": 0,
            "merged_prs": 0,
            "open_prs": 0,
            "closed_prs": 0,
            "total_rework_rounds": 0,
            "total_reviews": 0,
            "bug_interceptions_count": 0,
            "resolved_interceptions_count": 0,
            "total_messages": 0,
            "failed_messages": 0,
            "unreplied_messages": 0,
            "total_handoffs": 0,
            "total_events": 0,
            "unique_files_changed": 0,
        },
        "contributors": [],
        "pr_lifecycle": [],
        "bug_interceptions": [],
        "bottlenecks": {
            "pr_first_review_wait": _summarize_wait([]),
            "pr_review_to_merge_wait": _summarize_wait([]),
            "pr_open_to_merge_duration": _summarize_wait([]),
            "message_delivery_wait": _summarize_wait([]),
            "message_reply_wait": _summarize_wait([]),
            "top_findings": [],
        },
    }

    conn = _open_readonly(repo_path)
    if conn is None:
        empty_report["error"] = "当前工作区尚未初始化 concord.db"
        return empty_report

    try:
        # 1. Agents alias lookup
        alias_map: dict[str, str] = {}
        if _table_exists(conn, "agents"):
            agent_cols = _table_columns(conn, "agents")
            has_alias = "alias" in agent_cols
            sql = "SELECT agent_id, alias FROM agents" if has_alias else "SELECT agent_id FROM agents"
            for row in conn.execute(sql).fetchall():
                aid = str(row["agent_id"])
                al = str(row["alias"]).strip() if has_alias and row["alias"] else ""
                alias_map[aid] = al or aid

        # 2. Tasks
        task_rows: list[sqlite3.Row] = []
        if _table_exists(conn, "tasks"):
            task_cols = _table_columns(conn, "tasks")
            clauses: list[str] = []
            params: list[Any] = []
            if clean_task_id:
                clauses.append("task_id = ?")
                params.append(clean_task_id)
            if clean_channel and "channel_id" in task_cols:
                clauses.append("COALESCE(channel_id, 'general') = ?")
                params.append(clean_channel)
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            task_rows = conn.execute(
                f"SELECT * FROM tasks {where} ORDER BY created_at ASC",
                params,
            ).fetchall()

        scoped_task_ids = {str(r["task_id"]) for r in task_rows}
        timestamps: list[str] = []
        for r in task_rows:
            for col in ("created_at", "updated_at"):
                if col in r.keys() and r[col]:
                    timestamps.append(str(r[col]))

        # 3. PR contributions & reviews
        pr_rows: list[sqlite3.Row] = []
        review_rows: list[sqlite3.Row] = []
        if _table_exists(conn, "task_contributions"):
            if clean_task_id:
                pr_rows = conn.execute(
                    "SELECT * FROM task_contributions WHERE task_id = ? ORDER BY created_at ASC",
                    (clean_task_id,),
                ).fetchall()
            elif clean_channel:
                if scoped_task_ids:
                    placeholders = ", ".join("?" for _ in scoped_task_ids)
                    pr_rows = conn.execute(
                        f"SELECT * FROM task_contributions WHERE task_id IN ({placeholders}) ORDER BY created_at ASC",
                        list(scoped_task_ids),
                    ).fetchall()
            else:
                pr_rows = conn.execute(
                    "SELECT * FROM task_contributions ORDER BY created_at ASC"
                ).fetchall()

        if pr_rows and _table_exists(conn, "task_contribution_reviews"):
            pr_ids = [int(r["id"]) for r in pr_rows]
            placeholders = ", ".join("?" for _ in pr_ids)
            review_rows = conn.execute(
                f"SELECT * FROM task_contribution_reviews WHERE contribution_id IN ({placeholders}) ORDER BY created_at ASC, id ASC",
                pr_ids,
            ).fetchall()

        reviews_by_pr: dict[int, list[sqlite3.Row]] = {}
        for rv in review_rows:
            reviews_by_pr.setdefault(int(rv["contribution_id"]), []).append(rv)
            if rv["created_at"]:
                timestamps.append(str(rv["created_at"]))

        # 4. Handoffs
        handoff_rows: list[sqlite3.Row] = []
        if _table_exists(conn, "handoffs"):
            if clean_task_id:
                handoff_rows = conn.execute(
                    "SELECT * FROM handoffs WHERE task_id = ? ORDER BY created_at ASC",
                    (clean_task_id,),
                ).fetchall()
            elif clean_channel:
                if scoped_task_ids:
                    placeholders = ", ".join("?" for _ in scoped_task_ids)
                    handoff_rows = conn.execute(
                        f"SELECT * FROM handoffs WHERE task_id IN ({placeholders}) ORDER BY created_at ASC",
                        list(scoped_task_ids),
                    ).fetchall()
            else:
                handoff_rows = conn.execute("SELECT * FROM handoffs ORDER BY created_at ASC").fetchall()

        # 5. Agent messages
        message_rows: list[sqlite3.Row] = []
        if _table_exists(conn, "agent_messages"):
            msg_cols = _table_columns(conn, "agent_messages")
            clauses = []
            params = []
            if clean_task_id:
                clauses.append("task_id = ?")
                params.append(clean_task_id)
            elif clean_channel and "channel_id" in msg_cols:
                clauses.append("COALESCE(channel_id, 'general') = ?")
                params.append(clean_channel)
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            message_rows = conn.execute(
                f"SELECT * FROM agent_messages {where} ORDER BY created_at ASC",
                params,
            ).fetchall()
            for m in message_rows:
                if m["created_at"]:
                    timestamps.append(str(m["created_at"]))

        # 6. Events
        event_count = 0
        if _table_exists(conn, "events"):
            ev_cols = _table_columns(conn, "events")
            clauses = []
            params = []
            skip_events_query = False
            if clean_task_id:
                clauses.append("task_id = ?")
                params.append(clean_task_id)
            elif clean_channel:
                if "channel_id" in ev_cols:
                    clauses.append("COALESCE(channel_id, 'general') = ?")
                    params.append(clean_channel)
                elif scoped_task_ids:
                    placeholders = ", ".join("?" for _ in scoped_task_ids)
                    clauses.append(f"task_id IN ({placeholders})")
                    params.extend(sorted(scoped_task_ids))
                else:
                    skip_events_query = True
            if not skip_events_query:
                where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
                row = conn.execute(f"SELECT COUNT(*) AS cnt FROM events {where}", params).fetchone()
                event_count = int(row["cnt"] or 0) if row else 0

        # ---- Aggregate Contributors, PR Lifecycle, Bug Interceptions, Bottlenecks ----
        contributors_map: dict[str, dict[str, Any]] = {}

        def _ensure_contributor(agent_id: str | None) -> dict[str, Any] | None:
            aid = str(agent_id or "").strip()
            if not aid:
                return None
            if aid not in contributors_map:
                contributors_map[aid] = {
                    "agent_id": aid,
                    "alias": alias_map.get(aid, aid),
                    "tasks_owned": 0,
                    "prs_authored": 0,
                    "prs_merged": 0,
                    "rework_rounds": 0,
                    "files_set": set(),
                    "reviews_given": 0,
                    "approvals_given": 0,
                    "changes_requested_given": 0,
                    "messages_sent": 0,
                }
            return contributors_map[aid]

        all_changed_files: set[str] = set()
        completed_tasks = 0
        active_tasks = 0
        review_tasks = 0

        for t in task_rows:
            st = str(t["status"] or "")
            if st in ("complete", "completed", "done", "closed"):
                completed_tasks += 1
            elif st in ("review_ready", "handoff"):
                review_tasks += 1
            else:
                active_tasks += 1
            owner = t["assigned_agent_id"] if "assigned_agent_id" in t.keys() and t["assigned_agent_id"] else t["agent_id"]
            c = _ensure_contributor(owner)
            if c is not None:
                c["tasks_owned"] += 1
                for f in _parse_json_list(t["expected_files"] if "expected_files" in t.keys() else "[]"):
                    c["files_set"].add(f)

        for h in handoff_rows:
            author = h["agent_id"] if "agent_id" in h.keys() else None
            c = _ensure_contributor(author)
            files = _parse_json_list(h["files_changed"] if "files_changed" in h.keys() else "[]")
            all_changed_files.update(files)
            if c is not None:
                c["files_set"].update(files)

        pr_lifecycle: list[dict[str, Any]] = []
        bug_interceptions: list[dict[str, Any]] = []
        first_review_samples: list[tuple[float, str]] = []
        review_to_merge_samples: list[tuple[float, str]] = []
        open_to_merge_samples: list[tuple[float, str]] = []
        total_rework_rounds = 0
        merged_prs = 0
        open_prs = 0
        closed_prs = 0

        for pr in pr_rows:
            pr_id = int(pr["id"])
            pr_task_id = str(pr["task_id"])
            pr_num = int(pr["pr_number"])
            pr_title = str(pr["title"] or "")
            pr_status = str(pr["status"] or "open")
            pr_rev = int(pr["revision"] or 1)
            pr_author = str(pr["author_agent_id"] or "")
            changed_files = _parse_json_list(pr["changed_files"])
            tests_run = _parse_json_list(pr["tests_run"])
            all_changed_files.update(changed_files)

            if pr_status == "merged":
                merged_prs += 1
            elif pr_status == "closed":
                closed_prs += 1
            else:
                open_prs += 1

            for col in ("created_at", "updated_at", "merged_at"):
                if col in pr.keys() and pr[col]:
                    timestamps.append(str(pr[col]))

            revs = reviews_by_pr.get(pr_id, [])
            req_changes_count = 0
            approvals_count = 0
            first_review_at: str | None = None
            last_review_at: str | None = None

            for rv in revs:
                verdict = str(rv["verdict"] or "")
                reviewer = str(rv["reviewer_agent_id"] or "")
                rv_ts = str(rv["created_at"] or "")
                if first_review_at is None and rv_ts:
                    first_review_at = rv_ts
                if rv_ts:
                    last_review_at = rv_ts

                rc = _ensure_contributor(reviewer)
                if rc is not None:
                    rc["reviews_given"] += 1
                    if verdict == "approve":
                        rc["approvals_given"] += 1
                    elif verdict == "request_changes":
                        rc["changes_requested_given"] += 1

                if verdict == "approve":
                    approvals_count += 1
                elif verdict == "request_changes":
                    req_changes_count += 1
                    rv_rev = int(rv["revision"] or 1)
                    resolved = pr_status in ("approved", "merged") or pr_rev > rv_rev
                    bug_interceptions.append(
                        {
                            "task_id": pr_task_id,
                            "pr_number": pr_num,
                            "pr_title": pr_title,
                            "reviewer_agent_id": reviewer,
                            "reviewer_alias": alias_map.get(reviewer, reviewer),
                            "author_agent_id": pr_author,
                            "author_alias": alias_map.get(pr_author, pr_author),
                            "revision": rv_rev,
                            "comment": str(rv["comment"] or ""),
                            "created_at": rv_ts,
                            "pr_status": pr_status,
                            "resolved": resolved,
                        }
                    )

            rework_rounds = max(pr_rev - 1, req_changes_count)
            total_rework_rounds += rework_rounds

            ac = _ensure_contributor(pr_author)
            if ac is not None:
                ac["prs_authored"] += 1
                if pr_status == "merged":
                    ac["prs_merged"] += 1
                ac["rework_rounds"] += rework_rounds
                ac["files_set"].update(changed_files)

            label = f"{pr_task_id} PR #{pr_num} ({pr_title[:32]})"
            first_wait = _diff_sec(pr["created_at"], first_review_at)
            if first_wait is not None:
                first_review_samples.append((first_wait, label))

            merged_at = pr["merged_at"] if "merged_at" in pr.keys() else None
            r2m_wait = _diff_sec(last_review_at, merged_at) if merged_at and last_review_at else None
            if r2m_wait is not None:
                review_to_merge_samples.append((r2m_wait, label))

            o2m_dur = _diff_sec(pr["created_at"], merged_at) if merged_at else None
            if o2m_dur is not None:
                open_to_merge_samples.append((o2m_dur, label))

            pr_lifecycle.append(
                {
                    "task_id": pr_task_id,
                    "pr_number": pr_num,
                    "title": pr_title,
                    "author_agent_id": pr_author,
                    "author_alias": alias_map.get(pr_author, pr_author),
                    "status": pr_status,
                    "revision": pr_rev,
                    "rework_rounds": rework_rounds,
                    "changed_files": changed_files,
                    "tests_run": tests_run,
                    "review_count": len(revs),
                    "request_changes_count": req_changes_count,
                    "approvals_count": approvals_count,
                    "first_review_wait_sec": first_wait,
                    "review_to_merge_sec": r2m_wait,
                    "open_to_merge_sec": o2m_dur,
                    "created_at": pr["created_at"],
                    "merged_at": merged_at,
                }
            )

        # Messages latency & counts
        delivery_samples: list[tuple[float, str]] = []
        reply_samples: list[tuple[float, str]] = []
        failed_messages = 0
        unreplied_messages = 0
        for m in message_rows:
            m_keys = set(m.keys())
            sender = str(m["sender_agent_id"] or "")
            sc = _ensure_contributor(sender)
            if sc is not None:
                sc["messages_sent"] += 1
            st = str(m["status"] or "")
            if st == "failed":
                failed_messages += 1
            if "expects_reply" in m_keys and m["expects_reply"] and st not in ("replied", "failed"):
                unreplied_messages += 1
            m_label = f"{alias_map.get(sender, sender)} -> {alias_map.get(str(m['recipient_agent_id'] or ''), str(m['recipient_agent_id'] or ''))}"
            if "delivered_at" in m_keys and m["delivered_at"]:
                d_sec = _diff_sec(m["created_at"], m["delivered_at"])
                if d_sec is not None:
                    delivery_samples.append((d_sec, m_label))
            if "replied_at" in m_keys and m["replied_at"]:
                r_sec = _diff_sec(m["created_at"], m["replied_at"])
                if r_sec is not None:
                    reply_samples.append((r_sec, m_label))

        contributors: list[dict[str, Any]] = []
        for item in contributors_map.values():
            files_sorted = sorted(item.pop("files_set"))
            item["files_touched_count"] = len(files_sorted)
            item["files_touched"] = files_sorted[:12]
            contributors.append(item)
        contributors.sort(
            key=lambda c: (
                -(c["prs_authored"] * 3 + c["reviews_given"] * 2 + c["tasks_owned"] * 2 + c["messages_sent"]),
                c["agent_id"],
            )
        )

        # Window span
        parsed_ts = sorted(dt for dt in (_parse_iso(t) for t in timestamps) if dt is not None)
        window_start = parsed_ts[0].isoformat() if parsed_ts else None
        window_end = parsed_ts[-1].isoformat() if parsed_ts else None
        wall_clock_sec = round((parsed_ts[-1] - parsed_ts[0]).total_seconds(), 2) if len(parsed_ts) >= 2 else None

        # Ranked bottleneck findings
        first_review_summary = _summarize_wait(first_review_samples)
        r2m_summary = _summarize_wait(review_to_merge_samples)
        o2m_summary = _summarize_wait(open_to_merge_samples)
        deliv_summary = _summarize_wait(delivery_samples)
        reply_summary = _summarize_wait(reply_samples)

        findings: list[dict[str, Any]] = []
        if first_review_summary["max_sec"] is not None:
            sev = "high" if first_review_summary["max_sec"] >= 600 else ("medium" if first_review_summary["max_sec"] >= 120 else "low")
            findings.append(
                {
                    "severity": sev,
                    "category": "review_wait",
                    "title": "PR 首次评审等待耗时",
                    "detail": f"平均 {_fmt_duration(first_review_summary['avg_sec'])}，最长 {_fmt_duration(first_review_summary['max_sec'])}（{first_review_summary['slowest']}）",
                    "metric_sec": first_review_summary["max_sec"],
                }
            )
        if r2m_summary["max_sec"] is not None:
            sev = "high" if r2m_summary["max_sec"] >= 600 else ("medium" if r2m_summary["max_sec"] >= 120 else "low")
            findings.append(
                {
                    "severity": sev,
                    "category": "merge_wait",
                    "title": "评审完成至合并等待耗时",
                    "detail": f"平均 {_fmt_duration(r2m_summary['avg_sec'])}，最长 {_fmt_duration(r2m_summary['max_sec'])}（{r2m_summary['slowest']}）",
                    "metric_sec": r2m_summary["max_sec"],
                }
            )
        if total_rework_rounds > 0:
            rework_prs = sorted(
                [p for p in pr_lifecycle if p["rework_rounds"] > 0],
                key=lambda p: -p["rework_rounds"],
            )
            top_pr = rework_prs[0] if rework_prs else None
            findings.append(
                {
                    "severity": "high" if total_rework_rounds >= 3 else "medium",
                    "category": "rework",
                    "title": f"PR 返工轮次累计 {total_rework_rounds} 轮",
                    "detail": (
                        f"返工最多：{top_pr['task_id']} PR #{top_pr['pr_number']}（{top_pr['rework_rounds']} 轮，rev {top_pr['revision']}）"
                        if top_pr
                        else "存在评审打回返工记录"
                    ),
                    "metric_sec": None,
                }
            )
        if failed_messages > 0 or unreplied_messages > 0:
            findings.append(
                {
                    "severity": "high" if failed_messages > 0 else "medium",
                    "category": "messaging",
                    "title": f"消息投递异常 / 待回复（失败 {failed_messages} · 未回复 {unreplied_messages}）",
                    "detail": "建议检查离线会话或通过 Dashboard Steer 纠偏卡住的 Agent。",
                    "metric_sec": None,
                }
            )
        if reply_summary["max_sec"] is not None:
            sev = "medium" if reply_summary["max_sec"] >= 300 else "low"
            findings.append(
                {
                    "severity": sev,
                    "category": "message_reply",
                    "title": "跨 Agent 消息响应耗时",
                    "detail": f"平均 {_fmt_duration(reply_summary['avg_sec'])}，最长 {_fmt_duration(reply_summary['max_sec'])}（{reply_summary['slowest']}）",
                    "metric_sec": reply_summary["max_sec"],
                }
            )

        sev_rank = {"high": 0, "medium": 1, "low": 2}
        findings.sort(key=lambda f: (sev_rank.get(f["severity"], 9), -(f["metric_sec"] or 0)))

        return {
            "scope": {
                "repo_name": repo_path.name,
                "task_id": clean_task_id,
                "channel": clean_channel or "all",
                "generated_at": now.isoformat(),
                "window_start": window_start,
                "window_end": window_end,
                "wall_clock_sec": wall_clock_sec,
            },
            "overview": {
                "total_tasks": len(task_rows),
                "completed_tasks": completed_tasks,
                "active_tasks": active_tasks,
                "review_tasks": review_tasks,
                "total_prs": len(pr_rows),
                "merged_prs": merged_prs,
                "open_prs": open_prs,
                "closed_prs": closed_prs,
                "total_rework_rounds": total_rework_rounds,
                "total_reviews": len(review_rows),
                "bug_interceptions_count": len(bug_interceptions),
                "resolved_interceptions_count": sum(1 for b in bug_interceptions if b["resolved"]),
                "total_messages": len(message_rows),
                "failed_messages": failed_messages,
                "unreplied_messages": unreplied_messages,
                "total_handoffs": len(handoff_rows),
                "total_events": event_count,
                "unique_files_changed": len(all_changed_files),
            },
            "contributors": contributors,
            "pr_lifecycle": pr_lifecycle,
            "bug_interceptions": bug_interceptions,
            "bottlenecks": {
                "pr_first_review_wait": first_review_summary,
                "pr_review_to_merge_wait": r2m_summary,
                "pr_open_to_merge_duration": o2m_summary,
                "message_delivery_wait": deliv_summary,
                "message_reply_wait": reply_summary,
                "top_findings": findings,
            },
        }
    finally:
        conn.close()


def _md_cell(value: Any) -> str:
    return str(value if value is not None else "").replace("\r", " ").replace("\n", " ").replace("|", "\\|").strip()


def render_postmortem_markdown(report: dict[str, Any]) -> str:
    """Render a structured postmortem report dictionary into clean Markdown."""
    scope = report.get("scope") or {}
    ov = report.get("overview") or {}
    contributors = report.get("contributors") or []
    prs = report.get("pr_lifecycle") or []
    interceptions = report.get("bug_interceptions") or []
    bn = report.get("bottlenecks") or {}

    scope_title = scope.get("task_id") or f"频道 {scope.get('channel') or 'all'}"
    lines: list[str] = [
        f"# Concord 协作复盘报告 — {scope.get('repo_name', 'workspace')} ({scope_title})",
        "",
        f"- **生成时间**: {scope.get('generated_at', '')}",
        f"- **协作时间跨度**: {_fmt_duration(scope.get('wall_clock_sec'))} ({scope.get('window_start') or '—'} → {scope.get('window_end') or '—'})",
        "",
        "## 1. 总览指标",
        "",
        "| 指标 | 数值 |",
        "| --- | --- |",
        f"| 任务总数（已完成 / 进行中 / 待审） | {ov.get('total_tasks', 0)}（{ov.get('completed_tasks', 0)} / {ov.get('active_tasks', 0)} / {ov.get('review_tasks', 0)}） |",
        f"| PR 总数（已合并 / 进行中 / 已关闭） | {ov.get('total_prs', 0)}（{ov.get('merged_prs', 0)} / {ov.get('open_prs', 0)} / {ov.get('closed_prs', 0)}） |",
        f"| PR 返工累计轮次 | {ov.get('total_rework_rounds', 0)} |",
        f"| Reviewer 拦截缺陷（已解决 / 总计） | {ov.get('resolved_interceptions_count', 0)} / {ov.get('bug_interceptions_count', 0)} |",
        f"| 涉及改动文件数 | {ov.get('unique_files_changed', 0)} |",
        f"| 跨 Agent 消息（失败 / 待回复） | {ov.get('total_messages', 0)}（{ov.get('failed_messages', 0)} / {ov.get('unreplied_messages', 0)}） |",
        "",
        "## 2. 阶段等待耗时与瓶颈统计",
        "",
        "| 阶段指标 | 样本数 | 平均耗时 | 最长耗时 | 最慢项 |",
        "| --- | --- | --- | --- | --- |",
    ]
    stage_rows = [
        ("PR 首次评审等待", bn.get("pr_first_review_wait") or {}),
        ("评审至合并等待", bn.get("pr_review_to_merge_wait") or {}),
        ("PR 端到端合并周期", bn.get("pr_open_to_merge_duration") or {}),
        ("消息投递延迟", bn.get("message_delivery_wait") or {}),
        ("消息回复等待", bn.get("message_reply_wait") or {}),
    ]
    for label, stat in stage_rows:
        lines.append(
            f"| {label} | {stat.get('count', 0)} | {_fmt_duration(stat.get('avg_sec'))} | {_fmt_duration(stat.get('max_sec'))} | {_md_cell(stat.get('slowest')) or '—'} |"
        )

    findings = bn.get("top_findings") or []
    if findings:
        lines.extend(["", "### 关键瓶颈发现", ""])
        for f in findings:
            title = _md_cell(f.get("title", ""))
            detail = _md_cell(f.get("detail", ""))
            lines.append(f"- **[{str(f.get('severity', 'low')).upper()}] {title}**: {detail}")

    lines.extend(["", "## 3. 成员贡献明细（谁改了什么）", ""])
    if contributors:
        lines.extend(
            [
                "| 成员 | 负责任务 | PR 提交/合并 | 返工轮次 | 评审（通过/打回） | 消息数 | 触及文件 |",
                "| --- | --- | --- | --- | --- | --- | --- |",
            ]
        )
        for c in contributors:
            alias_cell = _md_cell(c["alias"])
            agent_cell = _md_cell(c["agent_id"])
            name = f"{alias_cell} (`{agent_cell}`)" if c["alias"] != c["agent_id"] else f"`{agent_cell}`"
            files_preview = ", ".join(f"`{_md_cell(f)}`" for f in (c.get("files_touched") or [])[:5])
            if c.get("files_touched_count", 0) > 5:
                files_preview += f" 等 {c['files_touched_count']} 个"
            lines.append(
                f"| {name} | {c['tasks_owned']} | {c['prs_authored']}/{c['prs_merged']} | {c['rework_rounds']} | "
                f"{c['reviews_given']} ({c['approvals_given']}/{c['changes_requested_given']}) | {c['messages_sent']} | {files_preview or '—'} |"
            )
    else:
        lines.append("_暂无成员贡献记录。_")

    lines.extend(["", "## 4. Reviewer 拦截记录（关键 Bug / 打回修改）", ""])
    if interceptions:
        for b in interceptions:
            status_tag = "已修复" if b.get("resolved") else "待修复"
            comment = _md_cell(b["comment"])
            lines.append(
                f"- **[{status_tag}] {_md_cell(b['task_id'])} PR #{b['pr_number']}** (rev {b['revision']}) — "
                f"Reviewer `{_md_cell(b['reviewer_alias'])}` 拦截了 `{_md_cell(b['author_alias'])}`：{comment}"
            )
    else:
        lines.append("_本次范围内无 `request_changes` 拦截记录。_")

    lines.extend(["", "## 5. PR 生命周期明细", ""])
    if prs:
        lines.extend(
            [
                "| 任务 / PR | 作者 | 状态 | 修订 / 返工 | 首审等待 | 端到端耗时 | 改动文件 |",
                "| --- | --- | --- | --- | --- | --- | --- |",
            ]
        )
        for p in prs:
            files_str = ", ".join(f"`{f}`" for f in (p.get("changed_files") or [])[:4]) or "—"
            lines.append(
                f"| {_md_cell(p['task_id'])} #{p['pr_number']} {_md_cell(p['title'])} | {_md_cell(p['author_alias'])} | {_md_cell(p['status'])} | "
                f"rev {p['revision']} / {p['rework_rounds']} 轮 | {_fmt_duration(p.get('first_review_wait_sec'))} | "
                f"{_fmt_duration(p.get('open_to_merge_sec'))} | {_md_cell(files_str)} |"
            )
    else:
        lines.append("_本次范围内暂无 PR 记录。_")

    lines.append("")
    return "\n".join(lines)
