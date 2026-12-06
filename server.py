#!/usr/bin/env python3
"""Read-only web dashboard server for a Concord repository."""

from __future__ import annotations

import argparse
import ctypes
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
import select
import sqlite3
import struct
import threading
import time
from typing import Any
from urllib.parse import urlparse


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

_WATCHED_FILES = {"concord.db", "concord.db-wal", "WORK_STATE.json"}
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
        for row in conn.execute("SELECT * FROM agents ORDER BY first_seen ASC, agent_id ASC"):
            item = dict(row)
            eps = endpoints_by_agent.get(item["agent_id"], [])
            connected = any(ep["status"] == "connected" and not ep["expired"] for ep in eps)
            hb_age = _age_seconds(item.get("heartbeat_at") or item.get("last_seen"), now)
            item["endpoints"] = eps
            item["reachable"] = connected
            item["heartbeat_age_seconds"] = hb_age
            item["liveness"] = "live" if (connected or (hb_age is not None and hb_age <= 180)) else "idle"
            agents.append(item)

        # Keep online agent ordering independent of asynchronous watch heartbeats.
        online_agents = [a for a in agents if a["liveness"] == "live"]
        offline_agents = [a for a in agents if a["liveness"] != "live"]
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
        agents = online_agents + offline_agents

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
        ws_sig: tuple[int, int] | None = None
        try:
            st = self.work_state_path.stat()
            ws_sig = (st.st_mtime_ns, st.st_size)
        except OSError:
            ws_sig = None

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
            a_rows = conn.execute(
                "SELECT agent_id, COALESCE(alias,''), COALESCE(status,''), COALESCE(summary,''), COALESCE(branch,'') "
                "FROM agents ORDER BY agent_id"
            ).fetchall()
            ep_sig = conn.execute(
                "SELECT COUNT(*), COALESCE(SUM(CASE WHEN status='connected' THEN 1 ELSE 0 END), 0), "
                "COALESCE(MAX(updated_at), '') FROM agent_endpoints"
            ).fetchone()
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
            tuple(tuple(r) for r in a_rows),
            tuple(ep_sig),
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
            for p in (self.db_path, self.concord_dir / "concord.db-wal", self.work_state_path):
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


class ConcordHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_handler(repo_path: Path, broadcaster: StateBroadcaster | None = None) -> type[BaseHTTPRequestHandler]:
    stream_hub = broadcaster or StateBroadcaster(repo_path)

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
        ) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self._send_bytes(status, "application/json; charset=utf-8", body)

        def _serve_sse(self) -> None:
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
            if parsed.path == "/api/health":
                self._send_json(HTTPStatus.OK, {"ok": True, "repo": str(repo_path)})
                return
            if parsed.path == "/api/stream":
                self._serve_sse()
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

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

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
        default="/home/hqj/StockPrediction",
        help="Path to repository containing .concord/concord.db",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8788, help="Bind port (default: 8788)")
    args = parser.parse_args()

    repo_path = Path(args.repo).expanduser().resolve()
    broadcaster = StateBroadcaster(repo_path)
    server = ConcordHTTPServer((args.host, args.port), make_handler(repo_path, broadcaster))
    print(f"Concord Web Dashboard running at http://{args.host}:{args.port} (repo: {repo_path})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        broadcaster.stop()
        server.server_close()


if __name__ == "__main__":
    main()
