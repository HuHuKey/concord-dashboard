// Concord Dashboard entry point: wires modules, KPI strip, tabs, shortcuts, and lifecycle.
import { registerActions } from "./js/actions.js";
import { closeActivePopover, initComposer, loadComposerCatalog, renderComposer } from "./js/composer.js";
import { initGraphCanvas, initGraphCollapse, initGraphControls, initGraphSummary } from "./js/graph.js";
import { clearMarkdownCache, initThreadSort, renderMessages, syncMessagesScroll } from "./js/messages.js";
import { initAlertsCollapse, initSidebar, refreshTooltipAfterRender, renderAgents, renderAlerts, renderChannels } from "./js/sidebar.js";
import { els, state, syncUrlParams, writeText } from "./js/state.js";
import { disconnectStream, fetchState, fetchWorkspaces, flushHiddenRefresh, reconnectStream, setupPolling } from "./js/stream.js";
import { closeDrawer, initDrawer, jumpToTask, openDrawer, renderTasks } from "./js/tasks.js";
import { initTheme } from "./js/theme.js";
import { initTimelineControls, renderTimeline } from "./js/timeline.js";
import { esc, fmtTime } from "./js/utils.js";

const dirtyTabs = new Set(["interactions", "timeline", "tasks"]);
const lastSliceSigs = {
  agents: "",
  alerts: "",
  messages: "",
  events: "",
  tasks: "",
};

function sliceSig(arr, extra = "") {
  const len = arr ? arr.length : 0;
  const first = len > 0 ? arr[0] : null;
  const last = len > 1 ? arr[len - 1] : first;
  const fKey = first ? (first.updated_at || first.created_at || first.last_seen || first.id || first.message_id || first.agent_id || "") : "";
  const lKey = last ? (last.updated_at || last.created_at || last.last_seen || last.id || last.message_id || last.agent_id || "") : "";
  return `${len}|${fKey}|${lKey}|${extra}`;
}

function renderActiveTab(d) {
  const tab = state.activeTab;
  dirtyTabs.delete(tab);
  if (tab === "interactions") {
    renderMessages(d.messages || [], d.agents || []);
    requestAnimationFrame(() => syncMessagesScroll());
  } else if (tab === "timeline") {
    renderTimeline(d.events || []);
  } else if (tab === "tasks") {
    renderTasks(d.tasks || []);
  }
}

function switchTab(name) {
  closeActivePopover();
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
  const jumpBtn = document.getElementById("open-composer-btn");
  if (jumpBtn) jumpBtn.classList.toggle("is-active", name === "composer");
  if (state.data && dirtyTabs.has(name)) {
    renderActiveTab(state.data);
  }
  if (name === "interactions") {
    requestAnimationFrame(() => syncMessagesScroll());
  } else if (name === "composer") {
    loadComposerCatalog();
    renderComposer();
  }
}

