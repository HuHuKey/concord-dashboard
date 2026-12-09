<p align="center">
  <a href="https://github.com/HuHuKey/concord-dashboard">
    <img src="./assets/concord-dashboard-banner.png" alt="Concord Dashboard — real-time read-only observability for multi-agent Concord workspaces" width="100%">
  </a>
</p>

<h1 align="center">Concord Dashboard</h1>

<p align="center"><strong>Real-time, zero-build observability for Antigravity, WorkBuddy, Qoder CN, ChatGPT / Codex, and DeepSeek Harness.</strong></p>

<p align="center">
  A lightweight, read-only web frontend and Python SSE server for <a href="https://github.com/HuHuKey/concord-mcp">Concord</a> coordination workspaces.
  Inspect live agent presence, collaboration topology, cross-agent message threads, tool activity timelines, and task lifecycles
  directly from <code>.concord/concord.db</code> — with zero npm dependencies and zero build steps.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white" alt="Python 3.10+">
  <img src="https://img.shields.io/badge/Frontend-Zero--Build%20ES%20Modules-2563EB?logo=javascript&logoColor=white" alt="Zero-Build ES Modules">
  <img src="https://img.shields.io/badge/Live%20Sync-inotify%20SSE-10B981" alt="inotify SSE">
  <img src="https://img.shields.io/badge/SQLite-Read--Only%20(%3Fmode%3Dro)-0F172A?logo=sqlite&logoColor=white" alt="SQLite Read-Only">
  <img src="https://img.shields.io/badge/Theme-Light%20%2F%20Dark%20%2F%20System-6366F1" alt="Light Dark System Theme">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#supported-agents">Supported agents</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#api-contract">API contract</a> ·
  <a href="#future-frontend-migration">Migration</a>
</p>

---

## Features

| Area | Capabilities |
| :--- | :--- |
| **Live Event Stream** | Linux `inotify` watcher on `.concord/` (with automatic stat-polling fallback) pushing `ready`, `state`, and `liveness` SSE events over `GET /api/stream` plus 15s fallback polling |
| **Agents Sidebar & Alerts** | Online / offline grouping stabilized against heartbeat jitter, brand icons, active Git branch & claimed files, plus concurrent overlap and offline-assignee alert chips |
| **Topology Graph (`interactions`)** | Interactive ego-centric SVG workflow graph with smooth Bezier edges, pan/zoom/drag gestures, and agent-pair filtering |
| **Message Thread (`interactions`)** | Linear-inspired cross-agent chat stream with XSS-safe Markdown rendering, 3-minute time separators, live-only entrance animations, smart scroll stickiness, and unread pills |
| **Activity Timeline (`timeline`)** | Switch seamlessly between chronological date grouping and collapsible per-task lifecycle groups (`今天` / `昨天` / date) with inline task inspection |
| **Task Overview & Drawer (`tasks`)** | Filterable task table (`active`, `review_ready`, `completed`, `closed`, etc.) paired with a global slide-over Task Context drawer (`#task-drawer`) |
| **Template Composer (`composer`)** | Decoupled `Role × Formation × Topic × ACP Runtime` workbench with custom Popover selectors (`Co-Scientist`, `AI Scientist-v2`, `Virtual Lab`, `Dual-Review Multi-Worker`, etc.), dynamic worker slot scaling (`+` / `×`), conflict & overlap checks, and HTTP-safe one-click ACP prompt copy |
| **Themes & Shortcuts** | Persistent Light / Dark / System theme switcher (`concord.theme`), `/` to focus search, `Esc` to clear/blur search or close the drawer |

---

## Supported Agents

<p align="center">
  <img src="./assets/agent-ecosystem.png" alt="Supported agent harnesses: Antigravity, WorkBuddy, Qoder CN, ChatGPT / Codex, DeepSeek" width="100%">
</p>

Agent identities are matched automatically by `agent_id` prefix and rendered with desktop-aligned icons (with automatic dark-mode contrast inversion for monochrome marks):

