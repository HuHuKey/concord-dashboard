(() => {
  const state = {
    data: null,
    selectedAgent: null,
    selectedPair: null,
    selectedTaskId: null,
    activeTab: "interactions",
    activityKind: "all",
    activityView: readText("concord.activityView", "time"),
    timelineTaskOrder: readText("concord.timelineTaskOrder", "desc"),
    filterText: "",
    expandedMsgs: new Set(),
    live: true,
    timer: null,
    eventSource: null,
    streamMode: "connecting",
    hadStreamError: false,
    sidebarCollapsed: false,
    hoveredAgent: null,
    graphWindow: "24h",
    graphHop: 1,
    threadOrder: "asc",
    graphCollapsed: readFlag("concord.graphCollapsed"),
    alertsCollapsed: readFlag("concord.alertsCollapsed"),
    collapsedDays: readJson("concord.collapsedDays", []),
    collapsedTaskDays: readJson("concord.collapsedTaskDays", []),
    collapsedTaskStreams: readJson("concord.collapsedTaskStreams", []),
    graphTransform: { x: 0, y: 0, scale: 1 },
    graphNodeOffsets: {}, // key: agentId, value: { dx, dy }
    graphFitKey: "",
    offlineExpanded: false,
    taskStatusFilter: "all",
    drawerOpen: false,
    expandedOverlaps: new Set(),
  };

  const els = {
    repoName: document.getElementById("repo-name"),
    repoPath: document.getElementById("repo-path"),
    filterInput: document.getElementById("filter-input"),
    clearAgentBtn: document.getElementById("clear-agent-btn"),
    clearPairBtn: document.getElementById("clear-pair-btn"),
    toggleLiveBtn: document.getElementById("toggle-live-btn"),
    liveLabel: document.getElementById("live-label"),
    refreshBtn: document.getElementById("refresh-btn"),
    updatedAt: document.getElementById("updated-at"),
    errorBanner: document.getElementById("error-banner"),
    kpiStrip: document.getElementById("kpi-strip"),
    agentsCount: document.getElementById("agents-count"),
    agentsList: document.getElementById("agents-list"),
    alertsCount: document.getElementById("alerts-count"),
    alertsList: document.getElementById("alerts-list"),
    tabTasksCount: document.getElementById("tab-tasks-count"),
    tabMessagesCount: document.getElementById("tab-messages-count"),
    tabEventsCount: document.getElementById("tab-events-count"),
    interactionGraph: document.getElementById("interaction-graph"),
    threadSubtitle: document.getElementById("thread-subtitle"),
    messagesList: document.getElementById("messages-list"),
    timelineList: document.getElementById("timeline-list"),
    tasksTableWrap: document.getElementById("tasks-table-wrap"),
    detailTitle: document.getElementById("detail-title"),
    detailSubtitle: document.getElementById("detail-subtitle"),
    taskDetail: document.getElementById("task-detail"),
  };

  // ---- Concord 品牌动态 Logo（唯一 mask ID，避免多实例冲突） ----
  function concordLogoSvg(prefix, extraClass = "") {
    const cls = `concord-logo${extraClass ? ` ${extraClass}` : ""}`;
    return (
      `<svg class="${cls}" viewBox="0 0 256 256" aria-hidden="true">` +
      "<defs>" +
      `<mask id="${prefix}-m0"><rect width="256" height="256" fill="#ffffff"/>` +
      '<path d="M 202.68 93.50 C 226.54 105.56 223.00 142.93 195.02 174.32 C 167.05 205.71 126.66 217.62 107.68 200.09 C 97.01 190.24 112.30 174.41 122.96 184.26 C 132.66 192.83 158.07 181.83 177.92 160.47 C 197.78 139.12 203.53 116.58 190.38 111.74 C 177.42 105.18 189.72 86.95 202.68 93.50 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="126.50" cy="76.50" r="23.00" fill="#000000"/></mask>' +
      `<mask id="${prefix}-m1"><rect width="256" height="256" fill="#ffffff"/>` +
      '<path d="M 111.54 215.12 C 89.17 229.75 58.57 208.00 45.37 168.08 C 32.18 128.16 42.05 87.22 66.73 79.55 C 80.59 75.24 86.66 96.39 72.79 100.70 C 60.52 104.81 57.34 132.33 65.91 160.20 C 74.48 188.07 91.12 204.32 101.90 195.35 C 114.05 187.40 123.69 207.18 111.54 215.12 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="164.35" cy="157.65" r="23.00" fill="#000000"/></mask>' +
      `<mask id="${prefix}-m2"><rect width="256" height="256" fill="#ffffff"/>` +
      '<path d="M 51.78 75.38 C 51.13 63.73 57.41 53.56 69.32 46.98 C 81.24 40.40 97.87 37.90 115.80 40.01 C 130.22 41.70 129.84 63.70 115.42 62.01 C 103.12 60.00 91.95 60.43 84.19 63.20 C 76.43 65.97 72.69 70.88 73.73 76.92 C 74.53 91.41 52.59 89.88 51.78 75.38 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="75.15" cy="149.85" r="23.00" fill="#000000"/></mask>' +
      "</defs>" +
      '<g class="concord-ring">' +
      `<g class="c-arm c-arm-0"><path d="M 51.78 75.38 C 50.30 48.69 84.43 33.07 125.60 41.60 C 166.77 50.13 197.29 79.15 191.59 104.36 C 188.39 118.52 167.05 113.20 170.25 99.04 C 172.82 86.35 150.58 69.84 122.16 63.33 C 93.74 56.82 71.34 63.10 73.73 76.92 C 74.53 91.41 52.59 89.88 51.78 75.38 Z" class="concord-fill" mask="url(#${prefix}-m0)"/></g>` +
      '<circle class="c-dot c-dot-0 concord-fill" cx="126.50" cy="76.50" r="17.5"/>' +
      `<g class="c-arm c-arm-1"><path d="M 202.68 93.50 C 226.54 105.56 223.00 142.93 195.02 174.32 C 167.05 205.71 126.66 217.62 107.68 200.09 C 97.01 190.24 112.30 174.41 122.96 184.26 C 132.66 192.83 158.07 181.83 177.92 160.47 C 197.78 139.12 203.53 116.58 190.38 111.74 C 177.42 105.18 189.72 86.95 202.68 93.50 Z" class="concord-fill" mask="url(#${prefix}-m1)"/></g>` +
      '<circle class="c-dot c-dot-1 concord-fill" cx="164.35" cy="157.65" r="17.5"/>' +
      `<g class="c-arm c-arm-2"><path d="M 111.54 215.12 C 89.17 229.75 58.57 208.00 45.37 168.08 C 32.18 128.16 42.05 87.22 66.73 79.55 C 80.59 75.24 86.66 96.39 72.79 100.70 C 60.52 104.81 57.34 132.33 65.91 160.20 C 74.48 188.07 91.12 204.32 101.90 195.35 C 114.05 187.40 123.69 207.18 111.54 215.12 Z" class="concord-fill" mask="url(#${prefix}-m2)"/></g>` +
      '<circle class="c-dot c-dot-2 concord-fill" cx="75.15" cy="149.85" r="17.5"/>' +
      "</g></svg>"
    );
  }

  // ---- 日/夜/自动 主题管理 ----
  const THEME_STORAGE_KEY = "concord.theme";
  const themeMediaQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function normalizeThemePref(pref) {
    return pref === "light" || pref === "dark" ? pref : "system";
  }

  function resolveTheme(pref) {
    if (pref === "dark") return "dark";
    if (pref === "light") return "light";
    return themeMediaQuery && themeMediaQuery.matches ? "dark" : "light";
  }

  function applyTheme(pref) {
    const clean = normalizeThemePref(pref);
    const resolved = resolveTheme(clean);
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themePref = clean;
    document.documentElement.style.colorScheme = resolved;

    const seg = document.getElementById("theme-seg");
    if (seg) {
      seg.querySelectorAll("[data-theme-pref]").forEach((btn) => {
        const active = btn.getAttribute("data-theme-pref") === clean;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
      });
    }
  }

  function initTheme() {
    const initial = normalizeThemePref(readText(THEME_STORAGE_KEY, "system"));
    applyTheme(initial);

    const seg = document.getElementById("theme-seg");
    if (seg) {
      seg.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-theme-pref]");
        if (!btn) return;
        const next = normalizeThemePref(btn.getAttribute("data-theme-pref"));
        writeText(THEME_STORAGE_KEY, next);
        applyTheme(next);
      });
    }

    if (themeMediaQuery) {
      const onSystemChange = () => {
        const pref = normalizeThemePref(readText(THEME_STORAGE_KEY, "system"));
        if (pref === "system") applyTheme("system");
      };
      if (typeof themeMediaQuery.addEventListener === "function") {
        themeMediaQuery.addEventListener("change", onSystemChange);
      } else if (typeof themeMediaQuery.addListener === "function") {
        themeMediaQuery.addListener(onSystemChange);
      }
    }
  }

  // localStorage 可能不可用（隐私模式等），统一静默降级
  function readFlag(key) {
    try {
      return localStorage.getItem(key) === "1";
    } catch (_) {
      return false;
    }
  }

  function writeFlag(key, on) {
    try {
      localStorage.setItem(key, on ? "1" : "0");
    } catch (_) {
      /* 忽略 */
    }
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const v = JSON.parse(raw);
      return Array.isArray(v) ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {
      /* 忽略 */
    }
  }

  function readText(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      return val || fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeText(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch (_) {
      /* 忽略 */
    }
  }

  function esc(val) {
    return String(val ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString("zh-CN", { hour12: false });
  }

  function fmtDateTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", { hour12: false });
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  // YYYY-MM-DD HH:mm:ss（用于 title 提示）
  function fmtFull(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const date = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    const time = pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
    return date + " " + time;
  }

  // MM-DD HH:mm（任务表更新时间）
  function fmtShort(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }

  // 本地日期键，避免 toISOString 的 UTC 偏移导致跨天错位
  function localDayKey(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function fmtDayLabel(iso) {
    const key = localDayKey(iso);
    if (!key) return "";
    const now = new Date();
    const today = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterday = y.getFullYear() + "-" + pad2(y.getMonth() + 1) + "-" + pad2(y.getDate());
    if (key === today) return "今天";
    if (key === yesterday) return "昨天";
    return key.replace(/-/g, "/");
  }

  // 现代化相对时间；完整精确时间始终保留在 title 里
  function fmtRelativeTime(isoOrMs) {
    if (!isoOrMs) return "—";
    const d = new Date(isoOrMs);
    if (Number.isNaN(d.getTime())) return String(isoOrMs);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const sec = Math.floor(diffMs / 1000);
    if (sec < 60) return "刚刚";
    const min = Math.floor(sec / 60);
    if (min < 60) return min + " 分钟前";

    const hh = pad2(d.getHours());
    const mm = pad2(d.getMinutes());
    const key = localDayKey(d);
    const today = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterday = y.getFullYear() + "-" + pad2(y.getMonth() + 1) + "-" + pad2(y.getDate());

    if (diffMs < 86400000 && key === today) return Math.floor(min / 60) + " 小时前";
    if (key === yesterday) return "昨天 " + hh + ":" + mm;
    if (d.getFullYear() === now.getFullYear()) {
      return d.getMonth() + 1 + "月" + d.getDate() + "日 " + hh + ":" + mm;
    }
    return d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate();
  }

  function fmtAge(sec) {
    if (sec == null) return "—";
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h${m % 60}m`;
  }

  function agentClass(agentId) {
    if (!agentId) return "pill-other";
    if (agentId.startsWith("codex:")) return "pill-codex";
    if (agentId.startsWith("antigravity:")) return "pill-antigravity";
    if (agentId.startsWith("deepseek:")) return "pill-deepseek";
    if (agentId.startsWith("codebuddy:")) return "pill-codebuddy";
    if (agentId.startsWith("qoder:")) return "pill-qoder";
    return "pill-other";
  }

  function agentColor(agentId) {
    if (!agentId) return "#6b7280";
    if (agentId.startsWith("codex:")) return "#0f766e";
    if (agentId.startsWith("antigravity:")) return "#4338ca";
    if (agentId.startsWith("deepseek:")) return "#9333ea";
    if (agentId.startsWith("codebuddy:")) return "#0284c7";
    if (agentId.startsWith("qoder:")) return "#c2410c";
    return "#374151";
  }

  function shortAgent(agentId) {
    if (!agentId) return "—";
    return agentId.length > 26 ? `${agentId.slice(0, 24)}…` : agentId;
  }

  // 品牌图标（lobe-icons，MIT）。用官方 -color 变体保留品牌配色；
  // 一律通过 <img> 引外部 SVG 文件，每个文件是独立文档，渐变 id 天然隔离，
  // 不会像内联 SVG 那样在同页面出现多次时互相覆盖。
  const ICON_BY_PREFIX = {
    "codex:": "codex",
    "antigravity:": "antigravity",
    "deepseek:": "deepseek",
    "codebuddy:": "codebuddy",
    "qoder:": "qoder",
  };

  function agentIconSlug(agentId) {
    if (!agentId) return "";
    for (const [prefix, slug] of Object.entries(ICON_BY_PREFIX)) {
      if (agentId.startsWith(prefix)) return slug;
    }
    return "";
  }

  function agentIconClass(agentId) {
    const slug = agentIconSlug(agentId);
    return slug ? `icon-${slug}` : "";
  }

  // 彩色图标：<img src="/icons/lobe/{slug}-color.svg">
  function agentIconHtml(agentId, extraClass = "") {
    const slug = agentIconSlug(agentId);
    if (!slug) return "";
    const cls = `agent-icon${extraClass ? ` ${extraClass}` : ""}`;
    return `<img class="${cls}" src="/icons/lobe/${slug}-color.svg" alt="" aria-hidden="true" draggable="false" />`;
  }

  function badgeClass(status) {
    const known = new Set([
      "active", "in_progress", "complete", "completed", "handoff",
      "review_ready", "sent", "delivered", "read", "replied",
      "failed", "declined", "error",
    ]);
    return known.has(status) ? `badge-${status}` : "badge-default";
  }

  function matchesFilter(obj) {
    const q = state.filterText.trim().toLowerCase();
    if (!q) return true;
    return JSON.stringify(obj).toLowerCase().includes(q);
  }

  function switchTab(name) {
    state.activeTab = name;
    if (name !== "tasks" && state.drawerOpen) closeDrawer();
    document.querySelectorAll(".tab").forEach((t) => {
      const active = t.getAttribute("data-tab") === name;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `view-${name}`);
    });
  }

  // 任务是否在当前 Agent / 关键词筛选下可见
  function taskVisibleUnderFilters(task) {
    if (!task) return false;
    if (state.selectedAgent) {
      const owners = [task.agent_id, task.assigned_agent_id, task.owner].filter(Boolean);
      if (!owners.includes(state.selectedAgent)) return false;
    }
    return matchesFilter(task);
  }

  // 原地复用右侧 Task Context 抽屉展示任务详情，不切换当前页签或清空筛选
  function jumpToTask(taskId) {
    if (!taskId) return;
    const tasks = state.data?.tasks || [];
    const target = tasks.find((t) => t.task_id === taskId) || null;
    state.selectedTaskId = taskId;
    renderTaskDetail(target);
    openDrawer();
    if (state.activeTab === "tasks" && state.data) {
      renderTasks(tasks);
    }
  }

  function renderKpis(d) {
    const agents = d.agents || [];
    const liveAgents = agents.filter((a) => a.reachable || a.liveness === "live").length;
    const tasks = d.tasks || [];
    const reviewReady = tasks.filter((t) => t.status === "review_ready" || t.status === "handoff").length;
    const activeTasks = tasks.filter((t) => t.status === "active" || t.status === "in_progress").length;
    const messages = d.messages || [];
    const events = d.events || [];
    const overlaps = (d.alerts?.overlaps || []).length;

    const html = `
      <button type="button" class="kpi-card" data-jump="interactions">
        <span class="kpi-label">跨端消息交互</span>
        <span class="kpi-value">${messages.length}</span>
        <span class="kpi-sub">${liveAgents} / ${agents.length} 个 Agent 在线</span>
      </button>
      <button type="button" class="kpi-card" data-jump="timeline">
        <span class="kpi-label">工具活动事件</span>
        <span class="kpi-value">${events.length}</span>
        <span class="kpi-sub">最近一次：${esc(fmtTime(events[0]?.created_at))}</span>
      </button>
      <button type="button" class="kpi-card" data-jump="tasks">
        <span class="kpi-label">任务总览</span>
        <span class="kpi-value">${tasks.length}</span>
        <span class="kpi-sub">${activeTasks} 进行中 · ${reviewReady} 待审查/交接</span>
      </button>
      <button type="button" class="kpi-card ${overlaps ? "is-alerting" : ""}" data-jump="tasks">
        <span class="kpi-label">范围重叠告警</span>
        <span class="kpi-value"${overlaps ? "" : ' style="color:var(--ok)"'}>${overlaps}</span>
        <span class="kpi-sub">${overlaps ? "存在同文件并发认领" : "当前无文件冲突"}</span>
      </button>
    `;

    if (els.kpiStrip.dataset.lastHtml !== html) {
      els.kpiStrip.dataset.lastHtml = html;
      els.kpiStrip.innerHTML = html;
      els.kpiStrip.querySelectorAll(".kpi-card").forEach((btn) => {
        btn.addEventListener("click", () => switchTab(btn.getAttribute("data-jump")));
      });
    }
  }

  // ---- Agents 侧边栏：折叠态 / 分组 / 聊天式卡片 ----

  const SIDEBAR_STORAGE_KEY = "concord.sidebar.collapsed";

  function isOnline(agent) {
    return Boolean(agent.reachable || agent.liveness === "live");
  }

  // 头像平台底色 class
  function agentAvatarClass(agentId) {
    if (!agentId) return "avatar-other";
    if (agentId.startsWith("codex:")) return "avatar-codex";
    if (agentId.startsWith("antigravity:")) return "avatar-antigravity";
    if (agentId.startsWith("deepseek:")) return "avatar-deepseek";
    if (agentId.startsWith("codebuddy:")) return "avatar-codebuddy";
    if (agentId.startsWith("qoder:")) return "avatar-qoder";
    return "avatar-other";
  }

  // 去掉平台前缀（头像已经表达平台），保留唯一短 ID
  function agentShortId(agentId) {
    if (!agentId) return "—";
    const idx = agentId.indexOf(":");
    return idx >= 0 ? agentId.slice(idx + 1) : agentId;
  }

  function agentAliasOf(agentId) {
    if (!agentId) return "";
    const agent = (state.data?.agents || []).find((a) => a.agent_id === agentId);
    return (agent?.alias || "").trim();
  }

  // 优先展示职责别名，无别名时展示短 ID
  function agentShortName(agentId) {
    if (!agentId) return "—";
    return agentAliasOf(agentId) || agentShortId(agentId);
  }

  // /home/hqj/... → ~/...
  function tildify(path) {
    if (!path) return "";
    return String(path).replace(/^\/home\/[^/]+\//, "~/");
  }

  function agentTaskLine(agent) {
    const summary = (agent.summary || "").trim();
    if (summary) return { text: summary, idle: false };
    const dir = tildify(agent.cwd || "");
    return { text: dir ? `空闲中 · ${dir}` : "空闲中", idle: true };
  }

  function agentBranch(agent) {
    return agent.branch || agent.worktree || "";
  }

  function renderAgentCard(agent) {
    const online = isOnline(agent);
    const selected = state.selectedAgent === agent.agent_id;
    const cls = [
      "agent-card",
      online ? "is-online" : "is-offline",
      selected ? "is-selected" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const task = agentTaskLine(agent);
    const branch = agentBranch(agent);
    const age = fmtAge(agent.heartbeat_age_seconds);
    const alias = (agent.alias || "").trim();
    const shortId = agentShortId(agent.agent_id);
    const fullTitle = alias ? `${alias} (${agent.agent_id})` : agent.agent_id;
    const nameKey = JSON.stringify([alias, shortId]);

    return `
      <button type="button" class="${cls}" data-agent="${esc(agent.agent_id)}"
        aria-pressed="${selected ? "true" : "false"}"
        aria-label="${esc(fullTitle)}${online ? " · 在线" : " · 离线"}">
        <span class="agent-avatar ${agentAvatarClass(agent.agent_id)}">
          ${agentIconHtml(agent.agent_id)}
          <span class="agent-status ${online ? "is-online" : ""}"></span>
        </span>
        <span class="agent-body">
          <span class="agent-row1">
            <span class="agent-name" data-name-key="${esc(nameKey)}" title="${esc(fullTitle)}">${esc(alias || shortId)}${
              alias ? ` <span class="agent-id-tag">${esc(shortId)}</span>` : ""
            }</span>
            <span class="agent-time">${esc(age)}</span>
          </span>
          <span class="agent-row2 ${task.idle ? "is-idle" : ""}" title="${esc(task.text)}">${esc(task.text)}</span>
          ${
            branch
              ? `<span class="agent-row3"><span class="agent-branch" title="${esc(branch)}">⎇ ${esc(branch)}</span></span>`
              : ""
          }
        </span>
      </button>
    `;
  }

  const GROUP_CHEVRON_SVG =
    '<svg class="group-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"' +
    ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>';

  // 在线组排序不依赖 last_seen / heartbeat_at，避免异步 watch 心跳刷新导致顺序来回跳动
  function compareOnlineAgents(a, b) {
    const aAlias = (a.alias || "").trim() ? 0 : 1;
    const bAlias = (b.alias || "").trim() ? 0 : 1;
    if (aAlias !== bAlias) return aAlias - bAlias;
    const aFirst = a.first_seen || "";
    const bFirst = b.first_seen || "";
    if (aFirst !== bFirst) return aFirst.localeCompare(bFirst);
    return (a.agent_id || "").localeCompare(b.agent_id || "");
  }

  function compareOfflineAgents(a, b) {
    const aLast = a.last_seen || "";
    const bLast = b.last_seen || "";
    if (aLast !== bLast) return bLast.localeCompare(aLast);
    return (a.agent_id || "").localeCompare(b.agent_id || "");
  }

  function createElementFromHtml(html) {
    const tpl = document.createElement("template");
    tpl.innerHTML = html.trim();
    return tpl.content.firstElementChild;
  }

  function syncAgentCard(card, agent) {
    const online = isOnline(agent);
    const selected = state.selectedAgent === agent.agent_id;
    const task = agentTaskLine(agent);
    const branch = agentBranch(agent);
    const age = fmtAge(agent.heartbeat_age_seconds);
    const alias = (agent.alias || "").trim();
    const shortId = agentShortId(agent.agent_id);
    const fullTitle = alias ? `${alias} (${agent.agent_id})` : agent.agent_id;
    const label = `${fullTitle}${online ? " · 在线" : " · 离线"}`;

    card.classList.toggle("is-online", online);
    card.classList.toggle("is-offline", !online);
    card.classList.toggle("is-selected", selected);
    const pressed = selected ? "true" : "false";
    if (card.getAttribute("aria-pressed") !== pressed) {
      card.setAttribute("aria-pressed", pressed);
    }
    if (card.getAttribute("aria-label") !== label) {
      card.setAttribute("aria-label", label);
    }

    const statusEl = card.querySelector(".agent-status");
    if (statusEl) statusEl.classList.toggle("is-online", online);

    const nameEl = card.querySelector(".agent-name");
    if (nameEl) {
      const nameKey = JSON.stringify([alias, shortId]);
      if (nameEl.dataset.nameKey !== nameKey) {
        nameEl.dataset.nameKey = nameKey;
        nameEl.innerHTML = `${esc(alias || shortId)}${
          alias ? ` <span class="agent-id-tag">${esc(shortId)}</span>` : ""
        }`;
      }
      if (nameEl.title !== fullTitle) nameEl.title = fullTitle;
    }

    const timeEl = card.querySelector(".agent-time");
    if (timeEl && timeEl.textContent !== age) {
      timeEl.textContent = age;
    }

    const row2 = card.querySelector(".agent-row2");
    if (row2) {
      row2.classList.toggle("is-idle", task.idle);
      if (row2.textContent !== task.text) row2.textContent = task.text;
      if (row2.title !== task.text) row2.title = task.text;
    }

    const bodyEl = card.querySelector(".agent-body");
    if (bodyEl) {
      let row3 = bodyEl.querySelector(".agent-row3");
      if (branch) {
        const branchText = `⎇ ${branch}`;
        if (!row3) {
          row3 = document.createElement("span");
          row3.className = "agent-row3";
          const chip = document.createElement("span");
          chip.className = "agent-branch";
          row3.appendChild(chip);
          bodyEl.appendChild(row3);
        }
        const chip = row3.querySelector(".agent-branch");
        if (chip) {
          if (chip.textContent !== branchText) chip.textContent = branchText;
          if (chip.title !== branch) chip.title = branch;
        }
      } else if (row3) {
        row3.remove();
      }
    }
  }

  function syncAgentGroup(key, label, agents, cardPool, opts = {}) {
    let groupEl = els.agentsList.querySelector(`.agent-group[data-group="${key}"]`);
    if (!agents.length) {
      if (groupEl) groupEl.remove();
      return null;
    }

    const { collapsible = false, expanded = true } = opts;
    if (!groupEl) {
      groupEl = document.createElement("div");
      groupEl.className = `agent-group${collapsible ? " is-collapsible" : ""}`;
      groupEl.dataset.group = key;
      groupEl.innerHTML = collapsible
        ? `<button type="button" class="agent-group-head is-toggle" data-offline-toggle="1" aria-expanded="${expanded ? "true" : "false"}">
            <span class="group-toggle-left">${GROUP_CHEVRON_SVG}<span>${esc(label)}</span></span>
            <span class="group-num">${agents.length}</span>
          </button>`
        : `<div class="agent-group-head">
            <span>${esc(label)}</span>
            <span class="group-num">${agents.length}</span>
          </div>`;
    } else {
      const numEl = groupEl.querySelector(".group-num");
      const countText = String(agents.length);
      if (numEl && numEl.textContent !== countText) numEl.textContent = countText;
      if (collapsible) {
        const toggleEl = groupEl.querySelector("[data-offline-toggle]");
        const expStr = expanded ? "true" : "false";
        if (toggleEl && toggleEl.getAttribute("aria-expanded") !== expStr) {
          toggleEl.setAttribute("aria-expanded", expStr);
        }
      }
    }

    const headEl = groupEl.firstElementChild;
    if (collapsible && !expanded) {
      while (headEl && headEl.nextElementSibling) {
        headEl.nextElementSibling.remove();
      }
      return groupEl;
    }

    const desiredCards = agents.map((agent) => {
      let card = cardPool.get(agent.agent_id);
      if (card) {
        cardPool.delete(agent.agent_id);
        syncAgentCard(card, agent);
      } else {
        card = createElementFromHtml(renderAgentCard(agent));
      }
      return card;
    });

    let cursor = headEl ? headEl.nextElementSibling : null;
    for (const card of desiredCards) {
      if (cursor === card) {
        cursor = cursor.nextElementSibling;
      } else {
        groupEl.insertBefore(card, cursor);
      }
    }
    while (cursor) {
      const next = cursor.nextElementSibling;
      cursor.remove();
      cursor = next;
    }

    return groupEl;
  }

  function bindAgentListEvents() {
    if (els.agentsList.dataset.agentsBound === "1") return;
    els.agentsList.dataset.agentsBound = "1";

    els.agentsList.addEventListener("click", (e) => {
      const offlineToggle = e.target.closest("[data-offline-toggle]");
      if (offlineToggle) {
        state.offlineExpanded = !state.offlineExpanded;
        if (state.data) renderAgents(state.data.agents || []);
        return;
      }
      const card = e.target.closest(".agent-card");
      if (!card) return;
      const id = card.getAttribute("data-agent");
      state.selectedAgent = state.selectedAgent === id ? null : id;
      state.selectedPair = null;
      render();
    });
  }

  // 只有内容真的溢出时才显示底部渐隐，避免遮住「离线」折叠按钮
  function syncAgentsScrollHint() {
    const el = document.getElementById("agents-scroll");
    if (!el) return;
    el.classList.toggle("has-overflow", el.scrollHeight > el.clientHeight + 1);
  }

  function renderAgents(agents) {
    bindAgentListEvents();
    const filtered = agents.filter(matchesFilter);
    els.agentsCount.textContent = String(filtered.length);
    if (!filtered.length) {
      if (!els.agentsList.querySelector(":scope > .empty")) {
        els.agentsList.innerHTML = '<div class="empty">暂无匹配的 Agent</div>';
      }
      syncAgentsScrollHint();
      return;
    }

    const emptyEl = els.agentsList.querySelector(":scope > .empty");
    if (emptyEl) emptyEl.remove();

    const online = filtered.filter(isOnline).sort(compareOnlineAgents);
    const offline = filtered.filter((a) => !isOnline(a)).sort(compareOfflineAgents);

    // 原地复用已有 .agent-card DOM 节点，避免 3s 轮询重建引发图标重绘、动画复位与闪动
    const cardPool = new Map();
    els.agentsList.querySelectorAll(".agent-card[data-agent]").forEach((card) => {
      cardPool.set(card.getAttribute("data-agent"), card);
    });

    const onlineGroup = syncAgentGroup("online", "在线", online, cardPool);
    const offlineGroup = syncAgentGroup("offline", "离线", offline, cardPool, {
      collapsible: true,
      expanded: state.offlineExpanded,
    });

    const desiredGroups = [onlineGroup, offlineGroup].filter(Boolean);
    let cursor = els.agentsList.firstElementChild;
    for (const grp of desiredGroups) {
      if (cursor === grp) {
        cursor = cursor.nextElementSibling;
      } else {
        els.agentsList.insertBefore(grp, cursor);
      }
    }
    while (cursor) {
      const next = cursor.nextElementSibling;
      cursor.remove();
      cursor = next;
    }

    attachAgentTooltips();
    syncAgentsScrollHint();
  }

  // ---- 折叠态 Tooltip ----
  // 注意：列表每 3s 轮询重绘一次，innerHTML 被整体替换，所以事件必须委托在
  // 不会被替换的 #agents-list 容器上，并用 state.hoveredAgent 记住当前悬停对象，
  // 重绘后据此恢复，否则 Tooltip 会残留在屏幕上。
  let tooltipEl = null;
  let tooltipTimer = null;

  function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement("div");
    tooltipEl.className = "agent-tooltip";
    tooltipEl.setAttribute("role", "tooltip");
    document.body.appendChild(tooltipEl);
    return tooltipEl;
  }

  function hideTooltip() {
    if (tooltipTimer) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    state.hoveredAgent = null;
    if (tooltipEl) tooltipEl.classList.remove("is-visible");
  }

  function findAgentCard(agentId) {
    return els.agentsList.querySelector(
      `.agent-card[data-agent="${CSS.escape(agentId)}"]`
    );
  }

  function showTooltip(agentId) {
    if (!state.sidebarCollapsed) return;
    const card = findAgentCard(agentId);
    const agent = (state.data?.agents || []).find((a) => a.agent_id === agentId);
    if (!card || !agent) return;

    const online = isOnline(agent);
    const task = agentTaskLine(agent);
    const branch = agentBranch(agent);

    const el = ensureTooltip();
    const ttTitle = (agent.alias || "").trim()
      ? `${agent.alias.trim()} (${agent.agent_id})`
      : agent.agent_id;
    el.innerHTML = `
      <div class="tt-name">${esc(ttTitle)}</div>
      <div class="tt-line tt-state">
        <span class="tt-dot ${online ? "is-online" : ""}"></span>
        ${online ? "在线 · 可实时唤醒" : "离线 / 待机"}
      </div>
      ${branch ? `<div class="tt-line">⎇ ${esc(branch)}</div>` : ""}
      <div class="tt-line">${esc(task.text)}</div>
    `;
    el.classList.add("is-visible");

    const rect = card.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const gap = 10;
    let left = rect.right + gap;
    // 右侧空间不足时翻到左边
    if (left + elRect.width > window.innerWidth - 8) {
      left = Math.max(8, rect.left - elRect.width - gap);
    }
    let top = rect.top + rect.height / 2 - elRect.height / 2;
    top = Math.max(8, Math.min(top, window.innerHeight - elRect.height - 8));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function attachAgentTooltips() {
    if (els.agentsList.dataset.tooltipBound === "1") return;
    els.agentsList.dataset.tooltipBound = "1";

    els.agentsList.addEventListener("mouseover", (e) => {
      const card = e.target.closest(".agent-card");
      if (!card) return;
      const id = card.getAttribute("data-agent");
      if (state.hoveredAgent === id) return;
      state.hoveredAgent = id;
      if (tooltipTimer) clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(() => {
        if (state.hoveredAgent === id) showTooltip(id);
      }, 220);
    });

    els.agentsList.addEventListener("mouseout", (e) => {
      const card = e.target.closest(".agent-card");
      if (!card) return;
      // 移到同一卡片的子元素不算离开
      if (card.contains(e.relatedTarget)) return;
      hideTooltip();
    });

    els.agentsList.addEventListener("focusin", (e) => {
      const card = e.target.closest(".agent-card");
      if (!card) return;
      state.hoveredAgent = card.getAttribute("data-agent");
      showTooltip(state.hoveredAgent);
    });

    els.agentsList.addEventListener("focusout", (e) => {
      if (!e.target.closest(".agent-card")) return;
      hideTooltip();
    });
  }

  // 轮询重绘后，若鼠标仍停在同一张卡片上则恢复 Tooltip
  function refreshTooltipAfterRender() {
    const id = state.hoveredAgent;
    if (!id || !state.sidebarCollapsed) return;
    if (!findAgentCard(id)) {
      hideTooltip();
      return;
    }
    showTooltip(id);
  }

  // ---- 折叠 / 展开 ----
  function applySidebarState(collapsed) {
    state.sidebarCollapsed = collapsed;
    const sidebar = document.getElementById("sidebar");
    const toggle = document.getElementById("sidebar-toggle");
    sidebar.classList.toggle("is-collapsed", collapsed);
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", collapsed ? "展开 Agents 侧边栏" : "折叠 Agents 侧边栏");
    toggle.setAttribute("title", collapsed ? "展开侧边栏" : "折叠侧边栏");
    if (collapsed) {
      hideTooltip();
    }
  }

  function initSidebar() {
    let collapsed = false;
    try {
      collapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
    } catch (_) {
      collapsed = false;
    }
    state.sidebarCollapsed = collapsed;
    applySidebarState(collapsed);

    document.getElementById("sidebar-toggle").addEventListener("click", () => {
      const next = !state.sidebarCollapsed;
      applySidebarState(next);
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch (_) {
        /* localStorage 不可用时静默降级 */
      }
    });

    // 折叠态下的告警图标：点一下展开侧边栏
    document.getElementById("alerts-rail").addEventListener("click", () => {
      applySidebarState(false);
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, "0");
      } catch (_) {
        /* ignore */
      }
    });

    window.addEventListener("scroll", hideTooltip, { passive: true });
    window.addEventListener("resize", hideTooltip);
    window.addEventListener("resize", syncAgentsScrollHint);
  }

  function bindAlertListEvents() {
    if (els.alertsList.dataset.alertsBound === "1") return;
    els.alertsList.dataset.alertsBound = "1";
    els.alertsList.addEventListener("click", (e) => {
      const chip = e.target.closest(".alert-chip[data-jump-task]");
      if (!chip) return;
      const taskId = chip.getAttribute("data-jump-task");
      if (taskId) jumpToTask(taskId);
    });
  }

  function renderAlerts(alerts) {
    bindAlertListEvents();
    const overlaps = alerts?.overlaps || [];
    const failed = alerts?.failed_messages || [];
    const total = overlaps.length + failed.length;
    els.alertsCount.textContent = String(total);
    const railBadge = document.getElementById("alerts-rail-badge");
    if (railBadge) {
      railBadge.textContent = String(total);
      railBadge.classList.toggle("is-zero", total === 0);
    }
    let nextHtml;
    if (!total) {
      nextHtml = '<div class="empty">无文件冲突或投递失败告警</div>';
    } else {
      const items = [];
      for (const o of overlaps) {
        const seenTasks = new Set();
        const uniqueTasks = [];
        for (const t of o.tasks || []) {
          if (!t.task_id || seenTasks.has(t.task_id)) continue;
          seenTasks.add(t.task_id);
          uniqueTasks.push(t);
        }
        const chipsHtml = uniqueTasks
          .map((t) => {
            const ownerName = agentShortName(t.agent_id);
            const tip = ownerName && ownerName !== t.task_id
              ? `${t.task_id} (${ownerName} · ${t.agent_id})`
              : `${t.task_id} (${t.agent_id})`;
            return `<button type="button" class="alert-chip mono" data-jump-task="${esc(t.task_id)}" title="${esc(tip)}">${esc(t.task_id)}</button>`;
          })
          .join("");
        items.push(`
          <div class="alert-item alert-warn">
            <div class="alert-top">
              <span class="alert-badge">文件重叠</span>
              <span class="alert-meta">${uniqueTasks.length} 任务</span>
            </div>
            <div class="alert-subject mono" title="${esc(o.path)}">${esc(o.path)}</div>
            ${chipsHtml ? `<div class="alert-chips">${chipsHtml}</div>` : ""}
          </div>
        `);
      }
      for (const m of failed) {
        const fromName = agentShortName(m.sender_agent_id);
        const toName = agentShortName(m.recipient_agent_id);
        const pairText = `${fromName} → ${toName}`;
        const fullPair = `${m.sender_agent_id || "?"} → ${m.recipient_agent_id || "?"}`;
        const reason = m.error_detail || m.error_code || "unknown error";
        const metaParts = [m.error_code, fmtRelativeTime(m.failed_at || m.created_at)].filter(Boolean);
        items.push(`
          <div class="alert-item alert-danger">
            <div class="alert-top">
              <span class="alert-badge">消息失败</span>
              <span class="alert-meta" title="${esc(fmtFull(m.failed_at || m.created_at))}">${esc(metaParts.join(" · "))}</span>
            </div>
            <div class="alert-subject" title="${esc(fullPair)}">${esc(pairText)}</div>
            <div class="alert-reason" title="${esc(reason)}">${esc(reason)}</div>
          </div>
        `);
      }
      nextHtml = items.join("");
    }
    if (els.alertsList.dataset.lastHtml !== nextHtml) {
      els.alertsList.dataset.lastHtml = nextHtml;
      els.alertsList.innerHTML = nextHtml;
    }
  }

  // ===== 协作交互拓扑：以选中 Agent 为中心的局部子图（Ego Graph）=====

  const GRAPH_WINDOW_MS = { "1h": 3.6e6, "24h": 8.64e7, "7d": 6.048e8, all: null };
  const GRAPH_MAX_PER_LAYER = 8;
  const GRAPH_MIN_SCALE = 0.5;
  const GRAPH_MAX_SCALE = 2.0;
  const GRAPH_DRAG_THRESHOLD = 4;

  // 节点卡片统一固定尺寸，避免长名称把卡片撑宽后互相撞车
  const NODE_W = 216;
  const NODE_H = 64;
  // 防碰撞最小间距：水平 NODE_W+36 或纵向 NODE_H+28，二者满足其一即可
  const NODE_GAP_X = NODE_W + 36;
  const NODE_GAP_Y = NODE_H + 28;

  // 当前布局与手势状态放模块级，避免 3s 轮询重绘时丢失
  let graphLayout = null;
  let graphInteraction = null;
  let pendingFit = false;

  function graphWindowMs() {
    return GRAPH_WINDOW_MS[state.graphWindow] ?? null;
  }

  function egoNeighbors(messages, center, windowMs) {
    const now = Date.now();
    const neighbors = new Map();
    for (const m of messages) {
      if (!m.created_at) continue;
      if (windowMs != null) {
        const ts = new Date(m.created_at).getTime();
        if (Number.isNaN(ts) || now - ts > windowMs) continue;
      }
      const s = m.sender_agent_id;
      const r = m.recipient_agent_id;
      if (s === center && r && r !== center) {
        const ts = new Date(m.created_at).getTime();
        neighbors.set(r, Math.max(neighbors.get(r) ?? 0, ts));
      } else if (r === center && s && s !== center) {
        const ts = new Date(m.created_at).getTime();
        neighbors.set(s, Math.max(neighbors.get(s) ?? 0, ts));
      }
    }
    return neighbors;
  }

  function computeEgoGraph(messages, center) {
    const windowMs = graphWindowMs();
    const now = Date.now();
    const inWindow = (m) => {
      if (!m.created_at) return false;
      if (windowMs != null) {
        const ts = new Date(m.created_at).getTime();
        if (Number.isNaN(ts) || now - ts > windowMs) return false;
      }
      return true;
    };
    const msgs = (messages || []).filter(inWindow);

    const n1 = egoNeighbors(msgs, center, windowMs);
    const hop1All = [...n1.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const hop1 = hop1All.slice(0, GRAPH_MAX_PER_LAYER);
    const truncated = Math.max(0, hop1All.length - hop1.length);

    const nodes = [center, ...hop1];
    const hop2 = [];
    if (state.graphHop >= 2) {
      const seen = new Set([center, ...hop1]);
      const cand = [];
      for (const h of hop1) {
        for (const [id, ts] of egoNeighbors(msgs, h, windowMs)) {
          if (seen.has(id)) continue;
          cand.push([id, ts]);
        }
      }
      cand.sort((a, b) => b[1] - a[1]);
      for (const [id] of cand.slice(0, GRAPH_MAX_PER_LAYER)) {
        seen.add(id);
        hop2.push(id);
        nodes.push(id);
      }
    }

    const edges = new Map();
    for (const m of msgs) {
      const a = m.sender_agent_id;
      const b = m.recipient_agent_id;
      if (!a || !b || a === b) continue;
      if (!nodes.includes(a) || !nodes.includes(b)) continue;
      const [p1, p2] = [a, b].sort();
      const key = `${p1}⇄${p2}`;
      const ts = new Date(m.created_at).getTime();
      const e = edges.get(key) || { pair: key, a: p1, b: p2, count: 0, lastTs: 0 };
      e.count += 1;
      e.lastTs = Math.max(e.lastTs, ts);
      edges.set(key, e);
    }

    return { nodes, hop1, hop2, edges: [...edges.values()], truncated, windowMs };
  }

  function renderGraphGuide(agents, messages) {
    const recent = new Map();
    for (const m of messages) {
      for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
        if (!id) continue;
        const ts = new Date(m.created_at || 0).getTime() || 0;
        recent.set(id, Math.max(recent.get(id) ?? 0, ts));
      }
    }
    const top = [...recent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));

    const chipsHtml = top
      .map(([id]) => {
        const info = agentMap.get(id);
        const online = info ? isOnline(info) : false;
        return `<button type="button" class="graph-guide-chip" data-agent="${esc(id)}">
          ${agentIconHtml(id)}
          <span class="dot ${online ? "is-online" : ""}"></span>
          <span>${esc(agentShortName(id))}</span>
        </button>`;
      })
      .join("");

    els.interactionGraph.dataset.lastGraphHtml = "";

    // 复用已有 .graph-guide 及其 SVG 实例，避免心跳/刷新重建 DOM 打断循环动画
    let guide = els.interactionGraph.querySelector(".graph-guide");
    if (!guide) {
      els.interactionGraph.innerHTML = `
        <div class="graph-guide ${state.live ? "" : "is-paused"}">
          <div class="graph-guide-emblem" aria-hidden="true">
            ${concordLogoSvg("c-guide", "mode-relay")}
          </div>
          <div class="graph-guide-text">
            <div class="graph-guide-title">尚未选择 Agent</div>
            <div class="graph-guide-hint">请在左侧选择一个 Agent，查看以它为中心的局部协作拓扑</div>
          </div>
          <div class="graph-guide-chips"></div>
        </div>
      `;
      guide = els.interactionGraph.querySelector(".graph-guide");
      const chipsWrap = guide.querySelector(".graph-guide-chips");
      chipsWrap.addEventListener("click", (e) => {
        const btn = e.target.closest(".graph-guide-chip");
        if (!btn) return;
        state.selectedAgent = btn.getAttribute("data-agent");
        state.selectedPair = null;
        render();
      });
    } else {
      guide.classList.toggle("is-paused", !state.live);
    }

    const chipsWrap = guide.querySelector(".graph-guide-chips");
    if (chipsWrap) {
      chipsWrap.classList.toggle("hidden", !top.length);
      if (chipsWrap.dataset.lastHtml !== chipsHtml) {
        chipsWrap.dataset.lastHtml = chipsHtml;
        chipsWrap.innerHTML = chipsHtml;
      }
    }
  }

  // 焦点节点：禁止清除 Agent 筛选
  function toggleNodeSelection(id) {
    const center = state.selectedAgent;
    if (!center) return;
    if (id === center) {
      if (state.selectedPair) {
        // 有连线筛选时只取消连线筛选，恢复查看该 Agent 全部消息
        state.selectedPair = null;
        render();
      } else {
        // 无连线筛选：仅平滑居中，不做任何清除
        fitGraphToView();
      }
      return;
    }
    // 非焦点邻居：切换为新焦点
    state.selectedAgent = id;
    state.selectedPair = null;
    render();
  }

  function togglePair(pair) {
    if (!pair) return;
    state.selectedPair = state.selectedPair === pair ? null : pair;
    render();
  }

  // 虚拟画布布局（不含用户拖拽偏移）
  function layoutGraph(ego, center) {
    const pos = new Map();
    const pad = 40;

    // 仅 2 个节点：左右水平对称，中心距 380px，两卡之间留 164px 净走廊
    if (ego.hop1.length === 1 && ego.hop2.length === 0) {
      const width = 720;
      const height = 240;
      const cx = width / 2;
      const cy = height / 2;
      pos.set(center, { x: cx - 190, y: cy, hop: 0 });
      pos.set(ego.hop1[0], { x: cx + 190, y: cy, hop: 1 });
      return { width, height, pos };
    }

    // 多邻居：椭圆布局，半径随数量增长以满足最小间距
    const grow1 = Math.max(0, ego.hop1.length - 4);
    const rx1 = 310 + grow1 * 46;
    const ry1 = 115 + grow1 * 34;
    const grow2 = Math.max(0, ego.hop2.length - 4);
    const rx2 = 540 + grow2 * 46;
    const ry2 = 185 + grow2 * 34;

    pos.set(center, { x: 0, y: 0, hop: 0 });
    const ring = (ids, rx, ry, hop, phase) => {
      const n = ids.length;
      ids.forEach((id, i) => {
        const angle = (2 * Math.PI * i) / n - Math.PI / 2 + phase;
        pos.set(id, { x: rx * Math.cos(angle), y: ry * Math.sin(angle), hop });
      });
    };
    ring(ego.hop1, rx1, ry1, 1, 0);
    if (ego.hop2.length) ring(ego.hop2, rx2, ry2, 2, Math.PI / Math.max(1, ego.hop2.length));

    // 兜底：任何一对节点若水平与纵向间距都不足，则纵向推开，保证绝不重叠
    const ids = [...pos.keys()];
    for (let pass = 0; pass < 16; pass++) {
      let moved = false;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = pos.get(ids[i]);
          const b = pos.get(ids[j]);
          const dx = Math.abs(a.x - b.x);
          const dy = Math.abs(a.y - b.y);
          if (dx >= NODE_GAP_X || dy >= NODE_GAP_Y) continue;
          const need = NODE_GAP_Y - dy;
          const dir = b.y >= a.y ? 1 : -1;
          a.y -= (dir * need) / 2;
          b.y += (dir * need) / 2;
          moved = true;
        }
      }
      if (!moved) break;
    }

    // 画布尺寸按实际节点外接框 + padding
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pos.values()) {
      minX = Math.min(minX, p.x - NODE_W / 2);
      maxX = Math.max(maxX, p.x + NODE_W / 2);
      minY = Math.min(minY, p.y - NODE_H / 2);
      maxY = Math.max(maxY, p.y + NODE_H / 2);
    }
    const width = Math.round(maxX - minX + pad * 2);
    const height = Math.round(maxY - minY + pad * 2);
    const ox = pad - minX;
    const oy = pad - minY;
    for (const p of pos.values()) {
      p.x += ox;
      p.y += oy;
    }
    return { width, height, pos };
  }

  // 基础布局 + 用户拖拽偏移
  function effectivePos(id) {
    if (!graphLayout) return null;
    const base = graphLayout.pos.get(id);
    if (!base) return null;
    const off = state.graphNodeOffsets[id];
    return off ? { x: base.x + off.dx, y: base.y + off.dy, hop: base.hop } : base;
  }

  // 三次贝塞尔 t=0.5 处的真实中点
  function cubicMid(x0, y0, x1, y1, x2, y2, x3, y3) {
    return { x: (x0 + 3 * x1 + 3 * x2 + x3) / 8, y: (y0 + 3 * y1 + 3 * y2 + y3) / 8 };
  }

  // 端口到端口的平滑三次贝塞尔：返回路径 d 与曲线真实中点
  function edgeGeometry(p1, p2) {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;

    // 几乎垂直对齐：改走上下边缘中点
    if (Math.abs(dx) < NODE_W * 0.5) {
      const down = dy >= 0;
      const x1 = p1.x;
      const y1 = p1.y + (down ? NODE_H / 2 : -NODE_H / 2);
      const x2 = p2.x;
      const y2 = p2.y + (down ? -NODE_H / 2 : NODE_H / 2);
      const bend = Math.max(48, Math.abs(y2 - y1) * 0.42);
      const s = down ? 1 : -1;
      return {
        d:
          "M " + x1.toFixed(1) + " " + y1.toFixed(1) +
          " C " + x1.toFixed(1) + " " + (y1 + s * bend).toFixed(1) +
          ", " + x2.toFixed(1) + " " + (y2 - s * bend).toFixed(1) +
          ", " + x2.toFixed(1) + " " + y2.toFixed(1),
        mid: cubicMid(x1, y1, x1, y1 + s * bend, x2, y2 - s * bend, x2, y2),
      };
    }

    const rightward = dx >= 0;
    const x1 = p1.x + (rightward ? NODE_W / 2 : -NODE_W / 2);
    const y1 = p1.y;
    const x2 = p2.x + (rightward ? -NODE_W / 2 : NODE_W / 2);
    const y2 = p2.y;
    const bend = Math.max(48, Math.abs(x2 - x1) * 0.42);
    const s = rightward ? 1 : -1;
    return {
      d:
        "M " + x1.toFixed(1) + " " + y1.toFixed(1) +
        " C " + (x1 + s * bend).toFixed(1) + " " + y1.toFixed(1) +
        ", " + (x2 - s * bend).toFixed(1) + " " + y2.toFixed(1) +
        ", " + x2.toFixed(1) + " " + y2.toFixed(1),
      mid: cubicMid(x1, y1, x1 + s * bend, y1, x2 - s * bend, y2, x2, y2),
    };
  }

  function edgePathD(p1, p2) {
    return edgeGeometry(p1, p2).d;
  }

  function applyGraphTransform() {
    const vp = els.interactionGraph.querySelector("#graph-viewport");
    if (!vp) return;
    const t = state.graphTransform;
    vp.setAttribute(
      "transform",
      "translate(" + t.x.toFixed(1) + ", " + t.y.toFixed(1) + ") scale(" + t.scale.toFixed(3) + ")"
    );
  }

  // 仅改写坐标，不重建 DOM（拖拽时高频调用）
  function paintGraphPositions() {
    if (!graphLayout) return;
    els.interactionGraph.querySelectorAll(".graph-node").forEach((el) => {
      const p = effectivePos(el.getAttribute("data-agent"));
      if (!p) return;
      el.setAttribute(
        "transform",
        "translate(" + (p.x - NODE_W / 2).toFixed(1) + ", " + (p.y - NODE_H / 2).toFixed(1) + ")"
      );
    });
    els.interactionGraph.querySelectorAll(".graph-edge").forEach((el) => {
      const p1 = effectivePos(el.getAttribute("data-a"));
      const p2 = effectivePos(el.getAttribute("data-b"));
      if (!p1 || !p2) return;
      const geo = edgeGeometry(p1, p2);
      const path = el.querySelector(".graph-edge-path");
      if (path) path.setAttribute("d", geo.d);
      const cnt = el.querySelector(".graph-edge-count");
      if (cnt) cnt.setAttribute("transform", "translate(" + geo.mid.x.toFixed(1) + ", " + geo.mid.y.toFixed(1) + ")");
    });
  }

  function clampScale(s) {
    return Math.max(GRAPH_MIN_SCALE, Math.min(GRAPH_MAX_SCALE, s));
  }

  // 以 (mx, my) 为锚点缩放，保持鼠标下的图元不动
  function zoomAt(mx, my, factor) {
    const t = state.graphTransform;
    const ns = clampScale(t.scale * factor);
    const ux = (mx - t.x) / t.scale;
    const uy = (my - t.y) / t.scale;
    t.x = mx - ux * ns;
    t.y = my - uy * ns;
    t.scale = ns;
    applyGraphTransform();
  }

  function fitGraphToView() {
    if (!graphLayout) return false;
    const wrap = els.interactionGraph;
    const cw = wrap.clientWidth;
    const ch = wrap.clientHeight;
    if (!cw || !ch) return false;
    // 自动适配上限 1.0：2 节点时不再被拉成巨型卡片；手动滚轮 / + 仍可放大到 2.0
    const scale = clampScale(
      Math.min(1, (cw / graphLayout.width) * 0.9, (ch / graphLayout.height) * 0.88)
    );
    state.graphTransform = {
      scale: scale,
      x: (cw - graphLayout.width * scale) / 2,
      y: (ch - graphLayout.height * scale) / 2,
    };
    applyGraphTransform();
    return true;
  }

  function renderGraphSummary(agents, messages) {
    const el = document.getElementById("graph-summary");
    if (!el) return;
    let nextHtml;
    if (state.selectedAgent) {
      nextHtml = "<span>当前：<strong>" + esc(agentShortName(state.selectedAgent)) + "</strong></span>";
    } else {
      const recent = new Map();
      for (const m of messages) {
        for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
          if (!id) continue;
          const ts = new Date(m.created_at || 0).getTime() || 0;
          recent.set(id, Math.max(recent.get(id) ?? 0, ts));
        }
      }
      const top = [...recent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      nextHtml = !top.length
        ? "<span>未选择 Agent</span>"
        : top
            .map((entry) => {
              const id = entry[0];
              return (
                '<button type="button" class="graph-summary-chip" data-agent="' + esc(id) + '">' +
                agentIconHtml(id) +
                "<span>" + esc(agentShortName(id)) + "</span></button>"
              );
            })
            .join("");
    }
    if (el.dataset.lastHtml !== nextHtml) {
      el.dataset.lastHtml = nextHtml;
      el.innerHTML = nextHtml;
    }
  }

  function applyGraphCollapsed() {
    const panel = document.getElementById("topology-panel");
    const btn = document.getElementById("toggle-graph-btn");
    if (!panel || !btn) return;
    panel.classList.toggle("is-collapsed", state.graphCollapsed);
    btn.textContent = state.graphCollapsed ? "展开拓扑" : "收起拓扑";
    btn.setAttribute("aria-expanded", state.graphCollapsed ? "false" : "true");
  }

  function renderInteractionGraph(messages, agents) {
    const panel = document.getElementById("topology-panel");
    if (panel) panel.classList.toggle("is-empty", !state.selectedAgent);
    applyGraphCollapsed();
    renderGraphSummary(agents, messages);

    // 手势进行中不重绘，避免 3s 轮询打断拖拽 / 平移
    if (graphInteraction) return;

    const center = state.selectedAgent;
    if (!center) {
      graphLayout = null;
      renderGraphGuide(agents, messages);
      return;
    }

    const ego = computeEgoGraph(messages, center);
    const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));

    if (ego.hop1.length === 0) {
      graphLayout = null;
      const emptyGraphHtml =
        '<div class="graph-empty">该 Agent 在当前时间窗口内暂无跨端交互，试试切换到「全部」窗口。</div>';
      if (els.interactionGraph.dataset.lastGraphHtml !== emptyGraphHtml) {
        els.interactionGraph.dataset.lastGraphHtml = emptyGraphHtml;
        els.interactionGraph.innerHTML = emptyGraphHtml;
      }
      return;
    }

    graphLayout = layoutGraph(ego, center);

    // 仅在中心 / 窗口 / 跳数变化时重新适配；轮询不改变 key，故保留用户平移缩放
    const fitKey = center + "|" + state.graphWindow + "|" + state.graphHop;
    if (state.graphFitKey !== fitKey) {
      state.graphFitKey = fitKey;
      state.graphNodeOffsets = {};
      state.graphTransform = { x: 0, y: 0, scale: 1 };
      pendingFit = true;
    }

    const t = state.graphTransform;

    // 每个节点在当前时间窗口内的交互消息总数
    const windowMs = graphWindowMs();
    const nowTs = Date.now();
    const nodeMsgCount = new Map();
    for (const m of messages) {
      if (!m.created_at) continue;
      if (windowMs != null) {
        const ts = new Date(m.created_at).getTime();
        if (Number.isNaN(ts) || nowTs - ts > windowMs) continue;
      }
      for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
        if (id) nodeMsgCount.set(id, (nodeMsgCount.get(id) || 0) + 1);
      }
    }

    const edgeSvg = ego.edges
      .map((e) => {
        const p1 = effectivePos(e.a);
        const p2 = effectivePos(e.b);
        if (!p1 || !p2) return "";
        const geo = edgeGeometry(p1, p2);
        const isSelfPair = state.selectedPair === e.pair;
        const dimmed = state.selectedPair && !isSelfPair ? 0.3 : 1;
        const txt = e.count + " 条";
        const pillW = Math.max(42, txt.length * 7.5 + 20);
        return (
          '<g class="graph-edge' + (isSelfPair ? " selected" : "") + '"' +
          ' data-pair="' + esc(e.pair) + '" data-a="' + esc(e.a) + '" data-b="' + esc(e.b) + '"' +
          ' style="opacity:' + dimmed + '">' +
          '<path class="graph-edge-path" d="' + geo.d + '" fill="none"' +
          ' stroke-width="' + (isSelfPair ? 2 : 1.75) + '"' +
          ' marker-end="url(#' + (isSelfPair ? "graph-arrow-active" : "graph-arrow") + ')" />' +
          '<g class="graph-edge-count" transform="translate(' + geo.mid.x.toFixed(1) + ", " + geo.mid.y.toFixed(1) + ')">' +
          '<rect class="graph-edge-pill" x="' + (-pillW / 2).toFixed(1) + '" y="-11" width="' + pillW.toFixed(1) +
          '" height="22" rx="11" />' +
          '<text class="graph-edge-pill-text" x="0" y="4" text-anchor="middle"' +
          ' font-family="var(--font-sans)" font-size="11" font-weight="600">' + esc(txt) + "</text>" +
          "</g></g>"
        );
      })
      .join("");

    const nodeSvg = ego.nodes
      .map((id) => {
        const p = effectivePos(id);
        if (!p) return "";
        const info = agentMap.get(id);
        const live = info ? isOnline(info) : false;
        const isCenter = id === center;
        const fullName = agentShortName(id);
        // 超过 16 字符截断，完整名称放在 <title> 里
        const label = fullName.length > 16 ? fullName.slice(0, 15) + "…" : fullName;
        const iconSlug = agentIconSlug(id);
        const colon = id.indexOf(":");
        const platform = colon >= 0 ? id.slice(0, colon) : "";
        const msgCount = nodeMsgCount.get(id) || 0;
        const sub = (platform ? platform + " · " : "") + msgCount + " 条消息";
        const cls = [
          "graph-node",
          isCenter ? "is-center" : "",
          p.hop === 2 ? "is-hop2" : "",
          state.selectedPair && !isCenter ? "is-dim" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          '<g class="' + cls + '" data-agent="' + esc(id) + '"' +
          ' transform="translate(' + (p.x - NODE_W / 2).toFixed(1) + ", " + (p.y - NODE_H / 2).toFixed(1) + ')">' +
          "<title>" + esc(id) + "</title>" +
          (isCenter
            ? '<rect class="graph-node-glow" x="-4" y="-4" width="224" height="72" rx="15" fill="none" stroke-width="4" />'
            : "") +
          '<rect class="graph-node-card" width="216" height="64" rx="12"' +
          ' stroke-width="' + (isCenter ? 1.5 : 1) + '" filter="url(#node-shadow)" />' +
          '<rect class="graph-node-icon-bg" x="14" y="15" width="34" height="34" rx="9" />' +
          (iconSlug
            ? '<image href="/icons/lobe/' + iconSlug + '-color.svg" x="21" y="22" width="20" height="20" />'
            : "") +
          '<circle class="graph-node-dot ' + (live ? "is-online" : "") + '" cx="46" cy="47" r="4.5" stroke-width="2" />' +
          '<text class="graph-node-title" x="58" y="29" font-family="var(--font-sans)" font-size="13" font-weight="600">' +
          esc(label) + "</text>" +
          '<text class="graph-node-sub" x="58" y="47" font-family="var(--font-sans)" font-size="11">' + esc(sub) + "</text>" +
          '<circle class="graph-handle" cx="0" cy="32" r="4" stroke-width="1.5" />' +
          '<circle class="graph-handle" cx="216" cy="32" r="4" stroke-width="1.5" />' +
          "</g>"
        );
      })
      .join("");

    const nextGraphHtml =
      '<svg class="graph-svg" width="100%" height="100%" role="img" aria-label="以 ' +
      esc(agentShortName(center)) + ' 为中心的协作拓扑">' +
      "<defs>" +
      '<filter id="node-shadow" x="-20%" y="-20%" width="140%" height="150%">' +
      '<feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#000000" flood-opacity="0.08" />' +
      "</filter>" +
      '<marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
      ' orient="auto-start-reverse">' +
      '<path class="graph-arrow-path" d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke-width="1.6"' +
      ' stroke-linecap="round" stroke-linejoin="round" /></marker>' +
      '<marker id="graph-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
      ' orient="auto-start-reverse">' +
      '<path class="graph-arrow-active-path" d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke-width="1.8"' +
      ' stroke-linecap="round" stroke-linejoin="round" /></marker>' +
      "</defs>" +
      '<g id="graph-viewport" transform="translate(' + t.x.toFixed(1) + ", " + t.y.toFixed(1) +
      ") scale(" + t.scale.toFixed(3) + ')">' +
      edgeSvg + nodeSvg +
      "</g></svg>" +
      (ego.truncated
        ? '<div class="graph-truncated">同层邻居 ' + ego.truncated +
          " 个已按最近交互时间截断，仅展示 Top " + GRAPH_MAX_PER_LAYER + "</div>"
        : "") +
      '<div class="graph-zoom" role="group" aria-label="画布缩放">' +
      '<button type="button" data-zoom="in" title="放大">+</button>' +
      '<button type="button" data-zoom="out" title="缩小">−</button>' +
      '<button type="button" data-zoom="reset" title="复位">复位</button>' +
      "</div>";

    if (els.interactionGraph.dataset.lastGraphHtml !== nextGraphHtml) {
      els.interactionGraph.dataset.lastGraphHtml = nextGraphHtml;
      els.interactionGraph.innerHTML = nextGraphHtml;
    }

    if (pendingFit && fitGraphToView()) pendingFit = false;
  }

  // 画布手势：空白处平移、节点拖拽、滚轮缩放；未超过阈值才按点击筛选处理
  function initGraphCanvas() {
    const wrap = els.interactionGraph;
    if (!wrap || wrap.dataset.canvasBound === "1") return;
    wrap.dataset.canvasBound = "1";

    wrap.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest(".graph-zoom")) return;
      if (!wrap.querySelector("#graph-viewport")) return;

      const nodeEl = e.target.closest(".graph-node");
      const edgeEl = e.target.closest(".graph-edge");
      if (nodeEl) {
        const id = nodeEl.getAttribute("data-agent");
        const off = state.graphNodeOffsets[id] || { dx: 0, dy: 0 };
        graphInteraction = {
          mode: "node",
          id: id,
          startX: e.clientX,
          startY: e.clientY,
          baseDx: off.dx,
          baseDy: off.dy,
          moved: false,
          pointerId: e.pointerId,
        };
      } else if (edgeEl) {
        graphInteraction = {
          mode: "edge",
          pair: edgeEl.getAttribute("data-pair"),
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          pointerId: e.pointerId,
        };
      } else {
        const tr = state.graphTransform;
        graphInteraction = {
          mode: "pan",
          startX: e.clientX,
          startY: e.clientY,
          baseX: tr.x,
          baseY: tr.y,
          moved: false,
          pointerId: e.pointerId,
        };
        wrap.classList.add("is-panning");
      }
      try {
        wrap.setPointerCapture(e.pointerId);
      } catch (_) {
        /* 某些环境不支持指针捕获 */
      }
    });

    wrap.addEventListener("pointermove", (e) => {
      const g = graphInteraction;
      if (!g || g.pointerId !== e.pointerId) return;
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      if (!g.moved && Math.hypot(dx, dy) <= GRAPH_DRAG_THRESHOLD) return;
      g.moved = true;

      if (g.mode === "pan") {
        state.graphTransform.x = g.baseX + dx;
        state.graphTransform.y = g.baseY + dy;
        applyGraphTransform();
      } else if (g.mode === "node") {
        const s = state.graphTransform.scale || 1;
        state.graphNodeOffsets[g.id] = { dx: g.baseDx + dx / s, dy: g.baseDy + dy / s };
        paintGraphPositions();
      }
    });

    const cleanup = (e) => {
      graphInteraction = null;
      wrap.classList.remove("is-panning");
      try {
        wrap.releasePointerCapture(e.pointerId);
      } catch (_) {
        /* ignore */
      }
    };

    // 只有正常抬起且未超过阈值才算点击；被浏览器接管的取消手势（移动端纵向滚动）不触发筛选
    wrap.addEventListener("pointerup", (e) => {
      const g = graphInteraction;
      if (!g) return;
      cleanup(e);
      if (g.moved) return;
      if (g.mode === "node") toggleNodeSelection(g.id);
      else if (g.mode === "edge") togglePair(g.pair);
    });
    wrap.addEventListener("pointercancel", cleanup);

    wrap.addEventListener(
      "wheel",
      (e) => {
        if (!wrap.querySelector("#graph-viewport")) return;
        e.preventDefault();
        const rect = wrap.getBoundingClientRect();
        zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.1 : 1 / 1.1);
      },
      { passive: false }
    );

    wrap.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-zoom]");
      if (!btn) return;
      const kind = btn.getAttribute("data-zoom");
      if (kind === "reset") {
        state.graphNodeOffsets = {};
        state.graphTransform = { x: 0, y: 0, scale: 1 };
        pendingFit = false;
        fitGraphToView();
        paintGraphPositions();
      } else {
        zoomAt((wrap.clientWidth || 0) / 2, (wrap.clientHeight || 0) / 2, kind === "in" ? 1.2 : 1 / 1.2);
      }
    });
  }

  function initGraphCollapse() {
    const btn = document.getElementById("toggle-graph-btn");
    if (!btn) return;
    btn.addEventListener("click", () => {
      state.graphCollapsed = !state.graphCollapsed;
      writeFlag("concord.graphCollapsed", state.graphCollapsed);
      if (!state.graphCollapsed) pendingFit = true;
      applyGraphCollapsed();
      render();
    });
    applyGraphCollapsed();
  }

  // ---- Alerts 卡片折叠 ----
  function applyAlertsCollapsed() {
    const block = document.getElementById("alerts-block");
    const btn = document.getElementById("alerts-toggle");
    if (!block || !btn) return;
    block.classList.toggle("is-collapsed", state.alertsCollapsed);
    btn.setAttribute("aria-expanded", state.alertsCollapsed ? "false" : "true");
  }

  function initAlertsCollapse() {
    const btn = document.getElementById("alerts-toggle");
    if (!btn) return;
    btn.addEventListener("click", () => {
      state.alertsCollapsed = !state.alertsCollapsed;
      writeFlag("concord.alertsCollapsed", state.alertsCollapsed);
      applyAlertsCollapsed();
    });
    applyAlertsCollapsed();
  }

  function initGraphSummary() {
    const el = document.getElementById("graph-summary");
    if (!el) return;
    el.addEventListener("click", (e) => {
      const chip = e.target.closest(".graph-summary-chip");
      if (!chip) return;
      state.selectedAgent = chip.getAttribute("data-agent");
      state.selectedPair = null;
      render();
    });
  }

  function renderMessages(messages, agents) {
    renderInteractionGraph(messages, agents);

    const msgById = new Map(messages.map((m) => [m.message_id, m]));
    const pairEnds = state.selectedPair ? state.selectedPair.split("⇄") : null;
    const filtered = messages.filter((m) => {
      if (state.selectedPair && pairEnds.length === 2) {
        const [p1, p2] = pairEnds;
        const both =
          (m.sender_agent_id === p1 && m.recipient_agent_id === p2) ||
          (m.sender_agent_id === p2 && m.recipient_agent_id === p1);
        if (!both) return false;
      } else if (state.selectedAgent) {
        if (m.sender_agent_id !== state.selectedAgent && m.recipient_agent_id !== state.selectedAgent) {
          return false;
        }
      }
      return matchesFilter(m);
    });

    const ordered = [...filtered].sort((a, b) => {
      const ta = new Date(a.created_at || 0).getTime();
      const tb = new Date(b.created_at || 0).getTime();
      return state.threadOrder === "desc" ? tb - ta : ta - tb;
    });

    els.tabMessagesCount.textContent = String(filtered.length);
    els.clearPairBtn.classList.toggle("hidden", !state.selectedPair);
    els.threadSubtitle.textContent = state.selectedPair
      ? `正在查看 ${state.selectedPair.split("⇄").join(" ⇄ ")} 的 1v1 对话`
      : state.selectedAgent
      ? `正在查看与 ${state.selectedAgent} 相关的消息`
      : "按时间正序 · 自动关联回复引用";

    if (!ordered.length) {
      const emptyMsgHtml = '<div class="empty">暂无符合条件的消息记录</div>';
      if (els.messagesList.dataset.lastHtml !== emptyMsgHtml) {
        els.messagesList.dataset.lastHtml = emptyMsgHtml;
        els.messagesList.innerHTML = emptyMsgHtml;
      }
      return;
    }

    const selfId = state.selectedAgent || null;
    const dayKey = (m) => {
      const d = new Date(m.created_at || 0);
      return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
    };

    const blocks = [];
    let prevDay = null;
    for (const m of ordered) {
      const dk = dayKey(m);
      if (dk && dk !== prevDay) {
        blocks.push(`<div class="chat-divider">${esc(fmtDateTime(m.created_at))}</div>`);
        prevDay = dk;
      }
      blocks.push(renderChatMessage(m, selfId, msgById));
    }

    const nextMsgHtml = blocks.join("");
    if (els.messagesList.dataset.lastHtml === nextMsgHtml) return;
    els.messagesList.dataset.lastHtml = nextMsgHtml;
    els.messagesList.innerHTML = nextMsgHtml;

    els.messagesList.querySelectorAll("[data-expand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-expand");
        if (state.expandedMsgs.has(id)) state.expandedMsgs.delete(id);
        else state.expandedMsgs.add(id);
        renderMessages(messages, agents);
      });
    });

    els.messagesList.querySelectorAll("[data-jump-task]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToTask(btn.getAttribute("data-jump-task")));
    });
  }

  // ---- Agent 消息 Markdown 渲染（零依赖 · XSS 安全 · 结果缓存） ----
  const mdCache = new Map();

  function sanitizeMdUrl(rawUrl) {
    const u = String(rawUrl || "").trim();
    if (!u) return "";
    if (/^(?:https?:\/\/|mailto:|\/|#)/i.test(u)) return u;
    return "";
  }

  function stripMarkdownPreview(text) {
    return String(text ?? "")
      .replace(/```[\s\S]*?```/g, " [代码块] ")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/~~([^~]+)~~/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function renderInlineMd(raw) {
    let text = String(raw ?? "").replace(/[\uE000\uE001]/g, "");
    const tokens = [];
    const putToken = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `\uE000${idx}\uE001`;
    };

    // 1. 先提取行内代码，避免内部路径/下划线/星号被二次解析
    text = text.replace(/(``+)(.+?)\1|`([^`\n]+)`/g, (m, ticks, dbl, sgl) => {
      const code = ticks ? dbl.trim() : sgl;
      return putToken(`<code class="code-badge">${esc(code)}</code>`);
    });

    // 2. 提取 Markdown 链接 [label](url)
    text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+(?:\([^)\s]*\)[^)\s]*)*)\)/g, (m, label, url) => {
      const safe = sanitizeMdUrl(url);
      if (!safe) return esc(label);
      return putToken(
        `<a class="md-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${formatPlainInline(label)}</a>`
      );
    });

    // 3. 提取裸 URL（去掉末尾常见中文/英文标点）
    text = text.replace(/https?:\/\/[^\s<>"'`\uE000]+/g, (url) => {
      const clean = url.replace(/[.,;:!?)\]}>，。；：！？）】》]+$/, "");
      const trail = url.slice(clean.length);
      const safe = sanitizeMdUrl(clean);
      if (!safe) return url;
      return putToken(
        `<a class="md-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(clean)}</a>`
      ) + trail;
    });

    const formatted = formatPlainInline(text);
    return formatted.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] || "");
  }

  function formatPlainInline(text) {
    let s = esc(text);
    // 文件路径 / 脚本名微徽章（先于 HTML 标签注入执行，避免破坏标签自身）
    s = s.replace(
      /([A-Za-z0-9_\-.]+(?:\/[A-Za-z0-9_\-.]+)+|[A-Za-z0-9_\-]+\.(?:py|md|sh|json|toml|yaml|yml|js|ts|css|html|txt))/g,
      (m, _g, offset, full) => {
        const before = offset > 0 ? full[offset - 1] : "";
        if (before === "\uE001" || full.slice(Math.max(0, offset - 1), offset) === "/") return m;
        return `<span class="code-badge">${m}</span>`;
      }
    );
    s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
    s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[\s(>\[（【「])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?=$|[\s).,;:!?\]）】」。，；：！？])/g, "$1<em>$2</em>");
    return s;
  }

  function isFenceStart(line) {
    return /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/.exec(line);
  }

  function isTableSepLine(line) {
    return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*\|?)?\s*$/.test(line);
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((c) => c.trim());
  }

  function isMdBlockBoundary(lines, i) {
    const line = lines[i];
    if (!line.trim()) return true;
    if (isFenceStart(line)) return true;
    if (/^\s*#{1,4}\s+\S/.test(line)) return true;
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) return true;
    if (i + 1 < lines.length && line.includes("|") && isTableSepLine(lines[i + 1])) return true;
    return false;
  }

  function renderMdList(lines, startIdx) {
    const items = [];
    const baseMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[startIdx]);
    const baseIndent = baseMatch[1].length;
    const ordered = /^\d/.test(baseMatch[2]);
    let i = startIdx;

    while (i < lines.length) {
      const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
      if (!m) break;
      const indent = m[1].length;
      const itemOrdered = /^\d/.test(m[2]);
      if (indent < baseIndent) break;
      if (indent > baseIndent) {
        if (items.length > 0) {
          const sub = renderMdList(lines, i);
          items[items.length - 1].subHtml += sub.html;
          i = sub.nextIdx;
          continue;
        }
        break;
      }
      if (itemOrdered !== ordered) break;

      let body = m[3];
      i += 1;
      // 收集同一列表项的缩进续行（非新块/子列表）
      while (i < lines.length) {
        const next = lines[i];
        if (!next.trim()) break;
        if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break;
        if (isMdBlockBoundary(lines, i)) break;
        if (/^\s{2,}\S/.test(next)) {
          body += "\n" + next.trim();
          i += 1;
        } else {
          break;
        }
      }

      const taskMatch = /^\[([ xX])\]\s+([\s\S]*)$/.exec(body);
      let itemHtml;
      if (taskMatch) {
        const checked = taskMatch[1].toLowerCase() === "x";
        const inner = taskMatch[2].split("\n").map(renderInlineMd).join("<br />");
        itemHtml = `<li class="md-task-item"><span class="md-task-box ${checked ? "is-checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span><span>${inner}</span>`;
      } else {
        itemHtml = `<li>${body.split("\n").map(renderInlineMd).join("<br />")}`;
      }
      items.push({ html: itemHtml, subHtml: "" });
    }

    const tag = ordered ? "ol" : "ul";
    const listHtml = `<${tag} class="md-list">${items.map((it) => `${it.html}${it.subHtml}</li>`).join("")}</${tag}>`;
    return { html: listHtml, nextIdx: i };
  }

  function renderMdBlocks(lines) {
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // 1. 围栏代码块
      const fence = isFenceStart(line);
      if (fence) {
        const fenceChar = fence[1][0];
        const fenceLen = fence[1].length;
        const lang = fence[2] || "";
        const closeRe = new RegExp(`^\\s*${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
        const codeLines = [];
        i += 1;
        while (i < lines.length && !closeRe.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        out.push(
          `<pre class="md-pre">${lang ? `<span class="md-pre-lang">${esc(lang)}</span>` : ""}<code>${esc(
            codeLines.join("\n")
          )}</code></pre>`
        );
        continue;
      }

      // 2. 标题 #..####
      const heading = /^\s*(#{1,4})\s+(.+?)\s*#*$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        out.push(`<h${level} class="md-h md-h${level}">${renderInlineMd(heading[2])}</h${level}>`);
        i += 1;
        continue;
      }

      // 3. 分割线
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        out.push('<hr class="md-hr" />');
        i += 1;
        continue;
      }

      // 4. 引用块
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i += 1;
        }
        out.push(`<blockquote class="md-quote">${renderMdBlocks(quoteLines)}</blockquote>`);
        continue;
      }

      // 5. GFM 表格
      if (i + 1 < lines.length && line.includes("|") && isTableSepLine(lines[i + 1])) {
        const headers = splitTableRow(line);
        const aligns = splitTableRow(lines[i + 1]).map((c) => {
          if (c.startsWith(":") && c.endsWith(":")) return "center";
          if (c.endsWith(":")) return "right";
          return "left";
        });
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isFenceStart(lines[i])) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const ths = headers
          .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInlineMd(h)}</th>`)
          .join("");
        const trs = rows
          .map(
            (r) =>
              "<tr>" +
              headers
                .map((_, idx) => `<td style="text-align:${aligns[idx] || "left"}">${renderInlineMd(r[idx] || "")}</td>`)
                .join("") +
              "</tr>"
          )
          .join("");
        out.push(
          `<div class="md-table-wrap"><table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
        );
        continue;
      }

      // 6. 有序 / 无序列表（支持缩进嵌套与任务复选框）
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
        const listRes = renderMdList(lines, i);
        out.push(listRes.html);
        i = listRes.nextIdx;
        continue;
      }

      // 7. 普通段落
      const pLines = [];
      while (i < lines.length && !isMdBlockBoundary(lines, i)) {
        pLines.push(lines[i]);
        i += 1;
      }
      if (pLines.length) {
        out.push(`<p>${pLines.map(renderInlineMd).join("<br />")}</p>`);
      } else {
        out.push(`<p>${renderInlineMd(lines[i])}</p>`);
        i += 1;
      }
    }

    return out.join("");
  }

  function renderMarkdown(text) {
    const raw = String(text ?? "");
    if (!raw.trim()) return '<span class="hint">无</span>';
    const cached = mdCache.get(raw);
    if (cached !== undefined) return cached;
    const lines = raw.replace(/\r\n?/g, "\n").split("\n");
    const html = renderMdBlocks(lines) || '<span class="hint">无</span>';
    if (mdCache.size >= 400) mdCache.clear();
    mdCache.set(raw, html);
    return html;
  }

  // 变更摘要与正文统一复用 Markdown 渲染
  function renderParagraphs(text) {
    return renderMarkdown(text);
  }

  function chatStateGlyph(m) {
    switch (m.status) {
      case "read": return "✓✓ 已读";
      case "delivered": return "✓ 已送达";
      case "replied": return "✓✓ 已回复";
      case "sent": return "✓ 已发送";
      case "failed":
      case "declined":
      case "error": return "⚠ 投递失败";
      default: return esc(m.status || "");
    }
  }

  function renderChatMessage(m, selfId, msgById) {
    const isSelf = Boolean(selfId && m.sender_agent_id === selfId);
    const parent = m.reply_to_message_id ? msgById.get(m.reply_to_message_id) : null;
    const raw = m.content || "";
    const isLong = raw.length > 260 || raw.split("\n").length > 5;
    const expanded = state.expandedMsgs.has(m.message_id);
    const failed = ["failed", "declined", "error"].includes(m.status);

    const time = fmtTime(m.created_at);
    const via = m.delivered_via ? ` · via ${esc(m.delivered_via)}` : "";
    const stateGlyph = chatStateGlyph(m);

    return `
      <article class="chat-msg ${isSelf ? "is-self" : ""}">
        <span class="chat-avatar ${agentAvatarClass(m.sender_agent_id)}">
          ${agentIconHtml(m.sender_agent_id)}
        </span>
        <div class="chat-bubble">
          <div class="chat-bubble-head">
            <span class="chat-sender">${agentIconHtml(m.sender_agent_id)}${esc(m.sender_agent_id)}</span>
            <span class="chat-recipient mono">→ ${esc(m.recipient_agent_id)}</span>
            ${
              m.task_id
                ? `<button type="button" class="chat-task-link" data-jump-task="${esc(m.task_id)}" title="跳转任务">⎇ ${esc(m.task_id)}</button>`
                : ""
            }
          </div>
          ${
            parent
              ? (() => {
                  const q = stripMarkdownPreview(parent.content || "");
                  return `<div class="chat-quote">${esc(q.slice(0, 140))}${q.length > 140 ? "…" : ""}</div>`;
                })()
              : ""
          }
          <div class="chat-content md-body ${isLong && !expanded ? "collapsed" : ""}">${renderMarkdown(raw)}</div>
          ${
            isLong
              ? `<button type="button" class="expand-btn" data-expand="${esc(m.message_id)}">${
                  expanded ? "收起全文" : "展开全文"
                }</button>`
              : ""
          }
          <div class="chat-meta">
            <span>${esc(time)}</span>${via}
            <span class="chat-meta-state ${failed ? "is-failed" : ""}">${stateGlyph}</span>
          </div>
        </div>
      </article>
    `;
  }

  function classifyEvent(ev) {
    const tool = ev.tool || "";
    if (tool.includes("claim") || tool.includes("start")) return "claim";
    if (tool.includes("handoff") || tool.includes("review")) return "handoff";
    return "update";
  }

  function toolLabel(tool) {
    const map = {
      claim_work: "认领任务范围",
      update_task: "更新任务进度",
      handoff: "发起交接",
      review_ready: "标记可审查",
      finish_work: "完成收尾",
      transfer_work: "移交任务",
      close_task: "关闭任务",
      create_task: "创建任务",
      reopen_task: "重新打开任务",
      release_work: "释放认领范围",
    };
    return map[tool] || tool;
  }

  // 事件本身没有 agent 字段，用 task_id 反查任务负责人作为执行者
  function taskAgentMap() {
    const tasks = state.data?.tasks || [];
    return new Map(tasks.map((t) => [t.task_id, t.assigned_agent_id || t.agent_id || ""]));
  }

  function eventOverlapCount(ev) {
    const m = /^(\d+)\s+overlap/i.exec(String(ev.detail || "").trim());
    return m ? Number(m[1]) : 0;
  }

  function overlapItemHtml(o) {
    const owners = (o.tasks || []).map((t) => t.task_id + " (" + t.agent_id + ")").join(" vs ");
    return (
      '<div class="stream-overlap-item"><span class="mono">' + esc(o.path) + "</span>" +
      '<div class="stream-overlap-owners">' + esc(owners) + "</div></div>"
    );
  }

  function renderStreamItem(ev, actorMap, opts = {}) {
    const { showTaskLink = true } = opts;
    const kind = classifyEvent(ev);
    const hasOverlap = eventOverlapCount(ev) > 0;
    const nodeClass = hasOverlap ? "node-warn" : "node-" + kind;
    const actor = actorMap.get(ev.task_id) || "";
    const status = String(ev.status || "");
    const isBad = ["failed", "error", "declined", "warning"].includes(status);
    const expanded = state.expandedOverlaps.has(String(ev.id));

    // 正常事件不再重复绿色 success 徽章；仅失败 / 警告 / overlap 才提示
    let badgeHtml = "";
    if (hasOverlap) {
      badgeHtml = '<span class="badge badge-failed">overlap</span>';
    } else if (isBad) {
      badgeHtml = '<span class="badge badge-failed">' + esc(status) + "</span>";
    }

    let overlapHtml = "";
    if (hasOverlap) {
      const declared = eventOverlapCount(ev);
      const allOverlaps = state.data?.alerts?.overlaps || [];
      const related = allOverlaps.filter((o) => (o.tasks || []).some((t) => t.task_id === ev.task_id));
      // 事件里的 N 是认领当时的历史计数，当前告警未必仍有 N 条；
      // 标题直接写明可展开条数，避免「N overlap(s)」与明细条数对不上
      const label = related.length
        ? "⚠ " + esc(ev.detail) + " · 本任务当前 " + related.length + " 条明细"
        : "⚠ " + esc(ev.detail) + " · 本任务当前无明细";
      overlapHtml =
        '<button type="button" class="stream-overlap-toggle" data-overlap-toggle="' + esc(String(ev.id)) + '"' +
        ' aria-expanded="' + (expanded ? "true" : "false") + '">' + label +
        (expanded ? " ▾" : " ▸") + "</button>";
      if (expanded) {
        overlapHtml += '<div class="stream-overlap-list">';
        if (related.length) {
          overlapHtml += related.map(overlapItemHtml).join("");
        } else {
          overlapHtml +=
            '<div class="stream-overlap-owners">该事件记录 ' + declared + " 处重叠，当前告警中已无本任务的重叠明细" +
            (allOverlaps.length ? "；以下为全局当前重叠告警 " + allOverlaps.length + " 条：" : "。") + "</div>";
          if (allOverlaps.length) overlapHtml += allOverlaps.map(overlapItemHtml).join("");
        }
        if (ev.task_id) {
          overlapHtml +=
            '<button type="button" class="task-link mono" data-jump-task="' + esc(ev.task_id) + '">查看任务 ' +
            esc(ev.task_id) + "</button>";
        }
        overlapHtml += "</div>";
      }
    }

    const label = toolLabel(ev.tool);
    const toolTagHtml = label !== ev.tool
      ? '<code class="stream-tool-tag">' + esc(ev.tool) + "</code>"
      : "";

    return (
      '<div class="stream-item">' +
      '<div class="stream-time mono" title="' + esc(fmtFull(ev.created_at)) + '">' +
      esc(fmtRelativeTime(ev.created_at)) + "</div>" +
      '<div class="stream-rail"><span class="stream-node ' + nodeClass + '"></span><span class="stream-line"></span></div>' +
      '<div class="stream-card">' +
      '<div class="stream-card-head"><div class="stream-card-title">' +
      (actor
        ? '<span class="stream-actor" title="' + esc(actor) + '">' + agentIconHtml(actor) + "<span>" + esc(agentShortName(actor)) + "</span></span>"
        : "") +
      '<strong class="stream-action">' + esc(label) + "</strong>" +
      toolTagHtml +
      (showTaskLink && ev.task_id
        ? ' · <button type="button" class="task-link mono" data-jump-task="' + esc(ev.task_id) + '">' + esc(ev.task_id) + "</button>"
        : "") +
      "</div>" + badgeHtml + "</div>" +
      (hasOverlap ? overlapHtml : ev.detail ? '<div class="stream-detail">' + esc(ev.detail) + "</div>" : "") +
      "</div></div>"
    );
  }

  function syncTimelineControlState(visibleTaskKeys = []) {
    const isTaskView = state.activityView === "task";
    const viewSeg = document.getElementById("timeline-view-seg");
    const sortSeg = document.getElementById("timeline-task-sort-seg");
    const toggleAllBtn = document.getElementById("timeline-toggle-all-btn");

    if (viewSeg) {
      viewSeg.querySelectorAll("button").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-view") === state.activityView);
      });
    }
    if (sortSeg) {
      sortSeg.classList.toggle("hidden", !isTaskView);
      sortSeg.querySelectorAll("button").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-sort") === state.timelineTaskOrder);
      });
    }
    if (toggleAllBtn) {
      toggleAllBtn.classList.toggle("hidden", !isTaskView || !visibleTaskKeys.length);
      if (isTaskView && visibleTaskKeys.length) {
        const allCollapsed = visibleTaskKeys.every((k) => state.collapsedTaskStreams.includes(k));
        toggleAllBtn.textContent = allCollapsed ? "全部展开" : "全部收起";
      }
    }
  }

  function bindTimelineEvents() {
    if (els.timelineList.dataset.timelineBound === "1") return;
    els.timelineList.dataset.timelineBound = "1";

    els.timelineList.addEventListener("click", (e) => {
      const jumpBtn = e.target.closest("[data-jump-task]");
      if (jumpBtn) {
        jumpToTask(jumpBtn.getAttribute("data-jump-task"));
        return;
      }
      const overlapBtn = e.target.closest("[data-overlap-toggle]");
      if (overlapBtn) {
        const id = overlapBtn.getAttribute("data-overlap-toggle");
        if (state.expandedOverlaps.has(id)) state.expandedOverlaps.delete(id);
        else state.expandedOverlaps.add(id);
        renderTimeline(state.data?.events || []);
        return;
      }
      const dayBtn = e.target.closest("[data-day-toggle]");
      if (dayBtn) {
        const key = dayBtn.getAttribute("data-day-toggle");
        const i = state.collapsedDays.indexOf(key);
        if (i >= 0) state.collapsedDays.splice(i, 1);
        else state.collapsedDays.push(key);
        writeJson("concord.collapsedDays", state.collapsedDays);
        renderTimeline(state.data?.events || []);
        return;
      }
      const taskDayBtn = e.target.closest("[data-task-day-toggle]");
      if (taskDayBtn) {
        const key = taskDayBtn.getAttribute("data-task-day-toggle");
        const i = state.collapsedTaskDays.indexOf(key);
        if (i >= 0) state.collapsedTaskDays.splice(i, 1);
        else state.collapsedTaskDays.push(key);
        writeJson("concord.collapsedTaskDays", state.collapsedTaskDays);
        renderTimeline(state.data?.events || []);
        return;
      }
      const taskBtn = e.target.closest("[data-task-group-toggle]");
      if (taskBtn) {
        const key = taskBtn.getAttribute("data-task-group-toggle");
        const i = state.collapsedTaskStreams.indexOf(key);
        if (i >= 0) state.collapsedTaskStreams.splice(i, 1);
        else state.collapsedTaskStreams.push(key);
        writeJson("concord.collapsedTaskStreams", state.collapsedTaskStreams);
        renderTimeline(state.data?.events || []);
      }
    });
  }

  function buildTaskTimelineGroups(allEvents, filteredEvents) {
    const tasks = state.data?.tasks || [];
    const taskById = new Map(tasks.map((t) => [t.task_id, t]));
    const earliestEventIso = new Map();
    for (const ev of allEvents) {
      if (!ev.task_id || !ev.created_at) continue;
      const prev = earliestEventIso.get(ev.task_id);
      if (!prev || new Date(ev.created_at).getTime() < new Date(prev).getTime()) {
        earliestEventIso.set(ev.task_id, ev.created_at);
      }
    }

    const groupMap = new Map();
    for (const ev of filteredEvents) {
      const key = ev.task_id || "__unassigned__";
      let grp = groupMap.get(key);
      if (!grp) {
        const task = ev.task_id ? taskById.get(ev.task_id) || null : null;
        const startIso = task?.created_at || earliestEventIso.get(key) || ev.created_at || "";
        const parsedMs = startIso ? new Date(startIso).getTime() : NaN;
        grp = {
          key,
          task,
          startIso,
          startMs: Number.isNaN(parsedMs) ? 0 : parsedMs,
          items: [],
        };
        groupMap.set(key, grp);
      }
      grp.items.push(ev);
    }

    const groups = [...groupMap.values()];
    for (const g of groups) {
      // 单任务内部按正序展示生命周期（认领 → 更新 → 交接 → 收尾）
      g.items.sort((a, b) => {
        const ta = new Date(a.created_at || 0).getTime();
        const tb = new Date(b.created_at || 0).getTime();
        if (ta !== tb) return ta - tb;
        return (Number(a.id) || 0) - (Number(b.id) || 0);
      });
    }

    groups.sort((a, b) => {
      if (a.key === "__unassigned__" && b.key !== "__unassigned__") return 1;
      if (b.key === "__unassigned__" && a.key !== "__unassigned__") return -1;
      if (a.startMs !== b.startMs) {
        return state.timelineTaskOrder === "asc" ? a.startMs - b.startMs : b.startMs - a.startMs;
      }
      return a.key.localeCompare(b.key);
    });

    return groups;
  }

  const TASK_DETAIL_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"' +
    ' stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="2" y="2.5" width="12" height="11" rx="2"/>' +
    '<path d="M10 2.5v11"/><path d="M4.5 6h3"/><path d="M4.5 9h3"/></svg>';

  function renderTimeline(events) {
    bindTimelineEvents();
    const taskById = new Map((state.data?.tasks || []).map((t) => [t.task_id, t]));
    const filtered = events.filter((ev) => {
      if (state.activityKind !== "all" && classifyEvent(ev) !== state.activityKind) return false;
      if (matchesFilter(ev)) return true;
      if (state.activityView === "task" && ev.task_id) {
        const t = taskById.get(ev.task_id);
        if (t && matchesFilter(t)) return true;
      }
      return false;
    });
    els.tabEventsCount.textContent = String(filtered.length);

    if (!filtered.length) {
      syncTimelineControlState([]);
      const emptyHtml = '<div class="empty">暂无符合条件的活动事件</div>';
      if (els.timelineList.dataset.lastHtml !== emptyHtml) {
        els.timelineList.dataset.lastHtml = emptyHtml;
        els.timelineList.innerHTML = emptyHtml;
      }
      return;
    }

    const actorMap = taskAgentMap();
    let nextHtml = "";

    if (state.activityView === "task") {
      const groups = buildTaskTimelineGroups(events, filtered);
      const visibleKeys = groups.map((g) => g.key);
      syncTimelineControlState(visibleKeys);

      const renderTaskGroupCard = (g) => {
        const collapsed = state.collapsedTaskStreams.includes(g.key);
        const t = g.task;
        const isUnassigned = g.key === "__unassigned__";
        const title = isUnassigned ? "未关联任务事件" : t?.title || g.key;
        const owner = t ? t.assigned_agent_id || t.agent_id || "" : actorMap.get(g.key) || "";
        const statusHtml = isUnassigned
          ? '<span class="status-pill is-other"><span class="status-dot"></span>未关联</span>'
          : t
          ? statusPillHtml(t.status)
          : '<span class="status-pill is-other"><span class="status-dot"></span>历史任务</span>';
        const startLabel = g.startIso ? "开始 " + fmtShort(g.startIso) : "开始时间未知";

        return (
          '<section class="stream-task-group' + (collapsed ? " is-collapsed" : "") + '" data-task-group="' + esc(g.key) + '">' +
          '<div class="stream-task-head-wrap">' +
          '<button type="button" class="stream-task-head is-toggle" data-task-group-toggle="' + esc(g.key) + '"' +
          ' aria-expanded="' + (collapsed ? "false" : "true") + '">' +
          '<span class="stream-task-head-left">' +
          GROUP_CHEVRON_SVG +
          statusHtml +
          '<span class="stream-task-title-wrap">' +
          '<span class="stream-task-title" title="' + esc(title) + '">' + esc(title) + "</span>" +
          '<span class="stream-task-sub">' +
          (isUnassigned ? "" : '<span class="stream-task-id mono" title="' + esc(g.key) + '">' + esc(g.key) + "</span>") +
          (owner
            ? '<span class="stream-task-owner" title="' + esc(owner) + '">' + agentIconHtml(owner) + "<span>" + esc(agentShortName(owner)) + "</span></span>"
            : "") +
          "</span></span></span>" +
          '<span class="stream-task-head-right">' +
          '<span class="stream-task-start mono" title="开始时间: ' + esc(fmtFull(g.startIso)) + '">' + esc(startLabel) + "</span>" +
          '<span class="count mono">' + g.items.length + " 条</span>" +
          "</span></button>" +
          (isUnassigned
            ? ""
            : '<button type="button" class="stream-task-open" data-jump-task="' + esc(g.key) + '" aria-label="查看任务详情" title="查看任务详情">' + TASK_DETAIL_ICON_SVG + "</button>") +
          "</div>" +
          (collapsed
            ? ""
            : '<div class="stream-task-items">' + g.items.map((ev) => renderStreamItem(ev, actorMap, { showTaskLink: false })).join("") + "</div>") +
          "</section>"
        );
      };

      const dayGroups = [];
      let curDay = null;
      for (const g of groups) {
        const dk = g.startIso ? localDayKey(g.startIso) || "unknown" : "unknown";
        if (!curDay || curDay.key !== dk) {
          curDay = {
            key: dk,
            label: g.startIso ? fmtDayLabel(g.startIso) || "未知日期" : "未知日期",
            tasks: [],
          };
          dayGroups.push(curDay);
        }
        curDay.tasks.push(g);
      }

      nextHtml = dayGroups
        .map((dg) => {
          const dayCollapsed = state.collapsedTaskDays.includes(dg.key);
          return (
            '<section class="stream-day-group' + (dayCollapsed ? " is-collapsed" : "") + '" data-task-day="' + esc(dg.key) + '">' +
            '<button type="button" class="stream-day is-toggle" data-task-day-toggle="' + esc(dg.key) + '"' +
            ' aria-expanded="' + (dayCollapsed ? "false" : "true") + '">' +
            '<span class="stream-day-left">' + GROUP_CHEVRON_SVG + "<span>" + esc(dg.label) + "</span></span>" +
            '<span class="stream-day-count">' + dg.tasks.length + " 个任务</span>" +
            "</button>" +
            (dayCollapsed
              ? ""
              : '<div class="stream-day-items">' + dg.tasks.map(renderTaskGroupCard).join("") + "</div>") +
            "</section>"
          );
        })
        .join("");
    } else {
      syncTimelineControlState([]);
      // 按本地日期分组，每组可独立收起 / 展开
      const groups = [];
      let current = null;
      for (const ev of filtered) {
        const dk = localDayKey(ev.created_at) || "unknown";
        if (!current || current.key !== dk) {
          current = { key: dk, label: fmtDayLabel(ev.created_at) || "未知日期", items: [] };
          groups.push(current);
        }
        current.items.push(ev);
      }

      nextHtml = groups
        .map((g) => {
          const collapsed = state.collapsedDays.includes(g.key);
          return (
            '<section class="stream-day-group' + (collapsed ? " is-collapsed" : "") + '" data-day="' + esc(g.key) + '">' +
            '<button type="button" class="stream-day is-toggle" data-day-toggle="' + esc(g.key) + '"' +
            ' aria-expanded="' + (collapsed ? "false" : "true") + '">' +
            '<span class="stream-day-left">' + GROUP_CHEVRON_SVG + "<span>" + esc(g.label) + "</span></span>" +
            '<span class="stream-day-count">' + g.items.length + " 条</span>" +
            "</button>" +
            (collapsed
              ? ""
              : '<div class="stream-day-items">' + g.items.map((ev) => renderStreamItem(ev, actorMap)).join("") + "</div>") +
            "</section>"
          );
        })
        .join("");
    }

    if (els.timelineList.dataset.lastHtml !== nextHtml) {
      els.timelineList.dataset.lastHtml = nextHtml;
      els.timelineList.innerHTML = nextHtml;
    }
  }

  // ---- 任务状态语义（轻量胶囊 + 筛选分组）----
  const TASK_STATUS_META = {
    active: { cls: "is-active", label: "进行中", group: "active" },
    in_progress: { cls: "is-active", label: "进行中", group: "active" },
    review_ready: { cls: "is-review", label: "待审查", group: "review" },
    handoff: { cls: "is-review", label: "待审查", group: "review" },
    completed: { cls: "is-done", label: "已完成", group: "done" },
    complete: { cls: "is-done", label: "已完成", group: "done" },
    done: { cls: "is-done", label: "已完成", group: "done" },
    closed: { cls: "is-done", label: "已关闭", group: "done" },
    blocked: { cls: "is-blocked", label: "阻塞", group: "other" },
  };

  function taskStatusMeta(status) {
    const s = String(status || "");
    return TASK_STATUS_META[s] || { cls: "is-other", label: s || "—", group: "other" };
  }

  function statusPillHtml(status) {
    const meta = taskStatusMeta(status);
    return '<span class="status-pill ' + meta.cls + '"><span class="status-dot"></span>' + esc(meta.label) + "</span>";
  }

  const GIT_BRANCH_SVG =
    '<svg class="branch-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor"' +
    ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/>' +
    '<path d="M6 8v8"/><path d="M18 10a4 4 0 0 1-4 4h-2a4 4 0 0 0-4 4"/></svg>';

  function branchPillHtml(branch) {
    if (!branch) return "";
    return (
      '<span class="task-branch" title="' + esc(branch) + '">' + GIT_BRANCH_SVG +
      "<span>" + esc(branch) + "</span></span>"
    );
  }

  const TASK_STATUS_PILLS = [
    ["all", "全部"],
    ["active", "进行中"],
    ["review", "待审查"],
    ["done", "已完成"],
  ];

  function renderTaskStatusPills(base) {
    const host = document.getElementById("task-status-filters");
    if (!host) return;
    const counts = { all: base.length, active: 0, review: 0, done: 0 };
    for (const t of base) {
      const g = taskStatusMeta(t.status).group;
      if (counts[g] != null) counts[g] += 1;
    }
    const nextPillsHtml = TASK_STATUS_PILLS.map(([key, label]) => {
      const on = state.taskStatusFilter === key;
      return (
        '<button type="button" class="pill' + (on ? " active" : "") + '" data-task-status="' + key + '"' +
        ' aria-pressed="' + (on ? "true" : "false") + '">' + label + " (" + counts[key] + ")</button>"
      );
    }).join("");
    if (host.dataset.lastHtml !== nextPillsHtml) {
      host.dataset.lastHtml = nextPillsHtml;
      host.innerHTML = nextPillsHtml;
      host.querySelectorAll("[data-task-status]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.taskStatusFilter = btn.getAttribute("data-task-status") || "all";
          renderTasks(state.data?.tasks || []);
        });
      });
    }
  }

  function renderTasks(tasks) {
    const base = tasks.filter(taskVisibleUnderFilters);
    renderTaskStatusPills(base);

    const filtered =
      state.taskStatusFilter === "all"
        ? base
        : base.filter((t) => taskStatusMeta(t.status).group === state.taskStatusFilter);

    els.tabTasksCount.textContent = String(filtered.length);

    if (!filtered.length) {
      const emptyTasksHtml = '<div class="empty">当前没有符合条件的任务</div>';
      if (els.tasksTableWrap.dataset.lastHtml !== emptyTasksHtml) {
        els.tasksTableWrap.dataset.lastHtml = emptyTasksHtml;
        els.tasksTableWrap.innerHTML = emptyTasksHtml;
      }
      if (!state.drawerOpen) renderTaskDetail(null);
      else renderTaskDetail(tasks.find((t) => t.task_id === state.selectedTaskId) || null);
      return;
    }

    if (!state.drawerOpen && (!state.selectedTaskId || !filtered.some((t) => t.task_id === state.selectedTaskId))) {
      state.selectedTaskId = filtered[0].task_id;
    }

    const nextTasksHtml = `
      <table>
        <thead>
          <tr>
            <th class="col-status">状态</th>
            <th>任务</th>
            <th class="col-owner">负责人</th>
            <th class="col-time">更新时间</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map((t) => {
              const sel = state.drawerOpen && t.task_id === state.selectedTaskId ? "selected" : "";
              const owner = t.assigned_agent_id || t.agent_id || "—";
              return `
                <tr class="task-row ${sel}" tabindex="0" data-task="${esc(t.task_id)}">
                  <td class="col-status">${statusPillHtml(t.status)}</td>
                  <td>
                    <div class="task-main-title" title="${esc(t.title)}">${esc(t.title)}</div>
                    <div class="task-main-meta">
                      <span class="task-id">${esc(t.task_id)}</span>
                      <span class="task-ver">v${esc(t.version)}</span>
                      ${branchPillHtml(t.branch)}
                    </div>
                  </td>
                  <td class="col-owner">
                    <span class="task-owner" title="${esc(owner)}">
                      <span class="task-owner-avatar">${agentIconHtml(owner)}</span>
                      <span class="task-owner-name">${esc(agentShortName(owner))}</span>
                    </span>
                  </td>
                  <td class="col-time">
                    <div class="task-time-cell">
                      <span class="task-rel-time" title="${esc(fmtFull(t.updated_at))}">${esc(fmtRelativeTime(t.updated_at))}</span>
                      <span class="task-row-chevron" aria-hidden="true">›</span>
                    </div>
                  </td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    `;

    if (els.tasksTableWrap.dataset.lastHtml !== nextTasksHtml) {
      els.tasksTableWrap.dataset.lastHtml = nextTasksHtml;
      els.tasksTableWrap.innerHTML = nextTasksHtml;

      els.tasksTableWrap.querySelectorAll(".task-row").forEach((row) => {
        const select = () => {
          state.selectedTaskId = row.getAttribute("data-task");
          openDrawer();
          renderTasks(tasks);
        };
        row.addEventListener("click", select);
        row.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            select();
          }
        });
      });
    }

    const selectedTask =
      tasks.find((t) => t.task_id === state.selectedTaskId) ||
      filtered.find((t) => t.task_id === state.selectedTaskId) ||
      null;
    renderTaskDetail(selectedTask);
  }

  function renderChips(items) {
    if (!items || !items.length) return '<span class="hint">无</span>';
    return `<div class="chip-list">${items.map((x) => `<span class="chip mono">${esc(x)}</span>`).join("")}</div>`;
  }

  function renderBullets(items) {
    if (!items || !items.length) return '<span class="hint">无</span>';
    return `<ul class="plain-list">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  }

  function renderTaskDetail(task) {
    if (!task) {
      els.detailTitle.textContent = "Task Context";
      els.detailSubtitle.textContent = "请选择任务";
      const emptyHtml = '<div class="empty">点击任务以查看声明文件、Handoff、测试与风险记录。</div>';
      if (els.taskDetail.dataset.lastHtml !== emptyHtml) {
        els.taskDetail.dataset.lastHtml = emptyHtml;
        els.taskDetail.innerHTML = emptyHtml;
      }
      return;
    }

    els.detailTitle.textContent = task.title;
    els.detailSubtitle.textContent = `${task.task_id} · v${task.version}`;

    const handoffsHtml = (task.handoffs || []).length
      ? task.handoffs
          .map(
            (h) => `
          <div class="handoff-box">
            <div class="handoff-head">
              <div>
                <span class="badge ${badgeClass(h.status)}">${esc(h.status)}</span>
                <span class="mono hint">${esc(h.from_agent_id || task.agent_id || "")}${h.to_agent_id ? ` → ${esc(h.to_agent_id)}` : ""}</span>
              </div>
              <span class="mono hint">${esc(fmtDateTime(h.created_at))}</span>
            </div>
            <div><div class="kv-label">变更摘要</div><div class="detail-summary md-body">${renderParagraphs(h.what_changed)}</div></div>
            <div><div class="kv-label">已改文件</div>${renderChips(h.changed_files)}</div>
            <div><div class="kv-label">已运行测试</div>${renderBullets(h.tests_run)}</div>
            <div><div class="kv-label">已知风险</div>${renderBullets(h.known_risks)}</div>
            ${(h.decisions || []).length ? `<div><div class="kv-label">关键决策</div>${renderBullets(h.decisions)}</div>` : ""}
            ${(h.guardrails_checked || []).length ? `<div><div class="kv-label">护栏核查</div>${renderChips(h.guardrails_checked)}</div>` : ""}
          </div>
        `
          )
          .join("")
      : '<div class="hint">暂无 Handoff 记录</div>';

    const updatesHtml = (task.updates || []).length
      ? `<ul class="plain-list">${task.updates
          .slice(0, 15)
          .map((u) => `<li><span class="mono hint">[${esc(fmtTime(u.created_at))}] ${esc(u.agent || "")} (${esc(u.kind)}):</span> ${esc(u.content)}</li>`)
          .join("")}</ul>`
      : '<span class="hint">无进度更新</span>';

    const nextHtml = `
      <div class="detail-grid">
        <div>
          <div class="kv-label">Agent / 负责人</div>
          <div class="kv-val mono">${esc(task.assigned_agent_id || task.agent_id || "—")}</div>
        </div>
        <div>
          <div class="kv-label">分支 / Worktree</div>
          <div class="kv-val mono">${esc(task.branch || "—")}${task.worktree ? ` (${esc(task.worktree)})` : ""}</div>
        </div>
        <div>
          <div class="kv-label">创建时间 / 更新时间</div>
          <div class="kv-val mono">${esc(fmtDateTime(task.created_at))} → ${esc(fmtDateTime(task.updated_at))}</div>
        </div>
      </div>
      <div><div class="kv-label">声明范围（Expected Files）</div>${renderChips(task.expected_files)}</div>
      ${(task.modules || []).length ? `<div><div class="kv-label">模块（Modules）</div>${renderChips(task.modules)}</div>` : ""}
      <div><div class="kv-label">Handoffs / 交接记录</div>${handoffsHtml}</div>
      <div><div class="kv-label">进度更新（Updates）</div>${updatesHtml}</div>
    `;
    if (els.taskDetail.dataset.lastHtml !== nextHtml) {
      els.taskDetail.dataset.lastHtml = nextHtml;
      els.taskDetail.innerHTML = nextHtml;
    }
  }

  // 窄屏抽屉是全屏的，锁住背景滚动防止滚动穿透
  function isNarrowScreen() {
    return window.matchMedia("(max-width: 640px)").matches;
  }

  function syncBodyScrollLock() {
    document.body.style.overflow = state.drawerOpen && isNarrowScreen() ? "hidden" : "";
  }

  function applyDrawerState() {
    const drawer = document.getElementById("task-drawer");
    const backdrop = document.getElementById("drawer-backdrop");
    if (!drawer) return;
    drawer.classList.toggle("is-open", state.drawerOpen);
    drawer.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
    if (backdrop) {
      const showBackdrop = state.drawerOpen && state.activeTab !== "tasks";
      backdrop.classList.toggle("is-open", showBackdrop);
      backdrop.setAttribute("aria-hidden", showBackdrop ? "false" : "true");
    }
    syncBodyScrollLock();
  }

  function openDrawer() {
    state.drawerOpen = true;
    applyDrawerState();
  }

  function closeDrawer() {
    state.drawerOpen = false;
    applyDrawerState();
    // 关闭后立即取消选中行高亮，避免误以为详情仍展开
    if (state.data) renderTasks(state.data.tasks || []);
  }

  function initDrawer() {
    const closeBtn = document.getElementById("detail-close-btn");
    const backdrop = document.getElementById("drawer-backdrop");
    if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
    if (backdrop) backdrop.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.drawerOpen) closeDrawer();
    });
    // 视口变宽后抽屉不再是全屏，需解除背景锁
    window.addEventListener("resize", syncBodyScrollLock);
    applyDrawerState();
  }

  function render() {
    if (!state.data) return;
    const d = state.data;
    els.repoName.textContent = d.repo_name || "Concord";
    els.repoName.title = d.repo || "";
    els.repoPath.textContent = d.repo || "";
    els.updatedAt.textContent = fmtTime(d.generated_at);
    els.clearAgentBtn.classList.toggle("hidden", !state.selectedAgent);
    if (state.selectedAgent) {
      els.clearAgentBtn.textContent = `清除筛选: ${state.selectedAgent}`;
    }

    if (d.error) {
      els.errorBanner.textContent = d.error;
      els.errorBanner.classList.remove("hidden");
    } else {
      els.errorBanner.classList.add("hidden");
    }

    renderKpis(d);
    renderAgents(d.agents || []);
    refreshTooltipAfterRender();
    renderAlerts(d.alerts || {});
    renderMessages(d.messages || [], d.agents || []);
    renderTimeline(d.events || []);
    renderTasks(d.tasks || []);
  }

  let syncDepth = 0;
  let syncHideTimer = null;
  let syncDelayTimer = null;
  let fetchInFlight = false;
  let fetchQueued = false;
  let fetchManualQueued = false;

  function beginSyncFeedback(immediate) {
    syncDepth += 1;
    if (syncHideTimer) {
      clearTimeout(syncHideTimer);
      syncHideTimer = null;
    }
    if (immediate) {
      els.refreshBtn.classList.add("is-syncing");
    } else if (!syncDelayTimer && !els.refreshBtn.classList.contains("is-syncing")) {
      syncDelayTimer = setTimeout(() => {
        syncDelayTimer = null;
        if (syncDepth > 0) els.refreshBtn.classList.add("is-syncing");
      }, 180);
    }
  }

  function endSyncFeedback(startedAt, minMs) {
    syncDepth = Math.max(0, syncDepth - 1);
    if (syncDepth > 0) return;
    if (syncDelayTimer) {
      clearTimeout(syncDelayTimer);
      syncDelayTimer = null;
    }
    if (!els.refreshBtn.classList.contains("is-syncing")) return;
    const remain = Math.max(0, minMs - (Date.now() - startedAt));
    syncHideTimer = setTimeout(() => {
      syncHideTimer = null;
      if (syncDepth === 0) els.refreshBtn.classList.remove("is-syncing");
    }, remain);
  }

  async function fetchState(opts = {}) {
    const manual = Boolean(opts.manual);
    if (fetchInFlight) {
      fetchQueued = true;
      if (manual) fetchManualQueued = true;
      return;
    }
    fetchInFlight = true;
    const initial = !state.data;
    const startedAt = Date.now();
    beginSyncFeedback(manual || initial);
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      render();
    } catch (err) {
      els.errorBanner.textContent = `读取 Concord 状态失败: ${err.message}`;
      els.errorBanner.classList.remove("hidden");
    } finally {
      fetchInFlight = false;
      endSyncFeedback(startedAt, manual ? 520 : 0);
      if (fetchQueued) {
        const nextManual = fetchManualQueued;
        fetchQueued = false;
        fetchManualQueued = false;
        fetchState({ manual: nextManual, reactive: true });
      }
    }
  }

  function updateLiveIndicator() {
    if (!els.toggleLiveBtn || !els.liveLabel) return;
    const paused = !state.live;
    const fallback = state.live && state.streamMode === "fallback";
    els.toggleLiveBtn.setAttribute("aria-pressed", state.live ? "true" : "false");
    els.toggleLiveBtn.classList.toggle("is-paused", paused);
    els.toggleLiveBtn.classList.toggle("is-fallback", fallback);

    if (paused) {
      els.liveLabel.textContent = "已暂停";
      els.toggleLiveBtn.title = "实时同步已暂停，点击恢复";
    } else if (state.streamMode === "live") {
      els.liveLabel.textContent = "Live · 实时";
      els.toggleLiveBtn.title = "事件驱动实时同步（已连接 /api/stream）";
    } else if (state.streamMode === "fallback") {
      els.liveLabel.textContent = "Live · 15s";
      els.toggleLiveBtn.title = "实时流重连中，当前使用 15s 兜底轮询";
    } else {
      els.liveLabel.textContent = "Live · 连接中";
      els.toggleLiveBtn.title = "正在连接事件流 /api/stream";
    }
  }

  function stopFallbackPolling() {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function startFallbackPolling() {
    stopFallbackPolling();
    if (state.live) {
      state.timer = setInterval(() => fetchState({ reactive: true }), 15000);
    }
  }

  function disconnectStream() {
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    stopFallbackPolling();
  }

  function connectStream() {
    disconnectStream();
    if (!state.live) {
      state.streamMode = "paused";
      updateLiveIndicator();
      return;
    }
    if (typeof window.EventSource !== "function") {
      state.streamMode = "fallback";
      updateLiveIndicator();
      startFallbackPolling();
      return;
    }

    state.streamMode = "connecting";
    updateLiveIndicator();

    const es = new EventSource("/api/stream");
    state.eventSource = es;

    const markLive = () => {
      if (state.eventSource !== es || !state.live) return;
      const recovered = state.hadStreamError;
      state.hadStreamError = false;
      state.streamMode = "live";
      stopFallbackPolling();
      updateLiveIndicator();
      if (recovered) fetchState({ reactive: true });
    };

    es.onopen = markLive;
    es.addEventListener("ready", markLive);
    es.addEventListener("state_changed", () => {
      if (state.live) fetchState({ reactive: true });
    });
    es.addEventListener("heartbeat", () => {
      if (state.live && !document.hidden) fetchState({ reactive: true });
    });
    es.onerror = () => {
      if (state.eventSource !== es || !state.live) return;
      state.hadStreamError = true;
      state.streamMode = "fallback";
      updateLiveIndicator();
      startFallbackPolling();
    };
  }

  function setupPolling() {
    if (state.live) connectStream();
    else {
      disconnectStream();
      state.streamMode = "paused";
      updateLiveIndicator();
    }
  }

  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.getAttribute("data-tab")));
  });

  document.querySelectorAll("#activity-filters .pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.activityKind = pill.getAttribute("data-kind");
      document.querySelectorAll("#activity-filters .pill").forEach((p) => {
        p.classList.toggle("active", p === pill);
      });
      renderTimeline(state.data?.events || []);
    });
  });

  let filterDebounceTimer = null;
  els.filterInput.addEventListener("input", (e) => {
    state.filterText = e.target.value;
    if (filterDebounceTimer) clearTimeout(filterDebounceTimer);
    filterDebounceTimer = setTimeout(() => {
      filterDebounceTimer = null;
      render();
    }, 120);
  });

  els.clearAgentBtn.addEventListener("click", () => {
    state.selectedAgent = null;
    render();
  });

  els.clearPairBtn.addEventListener("click", () => {
    state.selectedPair = null;
    render();
  });

  els.toggleLiveBtn.addEventListener("click", () => {
    state.live = !state.live;
    const guide = els.interactionGraph.querySelector(".graph-guide");
    if (guide) guide.classList.toggle("is-paused", !state.live);
    setupPolling();
    if (state.live) fetchState({ reactive: true });
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.live) {
      fetchState({ reactive: true });
    }
  });

  window.addEventListener("beforeunload", disconnectStream);

  // 手动刷新：触发 Concord 共识加载动效并重新拉取
  els.refreshBtn.addEventListener("click", () => {
    fetchState({ manual: true });
  });

  // `/` 聚焦搜索框，`Esc` 清空或失焦
  function initSearchShortcut() {
    const input = els.filterInput;
    if (!input) return;
    document.addEventListener("keydown", (e) => {
      const t = e.target;
      const typing =
        t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        input.focus();
        if (typeof input.select === "function") input.select();
        return;
      }
      if (e.key === "Escape" && document.activeElement === input) {
        if (input.value) {
          input.value = "";
          state.filterText = "";
          render();
        } else {
          input.blur();
        }
      }
    });
  }

  function initGraphControls() {
    const winSeg = document.getElementById("graph-window-seg");
    const hopSeg = document.getElementById("graph-hop-seg");
    if (!winSeg || !hopSeg) return;

    winSeg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.graphWindow = btn.getAttribute("data-window");
        winSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
        render();
      });
    });

    hopSeg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.graphHop = Number(btn.getAttribute("data-hop")) || 1;
        hopSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
        render();
      });
    });
  }

  function initThreadSort() {
    const seg = document.getElementById("thread-order-seg");
    if (!seg) return;
    seg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.threadOrder = btn.getAttribute("data-order") === "desc" ? "desc" : "asc";
        seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
        render();
      });
    });
  }

  function initTimelineControls() {
    const viewSeg = document.getElementById("timeline-view-seg");
    const sortSeg = document.getElementById("timeline-task-sort-seg");
    const toggleAllBtn = document.getElementById("timeline-toggle-all-btn");

    if (state.activityView !== "task") state.activityView = "time";
    if (state.timelineTaskOrder !== "asc") state.timelineTaskOrder = "desc";

    if (viewSeg) {
      viewSeg.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.activityView = btn.getAttribute("data-view") === "task" ? "task" : "time";
          writeText("concord.activityView", state.activityView);
          renderTimeline(state.data?.events || []);
        });
      });
    }

    if (sortSeg) {
      sortSeg.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.timelineTaskOrder = btn.getAttribute("data-sort") === "asc" ? "asc" : "desc";
          writeText("concord.timelineTaskOrder", state.timelineTaskOrder);
          renderTimeline(state.data?.events || []);
        });
      });
    }

    if (toggleAllBtn) {
      toggleAllBtn.addEventListener("click", () => {
        const keys = [...els.timelineList.querySelectorAll("[data-task-group-toggle]")]
          .map((el) => el.getAttribute("data-task-group-toggle"))
          .filter(Boolean);
        if (!keys.length) return;
        const allCollapsed = keys.every((k) => state.collapsedTaskStreams.includes(k));
        if (allCollapsed) {
          const removeSet = new Set(keys);
          state.collapsedTaskStreams = state.collapsedTaskStreams.filter((k) => !removeSet.has(k));
        } else {
          const set = new Set(state.collapsedTaskStreams);
          keys.forEach((k) => set.add(k));
          state.collapsedTaskStreams = [...set];
        }
        writeJson("concord.collapsedTaskStreams", state.collapsedTaskStreams);
        renderTimeline(state.data?.events || []);
      });
    }

    syncTimelineControlState([]);
  }

  initTheme();
  initSidebar();
  initGraphControls();
  initGraphCanvas();
  initGraphCollapse();
  initAlertsCollapse();
  initGraphSummary();
  initThreadSort();
  initTimelineControls();
  initDrawer();
  initSearchShortcut();

  fetchState();
  setupPolling();
})();
