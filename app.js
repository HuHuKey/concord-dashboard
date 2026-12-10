// Concord Dashboard entry point: wires modules, KPI strip, tabs, shortcuts, and lifecycle.
import { registerActions } from "./js/actions.js";
import { closeActivePopover, initComposer, loadComposerCatalog, renderComposer } from "./js/composer.js";
import { initGraphCanvas, initGraphCollapse, initGraphControls, initGraphSummary } from "./js/graph.js";
import { initThreadSort, renderMessages, syncMessagesScroll } from "./js/messages.js";
import { initAlertsCollapse, initSidebar, refreshTooltipAfterRender, renderAgents, renderAlerts } from "./js/sidebar.js";
import { els, state } from "./js/state.js";
import { disconnectStream, fetchState, setupPolling } from "./js/stream.js";
import { closeDrawer, initDrawer, jumpToTask, openDrawer, renderTasks } from "./js/tasks.js";
import { initTheme } from "./js/theme.js";
import { initTimelineControls, renderTimeline } from "./js/timeline.js";
import { esc, fmtTime } from "./js/utils.js";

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
      fetchState({ reactive: true });
    }
  });

  window.addEventListener("beforeunload", disconnectStream);

  els.refreshBtn.addEventListener("click", () => {
    fetchState({ manual: true });
  });
}

registerActions({
  render,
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

fetchState();
setupPolling();
