// Concord Dashboard entry point: wires modules, KPI strip, tabs, shortcuts, and lifecycle.
import { registerActions } from "./js/actions.js";
import { closeActivePopover, initComposer, loadComposerCatalog, renderComposer } from "./js/composer.js";
import { initGraphCanvas, initGraphCollapse, initGraphControls, initGraphSummary } from "./js/graph.js";
import { clearMarkdownCache, initThreadSort, renderMessages, syncMessagesScroll } from "./js/messages.js";
import { initAlertsCollapse, initSidebar, refreshTooltipAfterRender, renderAgents, renderAlerts, renderChannels } from "./js/sidebar.js";
import { els, state, syncUrlParams, writeFlag, writeText } from "./js/state.js";
import { disconnectStream, fetchState, fetchWorkspaces, flushHiddenRefresh, reconnectStream, setupPolling } from "./js/stream.js";
import { closeDrawer, initDrawer, jumpToTask, openDrawer, renderTasks } from "./js/tasks.js";
import { initAgentRulesDrawer } from "./js/rules-panel.js";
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

function syncTasksSubViewUI() {
  const isActivity = state.tasksSubView === "activity";
  document.querySelectorAll("#tasks-subview-seg button").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-subview") === state.tasksSubView);
  });
  if (els.tasksBoardPane) els.tasksBoardPane.classList.toggle("hidden", isActivity);
  if (els.tasksActivityPane) els.tasksActivityPane.classList.toggle("hidden", !isActivity);
  if (els.tasksBoardControls) els.tasksBoardControls.classList.toggle("hidden", isActivity);
  if (els.tasksActivityControls) els.tasksActivityControls.classList.toggle("hidden", !isActivity);
}

function switchTasksSubView(subview) {
  const next = subview === "activity" ? "activity" : "board";
  state.tasksSubView = next;
  writeText("concord.tasksSubView", next);
  syncTasksSubViewUI();
  if (state.data) {
    if (next === "activity" && dirtyTabs.has("timeline")) {
      dirtyTabs.delete("timeline");
      renderTimeline(state.data.events || []);
    } else if (next === "board" && dirtyTabs.has("tasks")) {
      dirtyTabs.delete("tasks");
      renderTasks(state.data.tasks || []);
    }
  }
}

function renderActiveTab(d) {
  const tab = state.activeTab;
  if (tab === "interactions") {
    dirtyTabs.delete("interactions");
    renderMessages(d.messages || [], d.agents || []);
    requestAnimationFrame(() => syncMessagesScroll());
  } else if (tab === "tasks") {
    if (state.tasksSubView === "activity") {
      dirtyTabs.delete("timeline");
      renderTimeline(d.events || []);
    } else {
      dirtyTabs.delete("tasks");
      renderTasks(d.tasks || []);
    }
  }
}

function switchTab(name) {
  closeActivePopover();
  let targetTab = name;
  let targetSubView = null;
  if (name === "timeline") {
    targetTab = "tasks";
    targetSubView = "activity";
  }
  state.activeTab = targetTab;
  if (targetTab !== "tasks" && state.drawerOpen) closeDrawer();
  document.querySelectorAll(".tab").forEach((t) => {
    const active = t.getAttribute("data-tab") === targetTab;
    t.classList.toggle("active", active);
    t.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `view-${targetTab}`);
  });
  if (targetSubView) {
    switchTasksSubView(targetSubView);
  } else if (targetTab === "tasks") {
    syncTasksSubViewUI();
  }
  const activeDirtyKey = targetTab === "tasks" && state.tasksSubView === "activity" ? "timeline" : targetTab;
  if (state.data && dirtyTabs.has(activeDirtyKey)) {
    renderActiveTab(state.data);
  }
  if (targetTab === "interactions") {
    requestAnimationFrame(() => syncMessagesScroll());
  } else if (targetTab === "composer") {
    loadComposerCatalog();
    renderComposer();
  }
}

