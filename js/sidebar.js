// Agents sidebar (DOM pooling, collapse, tooltips) and Alerts panel.
import { actions } from "./actions.js";
import { openConfirmModal, openSteerModal, postConsoleAction, showConsoleToast } from "./console-actions.js";
import { openAgentRulesDrawer } from "./rules-panel.js";
import { GROUP_CHEVRON_SVG, els, matchesFilter, readFlag, state, syncUrlParams, writeFlag, writeText } from "./state.js";
import {
  agentAvatarClass,
  agentBranch,
  agentIconHtml,
  agentShortId,
  agentShortName,
  agentTaskLine,
  createElementFromHtml,
  esc,
  fmtAge,
  fmtFull,
  fmtRelativeTime,
  isOnline,
} from "./utils.js";

const SIDEBAR_STORAGE_KEY = "concord.sidebar.collapsed";

function renderAgentCard(agent, opts = {}) {
  const online = isOnline(agent);
  const selected = state.selectedAgent === agent.agent_id;
  const isChild = Boolean(opts.isChild);
  const cls = [
    "agent-card",
    online ? "is-online" : "is-offline",
    agent.liveness === "archived" ? "is-archived" : "",
    isChild ? "is-child" : "",
    selected ? "is-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const task = agentTaskLine(agent);
  const branch = agentBranch(agent);
  const channelList = Array.isArray(agent.channel_ids) && agent.channel_ids.length
    ? agent.channel_ids
    : agent.channel_id
      ? [agent.channel_id]
      : [];
  const channelTags =
    state.selectedChannel === "all"
      ? channelList.filter((c) => c && c !== "general")
      : [];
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
          <span class="agent-name" data-name-key="${esc(nameKey)}" title="${esc(fullTitle)}">${isChild ? '<span class="agent-child-mark" aria-hidden="true">↳</span>' : ""}${esc(alias || shortId)}${
            alias ? ` <span class="agent-id-tag">${esc(shortId)}</span>` : ""
          }</span>
          <span class="agent-time">${esc(age)}</span>
        </span>
        <span class="agent-row2 ${task.idle ? "is-idle" : ""}" title="${esc(task.text)}">${esc(task.text)}</span>
        ${
          branch || channelTags.length
            ? `<span class="agent-row3">${
                channelTags.map((c) => `<span class="agent-channel-tag">#${esc(c)}</span>`).join("")
              }${branch ? `<span class="agent-branch" title="${esc(branch)}">⎇ ${esc(branch)}</span>` : ""}</span>`
            : ""
        }
        ${
          agent.liveness !== "archived"
            ? `<span class="agent-quick-actions">
                 <span role="button" tabindex="0" class="agent-qact is-rules" data-rules-agent="${esc(agent.agent_id)}" data-rules-alias="${esc(alias || shortId)}" title="配置该工位的持久化专属规则与角色模板">规则</span>
                 <span role="button" tabindex="0" class="agent-qact is-steer" data-steer-agent="${esc(agent.agent_id)}" data-steer-alias="${esc(alias || shortId)}" title="向该智能体发送 Prompt / Steer 纠偏指令">纠偏</span>
                 <span role="button" tabindex="0" class="agent-qact is-kick" data-kick-agent="${esc(agent.agent_id)}" data-kick-alias="${esc(alias || shortId)}" title="踢出并归档该失联/卡住会话">踢出</span>
               </span>`
            : ""
        }
      </span>
    </button>
  `;
}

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

function syncAgentCard(card, agent, opts = {}) {
  const online = isOnline(agent);
  const selected = state.selectedAgent === agent.agent_id;
  const isChild = Boolean(opts.isChild);
  const task = agentTaskLine(agent);
  const branch = agentBranch(agent);
  const channelList = Array.isArray(agent.channel_ids) && agent.channel_ids.length
    ? agent.channel_ids
    : agent.channel_id
      ? [agent.channel_id]
      : [];
  const channelTags =
    state.selectedChannel === "all"
      ? channelList.filter((c) => c && c !== "general")
      : [];
  const age = fmtAge(agent.heartbeat_age_seconds);
  const alias = (agent.alias || "").trim();
  const shortId = agentShortId(agent.agent_id);
  const fullTitle = alias ? `${alias} (${agent.agent_id})` : agent.agent_id;
  const label = `${fullTitle}${online ? " · 在线" : " · 离线"}`;

  card.classList.toggle("is-online", online);
  card.classList.toggle("is-offline", !online);
  card.classList.toggle("is-archived", agent.liveness === "archived");
  card.classList.toggle("is-child", isChild);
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
    const nameKey = JSON.stringify([alias, shortId, isChild]);
    if (nameEl.dataset.nameKey !== nameKey) {
      nameEl.dataset.nameKey = nameKey;
      nameEl.innerHTML = `${isChild ? '<span class="agent-child-mark" aria-hidden="true">↳</span>' : ""}${esc(alias || shortId)}${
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
    if (branch || channelTags.length) {
      const nextHtml = `${
        channelTags.map((c) => `<span class="agent-channel-tag">#${esc(c)}</span>`).join("")
      }${branch ? `<span class="agent-branch" title="${esc(branch)}">⎇ ${esc(branch)}</span>` : ""}`;
      if (!row3) {
        row3 = document.createElement("span");
        row3.className = "agent-row3";
        bodyEl.appendChild(row3);
      }
      if (row3.dataset.row3Key !== nextHtml) {
        row3.dataset.row3Key = nextHtml;
        row3.innerHTML = nextHtml;
      }
    } else if (row3) {
      row3.remove();
    }
    let qa = bodyEl.querySelector(".agent-quick-actions");
    if (agent.liveness !== "archived") {
      if (!qa) {
        qa = document.createElement("span");
        qa.className = "agent-quick-actions";
        qa.innerHTML =
          `<span role="button" tabindex="0" class="agent-qact is-rules" data-rules-agent="${esc(agent.agent_id)}" data-rules-alias="${esc(alias || shortId)}" title="配置该工位的持久化专属规则与角色模板">规则</span>` +
          `<span role="button" tabindex="0" class="agent-qact is-steer" data-steer-agent="${esc(agent.agent_id)}" data-steer-alias="${esc(alias || shortId)}" title="向该智能体发送 Prompt / Steer 纠偏指令">纠偏</span>` +
          `<span role="button" tabindex="0" class="agent-qact is-kick" data-kick-agent="${esc(agent.agent_id)}" data-kick-alias="${esc(alias || shortId)}" title="踢出并归档该失联/卡住会话">踢出</span>`;
        bodyEl.appendChild(qa);
      }
    } else if (qa) {
      qa.remove();
    }
  }
}

function orderWithParents(list) {
  const byId = new Set(list.map((a) => a.agent_id));
  const childrenByParent = new Map();
  const roots = [];
  for (const agent of list) {
    const pid = agent.parent_agent_id;
    if (pid && pid !== agent.agent_id && byId.has(pid)) {
      if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
      childrenByParent.get(pid).push(agent);
    } else {
      roots.push(agent);
    }
  }
  const ordered = [];
  for (const root of roots) {
    ordered.push({ agent: root, isChild: false });
    const kids = childrenByParent.get(root.agent_id) || [];
    for (const child of kids) {
      ordered.push({ agent: child, isChild: true });
    }
  }
  return ordered;
}

function syncAgentGroup(key, label, agents, cardPool, opts = {}) {
  const displayCount = opts.countOverride != null ? opts.countOverride : agents.length;
  let groupEl = els.agentsList.querySelector(`.agent-group[data-group="${key}"]`);
  if (!displayCount && !agents.length) {
    if (groupEl) groupEl.remove();
    return null;
  }

  const { collapsible = false, expanded = true, toggleKey = key } = opts;
  if (!groupEl) {
    groupEl = document.createElement("div");
    groupEl.className = `agent-group${collapsible ? " is-collapsible" : ""}`;
    groupEl.dataset.group = key;
    groupEl.innerHTML = collapsible
      ? `<button type="button" class="agent-group-head is-toggle" data-group-toggle="${esc(toggleKey)}" aria-expanded="${expanded ? "true" : "false"}">
          <span class="group-toggle-left">${GROUP_CHEVRON_SVG}<span>${esc(label)}</span></span>
          <span class="group-num">${displayCount}</span>
        </button>`
      : `<div class="agent-group-head">
          <span>${esc(label)}</span>
          <span class="group-num">${displayCount}</span>
        </div>`;
  } else {
    const numEl = groupEl.querySelector(".group-num");
    const countText = String(displayCount);
    if (numEl && numEl.textContent !== countText) numEl.textContent = countText;
    if (collapsible) {
      const toggleEl = groupEl.querySelector("[data-group-toggle]");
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

  const ordered = orderWithParents(agents);
  const desiredCards = ordered.map(({ agent, isChild }) => {
    let card = cardPool.get(agent.agent_id);
    if (card) {
      cardPool.delete(agent.agent_id);
      syncAgentCard(card, agent, { isChild });
    } else {
      card = createElementFromHtml(renderAgentCard(agent, { isChild }));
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
    const groupToggle = e.target.closest("[data-group-toggle]");
    if (groupToggle) {
      const kind = groupToggle.getAttribute("data-group-toggle");
      if (kind === "offline") {
        state.offlineExpanded = !state.offlineExpanded;
      } else if (kind === "ephemeral") {
        state.ephemeralExpanded = !state.ephemeralExpanded;
      } else if (kind === "archived") {
        state.archivedExpanded = !state.archivedExpanded;
        if (state.archivedExpanded && !state.includeArchived) {
          state.includeArchived = true;
          actions.fetchState?.({ reactive: true });
          return;
        }
      }
      if (state.data) renderAgents(state.data.agents || []);
      return;
    }
    const rulesBtn = e.target.closest("[data-rules-agent]");
    if (rulesBtn) {
      e.stopPropagation();
      const agentId = rulesBtn.getAttribute("data-rules-agent") || "";
      const alias = rulesBtn.getAttribute("data-rules-alias") || "";
      if (agentId) {
        openAgentRulesDrawer({ agentId, alias });
      }
      return;
    }
    const steerBtn = e.target.closest("[data-steer-agent]");
    if (steerBtn) {
      e.stopPropagation();
      const agentId = steerBtn.getAttribute("data-steer-agent") || "";
      const alias = steerBtn.getAttribute("data-steer-alias") || "";
      if (agentId) {
        openSteerModal({ agentId, alias });
      }
      return;
    }
    const kickBtn = e.target.closest("[data-kick-agent]");
    if (kickBtn) {
      e.stopPropagation();
      const agentId = kickBtn.getAttribute("data-kick-agent") || "";
      const alias = kickBtn.getAttribute("data-kick-alias") || agentId;
      if (agentId) {
        openConfirmModal({
          title: `踢出并归档会话`,
          subtitle: `${alias} (${agentId})`,
          description: "将该智能体标记为已离开并归档，同时断开其唤醒端点。历史消息与任务记录会完整保留。",
          confirmLabel: "确认踢出",
          danger: true,
          onConfirm: async () => {
            await postConsoleAction("/api/actions/agent/kick", { agent_id: agentId });
            if (state.selectedAgent === agentId) state.selectedAgent = null;
            showConsoleToast(`已踢出并归档会话 ${alias}`);
          },
        });
      }
      return;
    }
    const card = e.target.closest(".agent-card");
    if (!card) return;
    const id = card.getAttribute("data-agent");
    state.selectedAgent = state.selectedAgent === id ? null : id;
    state.selectedPair = null;
    actions.render();
  });
}

export function renderChannels(channels) {
  const strip = els.channelStrip;
  if (!strip) return;
  if (!strip.dataset.bound) {
    strip.dataset.bound = "1";
    strip.addEventListener("click", (e) => {
      const archToggle = e.target.closest("[data-toggle-archived-channels]");
      if (archToggle) {
        state.showArchivedChannels = !state.showArchivedChannels;
        renderChannels(state.data?.channels || []);
        return;
      }
      const archBtn = e.target.closest("[data-archive-channel]");
      if (archBtn) {
        const cid = archBtn.getAttribute("data-archive-channel") || "";
        const wantArchive = archBtn.getAttribute("data-archive-want") !== "0";
        if (!cid) return;
        openConfirmModal({
          title: wantArchive ? `归档频道 #${cid}` : `恢复频道 #${cid}`,
          description: wantArchive
            ? "归档后该频道将折叠至「归档频道」，所有历史消息、任务与 PR 记录仍可随时查看。"
            : "恢复后该频道将重新显示在活跃频道列表中。",
          confirmLabel: wantArchive ? "确认归档" : "确认恢复",
          danger: wantArchive,
          onConfirm: async () => {
            await postConsoleAction("/api/actions/channel/archive", {
              channel_id: cid,
              archived: wantArchive,
            });
            if (wantArchive && state.selectedChannel === cid) {
              state.selectedChannel = "all";
              writeText("concord.channel", "all");
              syncUrlParams(state.selectedWorkspace, "all");
            }
            showConsoleToast(wantArchive ? `已归档频道 #${cid}` : `已恢复频道 #${cid}`);
          },
        });
        return;
      }
      const btn = e.target.closest("[data-channel-id]");
      if (!btn) return;
      const cid = btn.getAttribute("data-channel-id") || "all";
      if (cid === state.selectedChannel) return;
      state.selectedChannel = cid;
      state.selectedAgent = null;
      state.selectedPair = null;
      writeText("concord.channel", cid);
      syncUrlParams(state.selectedWorkspace, cid);
      actions.onChannelChange?.();
    });
  }

  const allList = Array.isArray(channels) ? channels : [];
  const activeChannels = allList.filter((c) => c.status !== "archived");
  const archivedChannels = allList.filter((c) => c.status === "archived");
  const visibleChannels = state.showArchivedChannels ? allList : activeChannels;
  const totalLive = activeChannels.reduce((acc, c) => acc + (c.live_count || 0), 0);

  const pills = [
    `<button type="button" class="channel-pill${state.selectedChannel === "all" ? " active" : ""}" data-channel-id="all" aria-pressed="${state.selectedChannel === "all" ? "true" : "false"}">
      <span class="ch-hash">#</span><span>全部</span>${totalLive > 0 ? `<span class="ch-badge is-live">${totalLive}</span>` : ""}
    </button>`,
    ...visibleChannels.map((ch) => {
      const on = state.selectedChannel === ch.channel_id;
      const isArch = ch.status === "archived";
      const titleParts = [ch.name || ch.channel_id];
      if (ch.description) titleParts.push(ch.description);
      titleParts.push(`在线 ${ch.live_count || 0} · 任务 ${ch.task_count || 0} · 消息 ${ch.message_count || 0}`);
      return `<button type="button" class="channel-pill${on ? " active" : ""}${isArch ? " is-archived" : ""}" data-channel-id="${esc(ch.channel_id)}" aria-pressed="${on ? "true" : "false"}" title="${esc(titleParts.join(" — "))}">
        <span class="ch-hash">#</span><span class="ch-name">${esc(ch.name || ch.channel_id)}</span>${
          ch.live_count > 0 ? `<span class="ch-badge is-live">${ch.live_count}</span>` : ""
        }
      </button>`;
    }),
  ];

  const currentChannelObj = allList.find((c) => c.channel_id === state.selectedChannel);
  if (currentChannelObj && currentChannelObj.channel_id !== "general") {
    const isArch = currentChannelObj.status === "archived";
    pills.push(
      `<button type="button" class="channel-pill channel-action-pill${isArch ? "" : " is-danger"}" data-archive-channel="${esc(currentChannelObj.channel_id)}" data-archive-want="${isArch ? "0" : "1"}" title="${isArch ? "恢复该已归档频道" : "一键归档当前频道"}">
        <span>${isArch ? "恢复 #" : "归档 #"}${esc(currentChannelObj.channel_id)}</span>
      </button>`,
    );
  }

  if (archivedChannels.length > 0) {
    pills.push(
      `<button type="button" class="channel-pill channel-arch-toggle${state.showArchivedChannels ? " active" : ""}" data-toggle-archived-channels="1" title="显示或隐藏已归档频道">
        <span>归档频道 (${archivedChannels.length})</span>
      </button>`,
    );
  }

  const html = pills.join("");
  if (strip.dataset.lastHtml !== html) {
    strip.dataset.lastHtml = html;
    strip.innerHTML = html;
  }
}