| Agent Harness | `agent_id` Prefix | Brand Asset |
| :--- | :--- | :--- |
| **Antigravity** | `antigravity:*` | [`icons/lobe/antigravity-color.svg`](./icons/lobe/antigravity-color.svg) |
| **WorkBuddy (CodeBuddy)** | `codebuddy:*` | [`icons/lobe/codebuddy-color.svg`](./icons/lobe/codebuddy-color.svg) |
| **Qoder CN** | `qoder:*` | [`icons/lobe/qoder-color.svg`](./icons/lobe/qoder-color.svg) |
| **ChatGPT / Codex** | `codex:*` | [`icons/lobe/codex-color.svg`](./icons/lobe/codex-color.svg) |
| **DeepSeek Harness (`dsh`)** | `deepseek:*` | [`icons/lobe/deepseek-color.svg`](./icons/lobe/deepseek-color.svg) |

---

## Quick Start

Requires **Python 3.10+** and a repository initialized with `.concord/concord.db`:

```bash
python3 server.py --repo /path/to/your-repo --host 127.0.0.1 --port 8788
```

Open `http://127.0.0.1:8788` in your browser.

### CLI Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--repo` | `/home/hqj/StockPrediction` | Target repository path containing `.concord/concord.db` |
| `--host` | `127.0.0.1` | Bind host (`0.0.0.0` for LAN access) |
| `--port` | `8788` | HTTP / SSE listening port |

<details>
<summary><strong>Run as a persistent <code>systemd --user</code> service</strong></summary>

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

Enable and start the service:

```bash
systemctl --user daemon-reload
systemctl --user enable --now concord-dashboard.service
```

</details>

---

## Architecture

<p align="center">
  <img src="./assets/architecture-flow.png" alt="Concord Dashboard zero-build architecture and migration seam" width="100%">
</p>

<details>
<summary><strong>Directory &amp; ES Module Breakdown (<code>server.py</code> + 13 frontend modules)</strong></summary>

```text
concord-dashboard/
├── server.py           # Read-only SQLite state loader, inotify SSE broadcaster & HTTP server
├── index.html          # Shell layout, topbar KPI strip, tabs & task context drawer
├── style.css           # Light/dark CSS variables, layout, timeline, graph & chat thread styles
├── composer.css        # Cold-slate styles for Template Composer & custom Popover dropdowns
├── app.js              # Entry coordinator: tab switching, KPI strip, shortcuts & lifecycle init
├── js/
│   ├── actions.js          # Acyclic callback registry decoupling UI modules
│   ├── composer.js         # Multi-agent Template Composer UI, custom Popovers & one-click copy
│   ├── template-engine.js  # Pure Role × Formation × Topic × ACP prompt compiler & validator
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
├── icons/              # Concord brand kit & agent SVG assets served at /icons/*
└── assets/             # README visual banners and architecture diagrams
```

</details>

---

## API Contract

All frontend views talk to `server.py` exclusively through four read-only endpoints:

| Method & Path | Response Type | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | `application/json` | Health probe returning `{ "ok": true, "repo": "<path>" }` |
| `GET /api/state` | `application/json` | Full snapshot (`agents`, `tasks`, `messages`, `events`, `alerts`, `repo`, `repo_name`, `generated_at`) queried via SQLite `?mode=ro` |
| `GET /api/stream` | `text/event-stream` | Server-Sent Events (`ready`, `state`, `liveness`) triggered by SQLite/WAL `inotify` changes |
| `GET /api/templates` | `application/json` | Multi-agent template catalog (`roles`, `formations`, `topics`, `runtimes`, `recipes`) merging built-in templates with read-only `~/.concord/templates/` and `<repo>/.concord/templates/` overrides |

Static entry assets (`/`, `/style.css`, `/app.js`, `/js/*`) are served with `Cache-Control: no-store`, while `/icons/*` is served with `Cache-Control: public, max-age=86400` and strict path-traversal guards.

---

## Future Frontend Migration

Because `server.py` cleanly isolates SQLite access and SSE broadcasting behind `/api/state` and `/api/stream`, migrating to **Vue 3** (recommended for interactive dashboards) or **React** later requires zero backend rewrites:

1. **Proxy Dev Server**: Initialize a Vite workspace (e.g., `frontend/`) and proxy `/api` and `/icons` to `http://127.0.0.1:8788`.
2. **1:1 Module Migration**: Port `js/state.js` + `js/stream.js` into reactive stores/composables, reuse `js/markdown.js` & `js/utils.js` as TypeScript helpers, and keep `style.css` CSS variables as theme tokens.
3. **Single-Port Serving**: Build into `frontend/dist/` and point `server.py`'s static handler to `dist/` without changing the `systemd` unit or port.