function renderHeaderMetrics(d) {
  const agents = d.agents || [];
  const liveAgents = agents.filter((a) => a.reachable || a.liveness === "live").length;
  const tasks = d.tasks || [];
  const reviewReady = tasks.filter((t) => t.status === "review_ready" || t.status === "handoff").length;
  const activeTasks = tasks.filter((t) => t.status === "active" || t.status === "in_progress").length;
  const collab = d.collaboration_summary || {};
  const openPrs = Number(collab.open_prs || 0);
  const mergedPrs = Number(collab.merged_prs || 0);
  const messages = d.messages || [];
  const events = d.events || [];
  const overlaps = (d.alerts?.overlaps || []).length;

  if (els.tasksSummaryMeta) {
    els.tasksSummaryMeta.textContent =
      openPrs > 0 || mergedPrs > 0
        ? `${activeTasks} 进行中 · ${openPrs} 待合并 PR · ${mergedPrs} 已合并`
        : `${activeTasks} 进行中 · ${reviewReady} 待审查`;
  }
  if (els.interactionsSummaryMeta) {
    els.interactionsSummaryMeta.textContent = `${liveAgents} / ${agents.length} 在线`;
  }
  if (els.navOverlapBtn && els.navOverlapLabel) {
    els.navOverlapBtn.classList.toggle("hidden", overlaps <= 0);
    els.navOverlapLabel.textContent = `${overlaps} 处文件重叠`;
  }
  if (els.tabTasksCount && dirtyTabs.has("tasks")) {
    els.tabTasksCount.textContent = String(tasks.length);
  }
  if (els.tabMessagesCount && dirtyTabs.has("interactions")) {
    els.tabMessagesCount.textContent = String(messages.length);
  }
  if (els.tabEventsCount && dirtyTabs.has("timeline")) {
    els.tabEventsCount.textContent = String(events.length);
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

  renderHeaderMetrics(d);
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
  const activeDirtyKey = state.activeTab === "tasks" && state.tasksSubView === "activity" ? "timeline" : state.activeTab;
  if (dirtyTabs.has(activeDirtyKey)) {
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

  // 子视图切换（任务看板 / 实时活动流）
  document.querySelectorAll("#tasks-subview-seg button").forEach((btn) => {
    btn.addEventListener("click", () => switchTasksSubView(btn.getAttribute("data-subview")));
  });
  syncTasksSubViewUI();

  // 吸顶导航栏滚动投影
  if (els.stageNavBar) {
    const updateStickyShadow = () => {
      els.stageNavBar.classList.toggle("is-stuck", window.scrollY > 4);
    };
    window.addEventListener("scroll", updateStickyShadow, { passive: true });
    updateStickyShadow();
  }

  // 视图与工具 Popover 菜单 + 提示条控制
  const toolsWrap = document.getElementById("workspace-tools-wrap");
  const toolsBtn = document.getElementById("workspace-tools-btn");
  const toolsMenu = document.getElementById("workspace-tools-menu");

  const syncWorkspaceSwitches = () => {
    const swHm = document.getElementById("sw-heatmap");
    const swTopo = document.getElementById("sw-topology");
    const swHints = document.getElementById("sw-hints");
    if (swHm) swHm.classList.toggle("is-on", Boolean(state.heatmapExpanded));
    if (swTopo) swTopo.classList.toggle("is-on", !state.graphCollapsed);
    if (swHints) swHints.classList.toggle("is-on", Boolean(state.showHints));
    if (els.tasksHintBar) els.tasksHintBar.classList.toggle("hidden", !state.showHints);
  };
  syncWorkspaceSwitches();

  const closeToolsMenu = () => {
    if (!toolsMenu || toolsMenu.classList.contains("hidden")) return;
    toolsMenu.classList.add("hidden");
    if (toolsBtn) toolsBtn.setAttribute("aria-expanded", "false");
  };

  if (toolsBtn && toolsMenu) {
    toolsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = toolsMenu.classList.contains("hidden");
      syncWorkspaceSwitches();
      toolsMenu.classList.toggle("hidden", !willOpen);
      toolsBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });
    document.addEventListener("click", (e) => {
      if (toolsWrap && !toolsWrap.contains(e.target)) closeToolsMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeToolsMenu();
    });
  }

  const menuToggleHm = document.getElementById("menu-toggle-heatmap");
  if (menuToggleHm) {
    menuToggleHm.addEventListener("click", () => {
      state.heatmapExpanded = !state.heatmapExpanded;
      writeFlag("concord.heatmapExpanded", state.heatmapExpanded);
      if (state.activeTab !== "tasks" || state.tasksSubView !== "board") {
        switchTab("tasks");
        switchTasksSubView("board");
      }
      if (state.data) renderTasks(state.data.tasks || []);
      syncWorkspaceSwitches();
    });
  }

  const menuToggleTopo = document.getElementById("menu-toggle-topology");
  if (menuToggleTopo) {
    menuToggleTopo.addEventListener("click", () => {
      if (state.activeTab !== "interactions") switchTab("interactions");
      const graphToggleBtn = document.getElementById("toggle-graph-btn");
      if (graphToggleBtn) graphToggleBtn.click();
      syncWorkspaceSwitches();
    });
  }

  const menuToggleHints = document.getElementById("menu-toggle-hints");
  if (menuToggleHints) {
    menuToggleHints.addEventListener("click", () => {
      state.showHints = !state.showHints;
      writeFlag("concord.showHints", state.showHints);
      syncWorkspaceSwitches();
    });
  }

  const menuOpenPm = document.getElementById("menu-open-postmortem");
  if (menuOpenPm) {
    menuOpenPm.addEventListener("click", () => {
      closeToolsMenu();
      const pmBtn = document.getElementById("tasks-postmortem-btn");
      if (pmBtn) pmBtn.click();
    });
  }

  const toggleHintBtn = document.getElementById("toggle-tasks-hint-btn");
  if (toggleHintBtn) {
    toggleHintBtn.addEventListener("click", () => {
      state.showHints = !state.showHints;
      writeFlag("concord.showHints", state.showHints);
      syncWorkspaceSwitches();
    });
  }

  const closeHintBtn = document.getElementById("close-tasks-hint-btn");
  if (closeHintBtn) {
    closeHintBtn.addEventListener("click", () => {
      state.showHints = false;
      writeFlag("concord.showHints", false);
      syncWorkspaceSwitches();
    });
  }

  if (els.navOverlapBtn) {
    els.navOverlapBtn.addEventListener("click", () => {
      switchTab("tasks");
      switchTasksSubView("board");
      state.heatmapExpanded = true;
      writeFlag("concord.heatmapExpanded", true);
      if (state.data) renderTasks(state.data.tasks || []);
      syncWorkspaceSwitches();
      const hm = document.getElementById("file-heatmap-panel");
      if (hm) hm.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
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
initAgentRulesDrawer();
initComposer();
initSearchShortcut();
initGlobalEvents();

const initialTabParam = new URLSearchParams(window.location.search).get("tab");
if (window.location.hash === "#composer" || initialTabParam === "composer") {
  switchTab("composer");
} else if (initialTabParam === "interactions" || initialTabParam === "timeline") {
  switchTab(initialTabParam);
}

fetchWorkspaces().finally(() => {
  fetchState();
  setupPolling();
});