// 只有内容真的溢出时才显示底部渐隐，避免遮住「离线」折叠按钮
function syncAgentsScrollHint() {
  const el = document.getElementById("agents-scroll");
  if (!el) return;
  el.classList.toggle("has-overflow", el.scrollHeight > el.clientHeight + 1);
}

export function renderAgents(agents) {
  bindAgentListEvents();
  const filtered = agents.filter(matchesFilter);
  const online = filtered.filter((a) => !a.is_ephemeral && isOnline(a) && a.liveness !== "archived").sort(compareOnlineAgents);
  const offline = filtered.filter((a) => !a.is_ephemeral && !isOnline(a) && a.liveness !== "archived").sort(compareOfflineAgents);
  const ephemeral = filtered.filter((a) => a.is_ephemeral && a.liveness !== "archived").sort(compareOfflineAgents);
  const archived = filtered.filter((a) => a.liveness === "archived").sort(compareOfflineAgents);
  const archivedTotal = state.includeArchived
    ? archived.length
    : (state.data?.counts?.archived ?? archived.length);

  els.agentsCount.textContent = String(online.length + offline.length);
  if (!filtered.length && !archivedTotal) {
    if (!els.agentsList.querySelector(":scope > .empty")) {
      els.agentsList.innerHTML = '<div class="empty">暂无匹配的 Agent</div>';
    }
    syncAgentsScrollHint();
    return;
  }

  const emptyEl = els.agentsList.querySelector(":scope > .empty");
  if (emptyEl) emptyEl.remove();

  // 原地复用已有 .agent-card DOM 节点，避免轮询重建引发图标重绘、动画复位与闪动
  const cardPool = new Map();
  els.agentsList.querySelectorAll(".agent-card[data-agent]").forEach((card) => {
    cardPool.set(card.getAttribute("data-agent"), card);
  });

  const onlineGroup = syncAgentGroup("online", "在线", online, cardPool);
  const offlineGroup = syncAgentGroup("offline", "离线", offline, cardPool, {
    collapsible: true,
    expanded: state.offlineExpanded,
    toggleKey: "offline",
  });
  const ephemeralGroup = syncAgentGroup("ephemeral", "临时 / 静默会话", ephemeral, cardPool, {
    collapsible: true,
    expanded: state.ephemeralExpanded,
    toggleKey: "ephemeral",
  });
  const archivedGroup =
    archivedTotal > 0
      ? syncAgentGroup("archived", "已归档", archived, cardPool, {
          collapsible: true,
          expanded: state.archivedExpanded,
          toggleKey: "archived",
          countOverride: archivedTotal,
        })
      : null;

  const desiredGroups = [onlineGroup, offlineGroup, ephemeralGroup, archivedGroup].filter(Boolean);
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

export function refreshTooltipAfterRender() {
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

export function initSidebar() {
  const collapsed = readFlag(SIDEBAR_STORAGE_KEY);
  state.sidebarCollapsed = collapsed;
  applySidebarState(collapsed);

  document.getElementById("sidebar-toggle").addEventListener("click", () => {
    const next = !state.sidebarCollapsed;
    applySidebarState(next);
    writeFlag(SIDEBAR_STORAGE_KEY, next);
  });

  // 折叠态下的告警图标：点一下展开侧边栏
  document.getElementById("alerts-rail").addEventListener("click", () => {
    applySidebarState(false);
    writeFlag(SIDEBAR_STORAGE_KEY, false);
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
    if (taskId) actions.jumpToTask(taskId);
  });
}

export function renderAlerts(alerts) {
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

// ---- Alerts 卡片折叠 ----
function applyAlertsCollapsed() {
  const block = document.getElementById("alerts-block");
  const btn = document.getElementById("alerts-toggle");
  if (!block || !btn) return;
  block.classList.toggle("is-collapsed", state.alertsCollapsed);
  btn.setAttribute("aria-expanded", state.alertsCollapsed ? "false" : "true");
}

export function initAlertsCollapse() {
  const btn = document.getElementById("alerts-toggle");
  if (!btn) return;
  btn.addEventListener("click", () => {
    state.alertsCollapsed = !state.alertsCollapsed;
    writeFlag("concord.alertsCollapsed", state.alertsCollapsed);
    applyAlertsCollapsed();
  });
  applyAlertsCollapsed();
}
