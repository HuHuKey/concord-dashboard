# Concord Dashboard

A lightweight, zero-build, read-only web dashboard for [Concord](https://github.com/Get-Concord-AI/concord-mcp) multi-agent coordination workspaces. It reads `<repo>/.concord/concord.db` in SQLite read-only mode (`?mode=ro`) and visualizes live agents, collaboration topology, cross-agent messages, tool activity timelines, and task lifecycles.

## Features

- **Zero-Build Native Stack**: Python 3 standard-library HTTP/SSE backend (`server.py`) + vanilla HTML/CSS/ES Modules (`index.html`, `style.css`, `app.js`, `js/*.js`). No `npm` / bundler / runtime dependencies required.
- **Event-Driven Live Updates**: Uses Linux `inotify` (with automatic stat-polling fallback) via `GET /api/stream` (Server-Sent Events) plus 15s fallback polling and keepalive heartbeats.
- **Agents Sidebar & Alerts**:
  - Groups online vs. offline agents with platform brand icons (`antigravity`, `codebuddy`, `codex`, `deepseek`, `qoder`), active branch, working files, and heartbeat liveness.
  - Highlights concurrent file claim overlaps and offline assignees with clickable jump chips.
- **Interactive Views**:
  - **跨端交互图 & 消息线程 (`interactions`)**: Draggable/zoomable ego-centric SVG collaboration topology graph + Linear-style cross-agent chat thread with Markdown rendering, 3-minute time-gap separators, live-only entrance animations, smart scroll stickiness, and unread pill notifications.
  - **实时活动流 (`timeline`)**: Switch between chronological date grouping and collapsible per-task lifecycle grouping (`今天` / `昨天` / date), with an inline Task Context drawer.
  - **任务总览 (`tasks`)**: Filterable task table (`active`, `review_ready`, `completed`, `closed`, etc.) with slide-over Task Context drawer (`#task-drawer`).
- **Themes & Shortcuts**: Light / Dark / System theme switcher (`concord.theme`), `/` to focus search, `Esc` to clear/blur search or close the drawer.

## Quick Start

Requires **Python 3.10+** and an initialized Concord workspace containing `.concord/concord.db`:

```bash
python3 server.py --repo /path/to/your-repo --host 127.0.0.1 --port 8788
```

Then open `http://127.0.0.1:8788` in your browser.

### CLI Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--repo` | `/home/hqj/StockPrediction` | Target repository path containing `.concord/concord.db` |
| `--host` | `127.0.0.1` | Bind host (`0.0.0.0` for LAN access) |
| `--port` | `8788` | Bind port |

### Running with systemd (User Service)

Create `~/.config/systemd/user/concord-dashboard.service`:

```ini
[Unit]
Description=Concord Web Dashboard (port 8788)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/path/to/concord-dashboard
ExecStart=/usr/bin/python3 /path/to/concord-dashboard/server.py --host 0.0.0.0 --port 8788 --repo /path/to/your-repo
Restart=on-failure
RestartSec=3s

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now concord-dashboard.service
```

## Architecture & Directory Structure

```text
concord-dashboard/
├── server.py           # Read-only SQLite state loader, inotify SSE broadcaster & HTTP server
├── index.html          # Shell layout, topbar KPI strip, tabs & task context drawer
├── style.css           # Light/dark theme tokens, layout, timeline, graph & chat thread styles
├── app.js              # Entry coordinator: tab switching, KPI strip, shortcuts & lifecycle init
├── js/
│   ├── actions.js      # Acyclic callback registry decoupling UI modules
│   ├── graph.js        # Ego-centric collaboration SVG graph, pan/zoom/drag & guide card
│   ├── markdown.js     # Zero-dependency XSS-safe Markdown renderer with bounded cache
│   ├── messages.js     # Chat-style cross-agent thread, upward lazy loading & sort controls
│   ├── sidebar.js      # Agent list DOM pooling, group collapse, tooltips & alerts box
│   ├── state.js        # Shared state store, localStorage helpers & cached DOM references
│   ├── stream.js       # SSE /api/stream client, 15s fallback polling & sync feedback
│   ├── tasks.js        # Task status badges, task table & slide-over task context drawer
│   ├── theme.js        # Light / Dark / System theme persistence
│   ├── timeline.js     # Chronological & per-task collapsible activity timeline
│   └── utils.js        # Formatting, escaping, Concord SVG logo & agent icon helpers
└── icons/              # Brand SVG assets served at /icons/*
```

## Backend API Contract

The frontend communicates with `server.py` strictly through three HTTP endpoints:

- `GET /api/health` — Returns `{ "ok": true, "repo": "<path>" }`.
- `GET /api/state` — Returns a full JSON snapshot (`agents`, `tasks`, `messages`, `events`, `alerts`, `repo`, `repo_name`, `generated_at`) loaded read-only from `.concord/concord.db`.
- `GET /api/stream` — Server-Sent Events (`ready`, `state`, `liveness`) pushed when SQLite WAL/DB files change or agent liveness ticks.

Static files under `/`, `/style.css`, `/app.js`, and `/js/*` are served with `Cache-Control: no-store`, while `/icons/*` is served with `Cache-Control: public, max-age=86400` (path-traversal guarded).

## Future Frontend Migration Notes

Because all data access is isolated behind `GET /api/state` and `GET /api/stream`, the frontend can later migrate to **Vue 3** or **React** without rewriting `server.py`:

1. Keep `server.py` as the API/SSE backend (`--port 8788`) and scaffold a Vite app (e.g. `frontend/`) that proxies `/api` and `/icons` to `http://127.0.0.1:8788` during development.
2. Reuse the existing module boundaries (`state.js` / `stream.js` -> store/composables, `markdown.js` & `utils.js` -> pure TypeScript helpers, `style.css` CSS variables -> theme tokens).
3. Point `server.py`'s static handler to the built `frontend/dist/` output for single-port production serving.
