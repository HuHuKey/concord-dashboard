#!/usr/bin/env python3
"""Read-only web dashboard server for a Concord repository."""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
from typing import Any
from urllib.parse import urlparse


STATIC_DIR = Path(__file__).resolve().parent

ICON_CONTENT_TYPES = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}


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


def load_concord_state(repo_path: Path) -> dict[str, Any]:
    """Read Concord SQLite database in strict read-only mode."""
    concord_dir = repo_path / ".concord"
    db_path = concord_dir / "concord.db"
    now = datetime.now(timezone.utc)

    if not db_path.exists():
        return {
            "error": f"Concord database not found at {db_path}",
            "repo": str(repo_path),
            "generated_at": now.isoformat(),
        }

    uri = f"file:{db_path}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA query_only = ON")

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

        agents: list[dict[str, Any]] = []
        for row in conn.execute("SELECT * FROM agents ORDER BY last_seen DESC"):
            item = dict(row)
            eps = endpoints_by_agent.get(item["agent_id"], [])
            connected = any(ep["status"] == "connected" and not ep["expired"] for ep in eps)
            hb_age = _age_seconds(item.get("heartbeat_at") or item.get("last_seen"), now)
            item["endpoints"] = eps
            item["reachable"] = connected
            item["heartbeat_age_seconds"] = hb_age
            item["liveness"] = "live" if (connected or (hb_age is not None and hb_age <= 180)) else "idle"
            agents.append(item)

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

        tasks: list[dict[str, Any]] = []
        for row in conn.execute("SELECT * FROM tasks ORDER BY updated_at DESC"):
            t = dict(row)
            for field in ("expected_files", "modules", "domains", "risk_tags"):
                t[field] = _parse_json_field(t.get(field), [])
            tid = t["task_id"]
            t["handoffs"] = handoffs_by_task.get(tid, [])
            t["reviews"] = reviews_by_task.get(tid, [])
            t["updates"] = updates_by_task.get(tid, [])
            t["ownership_events"] = ownership_by_task.get(tid, [])
            tasks.append(t)

        messages = [
            dict(row)
            for row in conn.execute("SELECT * FROM agent_messages ORDER BY created_at DESC LIMIT 200")
        ]
        events = [
            dict(row)
            for row in conn.execute("SELECT * FROM events ORDER BY id DESC LIMIT 200")
        ]
    finally:
        conn.close()

    overlaps = _compute_overlaps(tasks)
    failed_messages = [m for m in messages if m.get("status") == "failed"]

    work_state_meta: dict[str, Any] = {}
    work_state_path = concord_dir / "WORK_STATE.json"
    if work_state_path.exists():
        try:
            work_state_meta = json.loads(work_state_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            work_state_meta = {}

    return {
        "repo": str(repo_path),
        "repo_name": repo_path.name,
        "generated_at": now.isoformat(),
        "work_state_generated_at": work_state_meta.get("generated_at"),
        "agents": agents,
        "tasks": tasks,
        "messages": messages,
        "events": events,
        "alerts": {
            "overlaps": overlaps,
            "failed_messages": failed_messages,
        },
    }


def make_handler(repo_path: Path) -> type[BaseHTTPRequestHandler]:
    class ConcordDashboardHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_bytes(self, status: int, content_type: str, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self._send_bytes(status, "application/json; charset=utf-8", body)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urlparse(self.path)
            if parsed.path == "/api/health":
                self._send_json(HTTPStatus.OK, {"ok": True, "repo": str(repo_path)})
                return
            if parsed.path == "/api/state":
                try:
                    data = load_concord_state(repo_path)
                    self._send_json(HTTPStatus.OK, data)
                except Exception as exc:  # pragma: no cover
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})
                return

            file_map = {
                "/": ("index.html", "text/html; charset=utf-8"),
                "/index.html": ("index.html", "text/html; charset=utf-8"),
                "/style.css": ("style.css", "text/css; charset=utf-8"),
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
                self._serve_icon(parsed.path)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def _serve_icon(self, url_path: str) -> None:
            """Serve /icons/** from the icons directory, refusing path traversal."""
            rel = url_path[len("/icons/") :]
            icons_root = (STATIC_DIR / "icons").resolve()
            try:
                file_path = (icons_root / rel).resolve()
            except (OSError, ValueError):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            if icons_root not in file_path.parents or not file_path.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            ctype = ICON_CONTENT_TYPES.get(file_path.suffix.lower(), "application/octet-stream")
            self._send_bytes(HTTPStatus.OK, ctype, file_path.read_bytes())

    return ConcordDashboardHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Read-only web dashboard for Concord")
    parser.add_argument(
        "--repo",
        default="/home/hqj/StockPrediction",
        help="Path to repository containing .concord/concord.db",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8788, help="Bind port (default: 8788)")
    args = parser.parse_args()

    repo_path = Path(args.repo).expanduser().resolve()
    server = ThreadingHTTPServer((args.host, args.port), make_handler(repo_path))
    print(f"Concord Web Dashboard running at http://{args.host}:{args.port} (repo: {repo_path})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
