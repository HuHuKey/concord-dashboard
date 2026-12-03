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
    graphHint: document.getElementById("graph-hint"),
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

  // 品牌图标（lobe-icons，MIT）。只返回 CSS class，颜色由 currentColor 决定，
  // 因此图标会自动跟随所在 pill / 卡片的主题色。未知 agent 返回空串。
  const ICON_BY_PREFIX = {
    "codex:": "icon-codex",
    "antigravity:": "icon-antigravity",
    "deepseek:": "icon-deepseek",
    "codebuddy:": "icon-codebuddy",
    "qoder:": "icon-qoder",
  };

  function agentIconClass(agentId) {
    if (!agentId) return "";
    for (const [prefix, cls] of Object.entries(ICON_BY_PREFIX)) {
      if (agentId.startsWith(prefix)) return cls;
    }
    return "";
  }

  function agentIconHtml(agentId, extraClass = "") {
    const cls = agentIconClass(agentId);
    if (!cls) return "";
    return `<span class="agent-icon ${cls}${extraClass ? ` ${extraClass}` : ""}" aria-hidden="true"></span>`;
  }

  // SVG 拓扑图里不能用 mask-image，改用 <image href> 直接引同一份 SVG 文件。
  function agentIconSlug(agentId) {
    const cls = agentIconClass(agentId);
    return cls ? cls.replace(/^icon-/, "") : "";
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
      <button type="button" class="kpi-card" data-jump="tasks">
        <span class="kpi-label">范围重叠告警</span>
        <span class="kpi-value" style="color:${overlaps ? "var(--warn)" : "var(--ok)"}">${overlaps}</span>
        <span class="kpi-sub">${overlaps ? "存在同文件并发认领" : "当前无文件冲突"}</span>
      </button>
    `;

    els.kpiStrip.querySelectorAll(".kpi-card").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.getAttribute("data-jump")));
    });
  }

  function renderAgents(agents) {
    const filtered = agents.filter(matchesFilter);
    els.agentsCount.textContent = String(filtered.length);
    if (!filtered.length) {
      els.agentsList.innerHTML = '<div class="empty">暂无匹配的 Agent</div>';
      return;
    }
    els.agentsList.innerHTML = filtered
      .map((a) => {
        const dotClass = a.reachable ? "dot-live" : a.liveness === "live" ? "dot-idle" : "dot-off";
        const selected = state.selectedAgent === a.agent_id ? "selected" : "";
        const branchOrDir = a.branch || a.worktree || a.cwd || "";
        return `
          <button type="button" class="agent-card ${selected}" data-agent="${esc(a.agent_id)}">
            <div class="agent-top">
              <span class="agent-id-wrap">
                <span class="dot ${dotClass}" title="${a.reachable ? "可实时唤醒" : "离线/待机"}"></span>
                ${agentIconHtml(a.agent_id, "agent-icon-lg")}
                <span class="agent-id mono">${esc(a.agent_id)}</span>
              </span>
              <span class="mono hint">${esc(fmtAge(a.heartbeat_age_seconds))}</span>
            </div>
            ${branchOrDir ? `<div class="agent-meta mono">${esc(branchOrDir)}</div>` : ""}
            ${a.summary ? `<div class="agent-summary">${esc(a.summary)}</div>` : ""}
          </button>
        `;
      })
      .join("");

    els.agentsList.querySelectorAll(".agent-card").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-agent");
        state.selectedAgent = state.selectedAgent === id ? null : id;
        state.selectedPair = null;
        render();
      });
    });
  }

  function renderAlerts(alerts) {
    const overlaps = alerts?.overlaps || [];
    const failed = alerts?.failed_messages || [];
    const total = overlaps.length + failed.length;
    els.alertsCount.textContent = String(total);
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

  function renderInteractionGraph(messages, agents) {
    const pairCounts = new Map();
    const participants = new Set();
    for (const m of messages) {
      participants.add(m.sender_agent_id);
      participants.add(m.recipient_agent_id);
      const key = `${m.sender_agent_id}→${m.recipient_agent_id}`;
      pairCounts.set(key, (pairCounts.get(key) || 0) + 1);
    }

    const nodes = Array.from(participants);
    if (!nodes.length) {
      els.interactionGraph.innerHTML = '<div class="empty">暂无 Agent 间消息交互，发一条消息后这里会自动生成拓扑图。</div>';
      return;
    }

    const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));
    const width = 760;
    const height = Math.max(190, 90 + nodes.length * 42);
    const cx = width / 2;
    const cy = height / 2;
    const rx = Math.min(260, width * 0.34);
    const ry = Math.max(55, height * 0.34);

    const pos = new Map();
    nodes.forEach((id, idx) => {
      const angle = (2 * Math.PI * idx) / nodes.length - Math.PI / 2;
      const x = nodes.length === 1 ? cx : cx + rx * Math.cos(angle);
      const y = nodes.length === 1 ? cy : cy + ry * Math.sin(angle);
      pos.set(id, { x, y });
    });

    const edgesSvg = [];
    for (const [key, count] of pairCounts.entries()) {
      const [from, to] = key.split("→");
      const p1 = pos.get(from);
      const p2 = pos.get(to);
      if (!p1 || !p2) continue;
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const curveOffset = pairCounts.has(`${to}→${from}`) ? 26 : 12;
      const mx = (p1.x + p2.x) / 2 + nx * curveOffset;
      const my = (p1.y + p2.y) / 2 + ny * curveOffset;
      const isSelected = state.selectedPair === key;
      const dimmed = state.selectedPair && !isSelected ? 0.25 : 0.85;
      const strokeW = Math.min(3.5, 1.3 + count * 0.35);

      edgesSvg.push(`
        <g class="graph-edge ${isSelected ? "selected" : ""}" data-pair="${esc(key)}" style="opacity:${dimmed}">
          <path d="M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}"
            fill="none" stroke="${isSelected ? "#1f5eff" : "#8c93a3"}" stroke-width="${strokeW}" marker-end="url(#arrow)" />
          <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="10" fill="#ffffff" stroke="#d4d1c7" />
          <text x="${mx.toFixed(1)}" y="${(my + 3.5).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#17191e">${count}</text>
        </g>
      `);
    }

    const nodesSvg = nodes.map((id) => {
      const { x, y } = pos.get(id);
      const info = agentMap.get(id);
      const live = info?.reachable || info?.liveness === "live";
      const label = shortAgent(id);
      const iconSlug = agentIconSlug(id);
      const boxW = Math.max(130, Math.min(230, label.length * 7.4 + 44));
      const selected = state.selectedAgent === id ? "selected" : "";
      const color = agentColor(id);

      return `
        <g class="graph-node ${selected}" data-agent="${esc(id)}" transform="translate(${(x - boxW / 2).toFixed(1)}, ${(y - 16).toFixed(1)})">
          <rect width="${boxW}" height="32" rx="6" fill="#ffffff" stroke="${selected ? "#1f5eff" : "#c9c5b8"}" stroke-width="${selected ? 2 : 1.2}" />
          <circle cx="13" cy="16" r="4.5" fill="${live ? "#15803d" : color}" />
          ${
            iconSlug
              ? `<image href="/icons/lobe/${iconSlug}.svg" x="22" y="10" width="12" height="12" />`
              : ""
          }
          <text x="${iconSlug ? 39 : 24}" y="20" font-size="11.5" font-family="ui-monospace, monospace" font-weight="600" fill="#17191e">${esc(label)}</text>
        </g>
      `;
    });

    els.interactionGraph.innerHTML = `
      <svg class="graph-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Agent 交互拓扑图">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="22" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#606673" />
          </marker>
        </defs>
        ${edgesSvg.join("")}
        ${nodesSvg.join("")}
      </svg>
    `;

    els.interactionGraph.querySelectorAll(".graph-node").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-agent");
        state.selectedAgent = state.selectedAgent === id ? null : id;
        state.selectedPair = null;
        render();
      });
    });

    els.interactionGraph.querySelectorAll(".graph-edge").forEach((el) => {
      el.addEventListener("click", () => {
        const pair = el.getAttribute("data-pair");
        state.selectedPair = state.selectedPair === pair ? null : pair;
        state.selectedAgent = null;
        render();
      });
    });
  }

  function renderMessages(messages, agents) {
    renderInteractionGraph(messages, agents);

    const msgById = new Map(messages.map((m) => [m.message_id, m]));
    const filtered = messages.filter((m) => {
      if (state.selectedPair) {
        if (`${m.sender_agent_id}→${m.recipient_agent_id}` !== state.selectedPair) return false;
      }
      if (state.selectedAgent) {
        if (m.sender_agent_id !== state.selectedAgent && m.recipient_agent_id !== state.selectedAgent) {
          return false;
        }
      }
      return matchesFilter(m);
    });

    els.tabMessagesCount.textContent = String(filtered.length);
    els.clearPairBtn.classList.toggle("hidden", !state.selectedPair);
    els.threadSubtitle.textContent = state.selectedPair
      ? `正在查看 ${state.selectedPair} 的消息`
      : state.selectedAgent
      ? `正在查看与 ${state.selectedAgent} 相关的消息`
      : "按时间倒序 · 自动关联回复引用";

    if (!filtered.length) {
      els.messagesList.innerHTML = '<div class="empty">暂无符合条件的消息记录</div>';
      return;
    }

    els.messagesList.innerHTML = filtered
      .map((m) => {
        const parent = m.reply_to_message_id ? msgById.get(m.reply_to_message_id) : null;
        const isLong = (m.content || "").length > 260 || (m.content || "").split("\n").length > 5;
        const expanded = state.expandedMsgs.has(m.message_id);
        return `
          <article class="msg-card">
            <div class="msg-card-head">
              <div class="msg-route">
                <span class="agent-pill mono ${agentClass(m.sender_agent_id)}">${agentIconHtml(m.sender_agent_id)}${esc(m.sender_agent_id)}</span>
                <span class="hint">→</span>
                <span class="agent-pill mono ${agentClass(m.recipient_agent_id)}">${agentIconHtml(m.recipient_agent_id)}${esc(m.recipient_agent_id)}</span>
                ${
                  m.task_id
                    ? `<button type="button" class="task-link mono" data-jump-task="${esc(m.task_id)}">${esc(m.task_id)}</button>`
                    : ""
                }
              </div>
              <div class="msg-meta">
                ${m.delivered_via ? `<span class="chip mono">via ${esc(m.delivered_via)}</span>` : ""}
                <span class="badge ${badgeClass(m.status)}">${esc(m.status)}</span>
                <span class="mono hint">${esc(fmtDateTime(m.created_at))}</span>
              </div>
            </div>
            ${
              parent
                ? `<div class="reply-quote">↩ 回复 <span class="mono">${esc(parent.sender_agent_id)}</span>：${esc(
                    (parent.content || "").slice(0, 110)
                  )}${(parent.content || "").length > 110 ? "…" : ""}</div>`
                : ""
            }
            <div class="msg-content ${isLong && !expanded ? "collapsed" : ""}">${esc(m.content)}</div>
            ${
              isLong
                ? `<button type="button" class="expand-btn" data-expand="${esc(m.message_id)}">${
                    expanded ? "收起全文" : "展开全文"
                  }</button>`
                : ""
            }
          </article>
        `;
      })
      .join("");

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

  fetchState();
  setupPolling();
})();
