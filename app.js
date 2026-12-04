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
    document.querySelectorAll(".tab").forEach((t) => {
      const active = t.getAttribute("data-tab") === name;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `view-${name}`);
    });
  }

  function jumpToTask(taskId) {
    state.selectedTaskId = taskId;
    switchTab("tasks");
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
        <span class="kpi-value" style="color:${overlaps ? "var(--warn)" : "var(--ok)"}">${overlaps}</span>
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
            <span class="agent-name">${esc(agentShortName(agent.agent_id))}</span>
            <span class="agent-time">${esc(age)}</span>
          </span>
          <span class="agent-row2 ${task.idle ? "is-idle" : ""}">${esc(task.text)}</span>
          ${
            branch
              ? `<span class="agent-row3"><span class="agent-branch">⎇ ${esc(branch)}</span></span>`
              : ""
          }
        </span>
      </button>
    `;
  }

  function renderAgentGroup(label, agents) {
    if (!agents.length) return "";
    return `
      <div class="agent-group">
        <div class="agent-group-head">
          <span>${esc(label)}</span>
          <span class="group-num">${agents.length}</span>
        </div>
        ${agents.map(renderAgentCard).join("")}
      </div>
    `;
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
      renderAgentGroup("离线", offline),
    ].join("");

    els.agentsList.querySelectorAll(".agent-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-agent");
        state.selectedAgent = state.selectedAgent === id ? null : id;
        state.selectedPair = null;
        render();
      });
    });

    attachAgentTooltips();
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
      const owners = o.tasks.map((t) => `${t.task_id} (${t.agent_id})`).join(" vs ");
      items.push(`
        <div class="alert-item alert-warn">
          <div><strong>文件重叠</strong> <span class="mono">${esc(o.path)}</span></div>
          <div class="hint mono">${esc(owners)}</div>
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

  function renderInteractionGraph(messages, agents) {
    const center = state.selectedAgent;
    if (!center) {
      renderGraphGuide(agents, messages);
      return;
    }

    const ego = computeEgoGraph(messages, center);
    const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));

    if (ego.hop1.length === 0) {
      els.interactionGraph.innerHTML =
        '<div class="graph-empty">该 Agent 在当前时间窗口内暂无跨端交互，试试切换到「全部」窗口。</div>';
      return;
    }

    const width = 760;
    const r1 = 150;
    const r2 = 268;
    // 高度随跳数收缩：1 跳只用内环，2 跳才需要外环空间；
    // 单邻居水平排布时画布压到最小，避免大片空白
    const ringMax = state.graphHop >= 2 ? r2 : r1;
    const height =
      ego.hop1.length === 1 && state.graphHop === 1
        ? 170
        : Math.max(400, Math.round(ringMax * 2 + 130));
    const cx = width / 2;
    const cy = height / 2;
    const pos = new Map();
    pos.set(center, { x: cx, y: cy, hop: 0 });

    // 单邻居时水平排列更自然；多邻居用径向环
    if (ego.hop1.length === 1) {
      const span = Math.min(240, r1);
      pos.set(ego.hop1[0], { x: cx + span, y: cy, hop: 1 });
      ego.hop2.forEach((id, i) => {
        const angle = (2 * Math.PI * i) / Math.max(1, ego.hop2.length) - Math.PI / 2 + Math.PI / Math.max(1, ego.hop2.length);
        pos.set(id, { x: cx + span + 130 * Math.cos(angle), y: cy + 130 * Math.sin(angle), hop: 2 });
      });
    } else {
      ego.hop1.forEach((id, i) => {
        const angle = (2 * Math.PI * i) / ego.hop1.length - Math.PI / 2;
        pos.set(id, { x: cx + r1 * Math.cos(angle), y: cy + r1 * Math.sin(angle), hop: 1 });
      });
      ego.hop2.forEach((id, i) => {
        const angle = (2 * Math.PI * i) / Math.max(1, ego.hop2.length) - Math.PI / 2 + Math.PI / Math.max(1, ego.hop2.length);
        pos.set(id, { x: cx + r2 * Math.cos(angle), y: cy + r2 * Math.sin(angle), hop: 2 });
      });
    }

    const edgeSvg = ego.edges
      .map((e) => {
        const p1 = pos.get(e.a);
        const p2 = pos.get(e.b);
        if (!p1 || !p2) return "";
        const isSelfPair = state.selectedPair === e.pair;
        const dimmed = state.selectedPair && !isSelfPair ? 0.3 : 1;
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2;
        const cxm = (mx + cx) / 2;
        const cym = (my + cy) / 2;
        const ctrlX = mx + (cxm - mx) * 0.18;
        const ctrlY = my + (cym - my) * 0.18;
        const pillW = e.count >= 10 ? 26 : 18;
        return `
          <g class="graph-edge ${isSelfPair ? "selected" : ""}" data-pair="${esc(e.pair)}" style="opacity:${dimmed}">
            <path d="M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}"
              fill="none" stroke="${isSelfPair ? "var(--accent)" : "#94a3b8"}" stroke-width="1.5" marker-end="url(#graph-arrow)" />
            <g class="graph-edge-count">
              <rect x="${(mx - pillW / 2).toFixed(1)}" y="${(my - 8).toFixed(1)}" width="${pillW}" height="16" rx="8" fill="#ffffff" stroke="rgba(15,23,42,0.1)" />
              <text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="10.5" font-weight="600" fill="#0f172a">${e.count}</text>
            </g>
          </g>
        `;
      })
      .join("");

    const nodeSvg = ego.nodes
      .map((id) => {
        const { x, y, hop } = pos.get(id);
        const info = agentMap.get(id);
        const live = info ? isOnline(info) : false;
        const isCenter = id === center;
        const label = agentShortName(id);
        const iconSlug = agentIconSlug(id);
        const nameW = label.length * 7.2 + 14;
        const boxW = Math.max(118, Math.min(220, 38 + nameW));
        const cls = [
          "graph-node",
          isCenter ? "is-center" : "",
          hop === 2 ? "is-hop2" : "",
          state.selectedPair && !isCenter ? "is-dim" : "",
        ]
          .filter(Boolean)
          .join(" ");

        return `
          <g class="${cls}" data-agent="${esc(id)}" transform="translate(${(x - boxW / 2).toFixed(1)}, ${(y - 19).toFixed(1)})">
            <rect width="${boxW}" height="38" rx="10" fill="#ffffff" stroke="${isCenter ? "#3b82f6" : "rgba(15,23,42,0.1)"}" stroke-width="${isCenter ? 2 : 1}" />
            <circle cx="15" cy="19" r="4" fill="${live ? "var(--status-online)" : "var(--status-offline)"}" />
            ${iconSlug ? `<image href="/icons/lobe/${iconSlug}-color.svg" x="24" y="10" width="18" height="18" />` : ""}
            <text x="46" y="24" font-family="var(--font-sans)" font-size="12" font-weight="600" fill="#0f172a">${esc(label)}</text>
            ${isCenter ? `<text x="${boxW / 2}" y="${38 + 12}" text-anchor="middle" font-family="var(--font-sans)" font-size="10.5" font-weight="600" fill="#3b82f6">中心</text>` : ""}
          </g>
        `;
      })
      .join("");

    els.interactionGraph.innerHTML = `
      <svg class="graph-svg" style="--graph-render-w:${width}px" viewBox="0 0 ${width} ${height}" role="img" aria-label="以 ${esc(agentShortName(center))} 为中心的协作拓扑">
        <defs>
          <marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#94a3b8" />
          </marker>
        </defs>
        ${edgeSvg}
        ${nodeSvg}
      </svg>
      ${
        ego.truncated
          ? `<div class="graph-truncated">同层邻居 ${ego.truncated} 个已按最近交互时间截断，仅展示 Top ${GRAPH_MAX_PER_LAYER}</div>`
          : ""
      }
    `;

    els.interactionGraph.querySelectorAll(".graph-node").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-agent");
        if (id === center) {
          state.selectedAgent = null;
          state.selectedPair = null;
        } else {
          const [p1, p2] = [center, id].sort();
          const pair = `${p1}⇄${p2}`;
          state.selectedPair = state.selectedPair === pair ? null : pair;
        }
        render();
      });
    });

    els.interactionGraph.querySelectorAll(".graph-edge").forEach((el) => {
      el.addEventListener("click", () => {
        const pair = el.getAttribute("data-pair");
        state.selectedPair = state.selectedPair === pair ? null : pair;
        render();
      });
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
          <div class="chat-content ${isLong && !expanded ? "collapsed" : ""}">${inlineCode(raw)}</div>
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

    els.timelineList.innerHTML = filtered
      .map((ev) => {
        const kind = classifyEvent(ev);
        const hasOverlap = (ev.detail || "").includes("overlap") && !String(ev.detail).startsWith("0 ");
        const nodeClass = hasOverlap ? "node-warn" : `node-${kind}`;
        return `
          <div class="stream-item">
            <div class="stream-time mono">${esc(fmtTime(ev.created_at))}</div>
            <div class="stream-rail">
              <span class="stream-node ${nodeClass}"></span>
              <span class="stream-line"></span>
            </div>
            <div class="stream-card">
              <div class="stream-card-head">
                <div>
                  <strong>${esc(toolLabel(ev.tool))}</strong>
                  <span class="mono hint">(${esc(ev.tool)})</span>
                  ${
                    ev.task_id
                      ? ` · <button type="button" class="task-link mono" data-jump-task="${esc(ev.task_id)}">${esc(ev.task_id)}</button>`
                      : ""
                  }
                </div>
                <span class="badge ${badgeClass(ev.status)}">${esc(ev.status)}</span>
              </div>
              ${ev.detail ? `<div class="${hasOverlap ? "alert-warn" : "hint"}">${esc(ev.detail)}</div>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    els.timelineList.querySelectorAll("[data-jump-task]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToTask(btn.getAttribute("data-jump-task")));
    });
  }

  function renderTasks(tasks) {
    const filtered = tasks.filter((t) => {
      if (state.selectedAgent) {
        const owners = [t.agent_id, t.assigned_agent_id, t.owner].filter(Boolean);
        if (!owners.includes(state.selectedAgent)) return false;
      }
      return matchesFilter(t);
    });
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
            <th>状态</th>
            <th>Task ID</th>
            <th>标题</th>
            <th>负责人</th>
            <th>分支</th>
            <th>更新时间</th>
          </tr>
        </thead>
        <tbody>
          ${filtered
            .map((t) => {
              const sel = t.task_id === state.selectedTaskId ? "selected" : "";
              const owner = t.assigned_agent_id || t.agent_id || "—";
              return `
                <tr class="task-row ${sel}" tabindex="0" data-task="${esc(t.task_id)}">
                  <td><span class="badge ${badgeClass(t.status)}">${esc(t.status)}</span></td>
                  <td class="mono">${esc(t.task_id)} <span class="hint">v${esc(t.version)}</span></td>
                  <td>${esc(t.title)}</td>
                  <td class="mono">${agentIconHtml(owner)}${esc(owner)}</td>
                  <td class="mono">${esc(t.branch || "—")}</td>
                  <td class="mono">${esc(fmtTime(t.updated_at))}</td>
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
            <div><div class="kv-label">变更摘要</div><div>${esc(h.what_changed)}</div></div>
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

  function render() {
    if (!state.data) return;
    const d = state.data;
    els.repoName.textContent = d.repo_name || "Concord";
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
    els.liveLabel.textContent = state.live ? "自动刷新 3s" : "已暂停";
    setupPolling();
  });

  els.refreshBtn.addEventListener("click", fetchState);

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
  initThreadSort();

  fetchState();
  setupPolling();
})();