function renderKpis(d) {
  const agents = d.agents || [];
  const liveAgents = agents.filter((a) => a.reachable || a.liveness === "live").length;
  const tasks = d.tasks || [];
  const reviewReady = tasks.filter((t) => t.status === "review_ready" || t.status === "handoff").length;
  const activeTasks = tasks.filter((t) => t.status === "active" || t.status === "in_progress").length;
  const collab = d.collaboration_summary || {};
  const openPrs = Number(collab.open_prs || 0);
  const mergedPrs = Number(collab.merged_prs || 0);
  const prKpiSub =
    openPrs > 0 || mergedPrs > 0
      ? `${activeTasks} 进行中 · ${openPrs} 待合并 PR · ${mergedPrs} 已合并`
      : `${activeTasks} 进行中 · ${reviewReady} 待审查/交接`;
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
      <span class="kpi-sub">${prKpiSub}</span>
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

let wsPopoverOpen = false;
let wsFocusedIndex = -1;
let wsFilterText = "";

function shortWsPath(p) {
  if (!p) return "";
  return p.replace(/^\/home\/[^/]+/, "~");
}

function closeWorkspacePopover() {
  if (!wsPopoverOpen) return;
  wsPopoverOpen = false;
  wsFocusedIndex = -1;
  wsFilterText = "";
  if (els.workspaceTrigger) els.workspaceTrigger.setAttribute("aria-expanded", "false");
  if (els.workspacePopover) els.workspacePopover.classList.add("hidden");
}

function openWorkspacePopover() {
  if (wsPopoverOpen) return;
  wsPopoverOpen = true;
  if (els.workspaceTrigger) els.workspaceTrigger.setAttribute("aria-expanded", "true");
  if (els.workspacePopover) {
    els.workspacePopover.classList.remove("hidden");
    const list = state.workspaces || [];
    wsFocusedIndex = Math.max(
      0,
      list.findIndex((w) => w.id === state.selectedWorkspace),
    );
    renderWorkspacePopover();
    const filterEl = els.workspacePopover.querySelector(".ws-pop-filter");
    if (filterEl) filterEl.focus();
  }
}

function selectWorkspaceById(nextWs) {
  closeWorkspacePopover();
  if (!nextWs || nextWs === state.selectedWorkspace) return;
  state.selectedWorkspace = nextWs;
  state.selectedChannel = "all";
  state.selectedAgent = null;
  state.selectedPair = null;
  state.selectedTaskId = null;
  state.includeArchived = false;
  state.archivedExpanded = false;
  state.ephemeralExpanded = false;
  clearMarkdownCache();
  lastSliceSigs.agents = "";
  lastSliceSigs.alerts = "";
  lastSliceSigs.messages = "";
  lastSliceSigs.events = "";
  lastSliceSigs.tasks = "";
  dirtyTabs.add("interactions");
  dirtyTabs.add("timeline");
  dirtyTabs.add("tasks");
  const stage = document.querySelector(".stage");
  if (stage) {
    stage.classList.add("is-switching");
    setTimeout(() => stage.classList.remove("is-switching"), 180);
  }
  writeText("concord.workspace", nextWs);
  writeText("concord.channel", "all");
  syncUrlParams(nextWs, "all");
  renderWorkspaces();
  reconnectStream();
  fetchState({ manual: true });
}

function renderWorkspacePopover() {
  const pop = els.workspacePopover;
  if (!pop) return;
  const all = state.workspaces || [];
  const q = wsFilterText.trim().toLowerCase();
  const filtered = q
    ? all.filter(
        (w) =>
          (w.name || "").toLowerCase().includes(q) ||
          (w.path || "").toLowerCase().includes(q),
      )
    : all;
  if (wsFocusedIndex >= filtered.length) wsFocusedIndex = Math.max(0, filtered.length - 1);

  const itemsHtml = filtered.length
    ? filtered
        .map((w, idx) => {
          const active = w.id === state.selectedWorkspace;
          const focused = idx === wsFocusedIndex;
          const initial = (w.name || "C").slice(0, 1).toUpperCase();
          const live = Number(w.live_count || 0);
          return `<button type="button" class="ws-pop-item${active ? " is-active" : ""}${focused ? " is-focused" : ""}" role="option" aria-selected="${active ? "true" : "false"}" data-workspace-id="${esc(w.id)}">
            <span class="ws-pop-icon" aria-hidden="true">${esc(initial)}</span>
            <span class="ws-pop-meta">
              <span class="ws-pop-title">${esc(w.name)}</span>
              <span class="ws-pop-sub mono">${esc(shortWsPath(w.path))}</span>
            </span>
            <span class="ws-live-pill${live > 0 ? "" : " is-zero"}">
              <span class="ws-live-dot" aria-hidden="true"></span>
              <span>${live}</span>
            </span>
            ${active ? '<span class="ws-pop-check" aria-hidden="true">✓</span>' : '<span class="ws-pop-check-spacer" aria-hidden="true"></span>'}
          </button>`;
        })
        .join("")
    : '<div class="ws-pop-empty">无匹配仓库</div>';

  const filterHtml =
    all.length > 6
      ? `<div class="ws-pop-search-wrap"><input type="search" class="ws-pop-filter" value="${esc(wsFilterText)}" placeholder="筛选仓库…" aria-label="筛选仓库"></div>`
      : "";

  pop.innerHTML = `<div class="ws-pop-head">切换仓库</div>${filterHtml}<div class="ws-pop-list">${itemsHtml}</div>`;
}

function renderWorkspaces() {
  const list = state.workspaces || [];
  const current = list.find((w) => w.id === state.selectedWorkspace);
  const label = current?.name || state.data?.repo_name || "Concord";
  const live = current ? Number(current.live_count || 0) : Number(state.data?.counts?.online || 0);
  if (els.workspaceTriggerName) els.workspaceTriggerName.textContent = label;
  if (els.workspaceTriggerCount) els.workspaceTriggerCount.textContent = String(live);
  if (els.workspaceTriggerBadge) els.workspaceTriggerBadge.classList.toggle("is-zero", live <= 0);
  if (els.workspaceTrigger) els.workspaceTrigger.title = current?.path || state.data?.repo || "切换工作区";
  if (wsPopoverOpen) renderWorkspacePopover();
}

function render(opts = {}) {
  if (!state.data) return;
  const d = state.data;
  const fromStream = Boolean(opts.fromStream);
  renderWorkspaces();
  if (els.workspaceTrigger && d.repo) {
    els.workspaceTrigger.title = d.repo;
  }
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

  const pairKey = Array.isArray(state.selectedPair)
    ? state.selectedPair.join(",")
    : (state.selectedPair || "");
  const uiCtx = `${state.selectedWorkspace}|${state.selectedChannel}|${state.selectedAgent || ""}|${pairKey}|${state.filterText}`;
  const agentsSig = sliceSig(d.agents, `${uiCtx}|${state.offlineExpanded}|${state.ephemeralExpanded}|${state.archivedExpanded}|${state.includeArchived}`);
  const alertsSig = `${(d.alerts?.overlaps || []).length}|${(d.alerts?.failed_messages || []).length}|${state.selectedChannel}`;
  const msgsSig = sliceSig(d.messages, `${uiCtx}|${state.threadOrder}|${state.graphWindow}|${state.graphHop}`);
  const eventsSig = sliceSig(d.events, `${uiCtx}|${state.activityKind}|${state.activityView}|${state.timelineTaskOrder}`);
  const tasksSig = sliceSig(d.tasks, `${uiCtx}|${state.taskStatusFilter}`);

  renderKpis(d);
  renderChannels(d.channels || []);
  if (agentsSig !== lastSliceSigs.agents) {
    lastSliceSigs.agents = agentsSig;
    renderAgents(d.agents || []);
    refreshTooltipAfterRender();
  }
  if (alertsSig !== lastSliceSigs.alerts) {
    lastSliceSigs.alerts = alertsSig;
    renderAlerts(d.alerts || {});
  }
  if (msgsSig !== lastSliceSigs.messages || !fromStream) {
    lastSliceSigs.messages = msgsSig;
    dirtyTabs.add("interactions");
  }
  if (eventsSig !== lastSliceSigs.events || !fromStream) {
    lastSliceSigs.events = eventsSig;
    dirtyTabs.add("timeline");
  }
  if (tasksSig !== lastSliceSigs.tasks || !fromStream) {
    lastSliceSigs.tasks = tasksSig;
    dirtyTabs.add("tasks");
  }
  if (dirtyTabs.has(state.activeTab)) {
    renderActiveTab(d);
  }
}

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

function initGlobalEvents() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => switchTab(tab.getAttribute("data-tab")));
  });

  const openComposerBtn = document.getElementById("open-composer-btn");
  if (openComposerBtn) {
    openComposerBtn.addEventListener("click", () => switchTab("composer"));
  }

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
      flushHiddenRefresh();
    }
  });

  window.addEventListener("beforeunload", disconnectStream);

  els.refreshBtn.addEventListener("click", () => {
    fetchState({ manual: true });
  });

  if (els.workspaceTrigger && els.workspacePopover) {
    els.workspaceTrigger.addEventListener("click", (e) => {
      e.stopPropagation();
      if (wsPopoverOpen) closeWorkspacePopover();
      else openWorkspacePopover();
    });
    els.workspacePopover.addEventListener("click", (e) => {
      const item = e.target.closest("[data-workspace-id]");
      if (item) {
        selectWorkspaceById(item.getAttribute("data-workspace-id"));
      }
    });
    els.workspacePopover.addEventListener("input", (e) => {
      if (e.target.classList.contains("ws-pop-filter")) {
        wsFilterText = e.target.value;
        wsFocusedIndex = 0;
        renderWorkspacePopover();
      }
    });
    document.addEventListener("click", (e) => {
      if (wsPopoverOpen && els.workspacePicker && !els.workspacePicker.contains(e.target)) {
        closeWorkspacePopover();
      }
    });
    document.addEventListener("keydown", (e) => {
      if (!wsPopoverOpen) return;
      const items = [...els.workspacePopover.querySelectorAll(".ws-pop-item")];
      if (e.key === "Escape") {
        e.preventDefault();
        closeWorkspacePopover();
        els.workspaceTrigger.focus();
      } else if (e.key === "ArrowDown" && items.length > 0) {
        e.preventDefault();
        wsFocusedIndex = (wsFocusedIndex + 1) % items.length;
        renderWorkspacePopover();
      } else if (e.key === "ArrowUp" && items.length > 0) {
        e.preventDefault();
        wsFocusedIndex = (wsFocusedIndex - 1 + items.length) % items.length;
        renderWorkspacePopover();
      } else if (e.key === "Enter" && items.length > 0) {
        const target = items[wsFocusedIndex] || items[0];
        if (target) {
          e.preventDefault();
          selectWorkspaceById(target.getAttribute("data-workspace-id"));
        }
      }
    });
  }
}

registerActions({
  render,
  renderWorkspaces,
  fetchState,
  onChannelChange: () => fetchState({ reactive: true }),
  switchTab,
  jumpToTask,
  openDrawer,
  closeDrawer,
});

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
initComposer();
initSearchShortcut();
initGlobalEvents();

if (window.location.hash === "#composer" || new URLSearchParams(window.location.search).get("tab") === "composer") {
  switchTab("composer");
}

fetchWorkspaces().finally(() => {
  fetchState();
  setupPolling();
});
