(() => {
  const state = {
    data: null,
    selectedAgent: null,
    selectedPair: null,
    selectedTaskId: null,
    activeTab: "interactions",
    activityKind: "all",
    filterText: "",
    expandedMsgs: new Set(),
    live: true,
    timer: null,
    sidebarCollapsed: false,
    hoveredAgent: null,
    graphWindow: "24h",
    graphHop: 1,
    threadOrder: "asc",
    graphCollapsed: readFlag("concord.graphCollapsed"),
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

  // 跨筛选跳转：目标任务被当前筛选排除时先清掉冲突筛选，再切 tab、选中并打开抽屉
  function jumpToTask(taskId) {
    const tasks = state.data?.tasks || [];
    const target = tasks.find((t) => t.task_id === taskId);
    if (target && !taskVisibleUnderFilters(target)) {
      state.selectedAgent = null;
      state.selectedPair = null;
      state.filterText = "";
      if (els.filterInput) els.filterInput.value = "";
    }
    state.selectedTaskId = taskId;
    switchTab("tasks");
    openDrawer();
    render();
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

    els.kpiStrip.innerHTML = `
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

    els.kpiStrip.querySelectorAll(".kpi-card").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-jump")));
    });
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

  // 名称去掉平台前缀（头像已经表达平台），保留唯一标识
  function agentShortName(agentId) {
    if (!agentId) return "—";
    const idx = agentId.indexOf(":");
    return idx >= 0 ? agentId.slice(idx + 1) : agentId;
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

    return `
      <button type="button" class="${cls}" data-agent="${esc(agent.agent_id)}"
        aria-pressed="${selected ? "true" : "false"}"
        aria-label="${esc(agent.agent_id)}${online ? " · 在线" : " · 离线"}">
        <span class="agent-avatar ${agentAvatarClass(agent.agent_id)}">
          ${agentIconHtml(agent.agent_id)}
          <span class="agent-status ${online ? "is-online" : ""}"></span>
        </span>
        <span class="agent-body">
          <span class="agent-row1">
            <span class="agent-name" title="${esc(agent.agent_id)}">${esc(agentShortName(agent.agent_id))}</span>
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

  function renderAgentGroup(label, agents, opts = {}) {
    if (!agents.length) return "";
    const { collapsible = false, expanded = true } = opts;
    const head = collapsible
      ? `<button type="button" class="agent-group-head is-toggle" data-offline-toggle="1" aria-expanded="${expanded ? "true" : "false"}">
          <span class="group-toggle-left">${GROUP_CHEVRON_SVG}<span>${esc(label)}</span></span>
          <span class="group-num">${agents.length}</span>
        </button>`
      : `<div class="agent-group-head">
          <span>${esc(label)}</span>
          <span class="group-num">${agents.length}</span>
        </div>`;
    return `
      <div class="agent-group${collapsible ? " is-collapsible" : ""}">
        ${head}
        ${collapsible && !expanded ? "" : agents.map(renderAgentCard).join("")}
      </div>
    `;
  }

  // 只有内容真的溢出时才显示底部渐隐，避免遮住「离线」折叠按钮
  function syncAgentsScrollHint() {
    const el = document.getElementById("agents-scroll");
    if (!el) return;
    el.classList.toggle("has-overflow", el.scrollHeight > el.clientHeight + 1);
  }

  function renderAgents(agents) {
    const filtered = agents.filter(matchesFilter);
    els.agentsCount.textContent = String(filtered.length);
    if (!filtered.length) {
      els.agentsList.innerHTML = '<div class="empty">暂无匹配的 Agent</div>';
      return;
    }

    const online = filtered.filter(isOnline);
    const offline = filtered.filter((a) => !isOnline(a));

    els.agentsList.innerHTML = [
      renderAgentGroup("在线", online),
      renderAgentGroup("离线", offline, { collapsible: true, expanded: state.offlineExpanded }),
    ].join("");

    const offlineToggle = els.agentsList.querySelector("[data-offline-toggle]");
    if (offlineToggle) {
      offlineToggle.addEventListener("click", () => {
        state.offlineExpanded = !state.offlineExpanded;
        renderAgents(agents);
      });
    }

    els.agentsList.querySelectorAll(".agent-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-agent");
        state.selectedAgent = state.selectedAgent === id ? null : id;
        state.selectedPair = null;
        render();
      });
    });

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
    el.innerHTML = `
      <div class="tt-name">${esc(agent.agent_id)}</div>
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

  // task_id 与 agent_id 后缀相同时不再重复括号内容，避免 Alerts 卡片折成多行
  function shortOwnerLabel(t) {
    const taskId = String(t.task_id || "");
    const agentId = String(t.agent_id || "");
    const idx = agentId.indexOf(":");
    const suffix = idx >= 0 ? agentId.slice(idx + 1) : agentId;
    if (suffix && suffix === taskId) return taskId;
    return `${taskId} (${agentId})`;
  }

  function renderAlerts(alerts) {
    const overlaps = alerts?.overlaps || [];
    const failed = alerts?.failed_messages || [];
    const total = overlaps.length + failed.length;
    els.alertsCount.textContent = String(total);
    const railBadge = document.getElementById("alerts-rail-badge");
    if (railBadge) {
      railBadge.textContent = String(total);
      railBadge.classList.toggle("is-zero", total === 0);
    }
    if (!total) {
      els.alertsList.innerHTML = '<div class="empty">无文件冲突或投递失败告警</div>';
      return;
    }
    const items = [];
    for (const o of overlaps) {
      const owners = o.tasks.map((t) => shortOwnerLabel(t)).join(" vs ");
      const fullOwners = o.tasks.map((t) => `${t.task_id} (${t.agent_id})`).join(" vs ");
      items.push(`
        <div class="alert-item alert-warn">
          <div><strong>文件重叠</strong> <span class="mono">${esc(o.path)}</span></div>
          <div class="hint mono" title="${esc(fullOwners)}">${esc(owners)}</div>
        </div>
      `);
    }
    for (const m of failed) {
      items.push(`
        <div class="alert-item alert-danger">
          <div><strong>消息失败</strong> <span class="mono">${esc(m.sender_agent_id)} → ${esc(m.recipient_agent_id)}</span></div>
          <div class="hint">${esc(m.error_detail || m.error_code || "unknown error")}</div>
        </div>
      `);
    }
    els.alertsList.innerHTML = items.join("");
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

    els.interactionGraph.innerHTML = `
      <div class="graph-guide">
        <div class="graph-guide-text">
          <div class="graph-guide-title">尚未选择 Agent</div>
          <div class="graph-guide-hint">请在左侧选择一个 Agent，查看以它为中心的局部协作拓扑</div>
        </div>
        ${
          top.length
            ? `<div class="graph-guide-chips">${top
                .map(([id]) => {
                  const info = agentMap.get(id);
                  const online = info ? isOnline(info) : false;
                  return `<button type="button" class="graph-guide-chip" data-agent="${esc(id)}">
                    ${agentIconHtml(id)}
                    <span class="dot ${online ? "is-online" : ""}"></span>
                    <span>${esc(agentShortName(id))}</span>
                  </button>`;
                })
                .join("")}</div>`
            : ""
        }
      </div>
    `;

    els.interactionGraph.querySelectorAll(".graph-guide-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedAgent = btn.getAttribute("data-agent");
        state.selectedPair = null;
        render();
      });
    });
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
    if (state.selectedAgent) {
      el.innerHTML = "<span>当前：<strong>" + esc(agentShortName(state.selectedAgent)) + "</strong></span>";
      return;
    }
    const recent = new Map();
    for (const m of messages) {
      for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
        if (!id) continue;
        const ts = new Date(m.created_at || 0).getTime() || 0;
        recent.set(id, Math.max(recent.get(id) ?? 0, ts));
      }
    }
    const top = [...recent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (!top.length) {
      el.innerHTML = "<span>未选择 Agent</span>";
      return;
    }
    el.innerHTML = top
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
      els.interactionGraph.innerHTML =
        '<div class="graph-empty">该 Agent 在当前时间窗口内暂无跨端交互，试试切换到「全部」窗口。</div>';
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
          ' stroke="' + (isSelfPair ? "#4f46e5" : "#cbd5e1") + '"' +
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
        const accent = isCenter ? "#4f46e5" : "#cbd5e1";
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
            ? '<rect x="-4" y="-4" width="224" height="72" rx="15" fill="none"' +
              ' stroke="rgba(79, 70, 229, 0.14)" stroke-width="4" />'
            : "") +
          '<rect width="216" height="64" rx="12" fill="#ffffff" stroke="' + (isCenter ? "#4f46e5" : "#e2e8f0") + '"' +
          ' stroke-width="' + (isCenter ? 1.5 : 1) + '" filter="url(#node-shadow)" />' +
          '<rect x="14" y="15" width="34" height="34" rx="9" fill="#f1f5f9" />' +
          (iconSlug
            ? '<image href="/icons/lobe/' + iconSlug + '-color.svg" x="21" y="22" width="20" height="20" />'
            : "") +
          '<circle cx="46" cy="47" r="4.5" fill="' + (live ? "#10b981" : "#cbd5e1") + '"' +
          ' stroke="#ffffff" stroke-width="2" />' +
          '<text x="58" y="29" font-family="var(--font-sans)" font-size="13" font-weight="600" fill="#0f172a">' +
          esc(label) + "</text>" +
          '<text x="58" y="47" font-family="var(--font-sans)" font-size="11" fill="#64748b">' + esc(sub) + "</text>" +
          '<circle class="graph-handle" cx="0" cy="32" r="4" fill="#ffffff" stroke="' + accent + '" stroke-width="1.5" />' +
          '<circle class="graph-handle" cx="216" cy="32" r="4" fill="#ffffff" stroke="' + accent + '" stroke-width="1.5" />' +
          "</g>"
        );
      })
      .join("");

    els.interactionGraph.innerHTML =
      '<svg class="graph-svg" width="100%" height="100%" role="img" aria-label="以 ' +
      esc(agentShortName(center)) + ' 为中心的协作拓扑">' +
      "<defs>" +
      '<filter id="node-shadow" x="-20%" y="-20%" width="140%" height="150%">' +
      '<feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#0f172a" flood-opacity="0.06" />' +
      "</filter>" +
      '<marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
      ' orient="auto-start-reverse">' +
      '<path d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke="#cbd5e1" stroke-width="1.6"' +
      ' stroke-linecap="round" stroke-linejoin="round" /></marker>' +
      '<marker id="graph-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
      ' orient="auto-start-reverse">' +
      '<path d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke="#4f46e5" stroke-width="1.8"' +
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
      els.messagesList.innerHTML = '<div class="empty">暂无符合条件的消息记录</div>';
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

    els.messagesList.innerHTML = blocks.join("");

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

  // 段落化：空行分段，段间距交给 CSS（8px）
  function renderParagraphs(text) {
    const raw = String(text ?? "");
    if (!raw.trim()) return '<span class="hint">无</span>';
    return raw
      .split(/\n{2,}/)
      .map((block) => "<p>" + inlineCode(block).replace(/\n/g, "<br />") + "</p>")
      .join("");
  }

  // 行内代码 / 路径转成等宽浅灰徽章
  function inlineCode(text) {
    return esc(text).replace(
      /([A-Za-z0-9_\-.]+(?:\/[A-Za-z0-9_\-.]+)+|[A-Za-z0-9_\-]+\.(?:py|md|sh|json|toml|yaml|yml|js|ts|txt))/g,
      (m) => `<span class="code-badge">${m}</span>`
    );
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
              ? `<div class="chat-quote">${esc((parent.content || "").slice(0, 140))}${
                  (parent.content || "").length > 140 ? "…" : ""
                }</div>`
              : ""
          }
          <div class="chat-content ${isLong && !expanded ? "collapsed" : ""}">${renderParagraphs(raw)}</div>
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

  function renderStreamItem(ev, actorMap) {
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

    return (
      '<div class="stream-item">' +
      '<div class="stream-time mono" title="' + esc(fmtFull(ev.created_at)) + '">' +
      esc(fmtRelativeTime(ev.created_at)) + "</div>" +
      '<div class="stream-rail"><span class="stream-node ' + nodeClass + '"></span><span class="stream-line"></span></div>' +
      '<div class="stream-card">' +
      '<div class="stream-card-head"><div>' +
      (actor
        ? '<span class="stream-actor" title="' + esc(actor) + '">' + agentIconHtml(actor) + esc(agentShortName(actor)) + "</span>"
        : "") +
      "<strong>" + esc(toolLabel(ev.tool)) + "</strong>" +
      '<span class="mono hint">(' + esc(ev.tool) + ")</span>" +
      (ev.task_id
        ? ' · <button type="button" class="task-link mono" data-jump-task="' + esc(ev.task_id) + '">' + esc(ev.task_id) + "</button>"
        : "") +
      "</div>" + badgeHtml + "</div>" +
      (hasOverlap ? overlapHtml : ev.detail ? '<div class="hint">' + esc(ev.detail) + "</div>" : "") +
      "</div></div>"
    );
  }

  function renderTimeline(events) {
    const filtered = events.filter((ev) => {
      if (state.activityKind !== "all" && classifyEvent(ev) !== state.activityKind) return false;
      return matchesFilter(ev);
    });
    els.tabEventsCount.textContent = String(filtered.length);

    if (!filtered.length) {
      els.timelineList.innerHTML = '<div class="empty">暂无符合条件的活动事件</div>';
      return;
    }

    const actorMap = taskAgentMap();
    const blocks = [];
    let prevDay = null;
    for (const ev of filtered) {
      const dk = localDayKey(ev.created_at);
      if (dk && dk !== prevDay) {
        blocks.push('<div class="stream-day">' + esc(fmtDayLabel(ev.created_at)) + "</div>");
        prevDay = dk;
      }
      blocks.push(renderStreamItem(ev, actorMap));
    }
    els.timelineList.innerHTML = blocks.join("");

    els.timelineList.querySelectorAll("[data-jump-task]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToTask(btn.getAttribute("data-jump-task")));
    });
    els.timelineList.querySelectorAll("[data-overlap-toggle]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-overlap-toggle");
        if (state.expandedOverlaps.has(id)) state.expandedOverlaps.delete(id);
        else state.expandedOverlaps.add(id);
        renderTimeline(state.data?.events || []);
      });
    });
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
    host.innerHTML = TASK_STATUS_PILLS.map(([key, label]) => {
      const on = state.taskStatusFilter === key;
      return (
        '<button type="button" class="pill' + (on ? " active" : "") + '" data-task-status="' + key + '"' +
        ' aria-pressed="' + (on ? "true" : "false") + '">' + label + " (" + counts[key] + ")</button>"
      );
    }).join("");
    host.querySelectorAll("[data-task-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.taskStatusFilter = btn.getAttribute("data-task-status") || "all";
        renderTasks(state.data?.tasks || []);
      });
    });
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
      els.tasksTableWrap.innerHTML = '<div class="empty">当前没有符合条件的任务</div>';
      renderTaskDetail(null);
      return;
    }

    if (!state.selectedTaskId || !filtered.some((t) => t.task_id === state.selectedTaskId)) {
      state.selectedTaskId = filtered[0].task_id;
    }

    els.tasksTableWrap.innerHTML = `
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

    const selectedTask = filtered.find((t) => t.task_id === state.selectedTaskId) || null;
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
      els.detailSubtitle.textContent = "请选择上方任务";
      els.taskDetail.innerHTML = '<div class="empty">点击任务行以查看声明文件、Handoff、测试与风险记录。</div>';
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
            <div><div class="kv-label">变更摘要</div><div class="detail-summary">${renderParagraphs(h.what_changed)}</div></div>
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

    els.taskDetail.innerHTML = `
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
    if (!drawer) return;
    drawer.classList.toggle("is-open", state.drawerOpen);
    drawer.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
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
    if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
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

  async function fetchState() {
    try {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();
      render();
    } catch (err) {
      els.errorBanner.textContent = `读取 Concord 状态失败: ${err.message}`;
      els.errorBanner.classList.remove("hidden");
    }
  }

  function setupPolling() {
    if (state.timer) clearInterval(state.timer);
    if (state.live) state.timer = setInterval(fetchState, 3000);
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

  els.filterInput.addEventListener("input", (e) => {
    state.filterText = e.target.value;
    render();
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
    els.toggleLiveBtn.setAttribute("aria-pressed", state.live ? "true" : "false");
    els.toggleLiveBtn.classList.toggle("is-paused", !state.live);
    els.liveLabel.textContent = state.live ? "Live · 3s" : "已暂停";
    setupPolling();
  });

  // 手动刷新：图标转一圈后重新拉取
  els.refreshBtn.addEventListener("click", () => {
    els.refreshBtn.classList.remove("is-spinning");
    void els.refreshBtn.offsetWidth; // 强制回流以重启动画
    els.refreshBtn.classList.add("is-spinning");
    fetchState();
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

  initSidebar();
  initGraphControls();
  initGraphCanvas();
  initGraphCollapse();
  initGraphSummary();
  initThreadSort();
  initDrawer();
  initSearchShortcut();

  fetchState();
  setupPolling();
})();
