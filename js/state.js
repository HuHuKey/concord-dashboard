// Shared storage helpers, dashboard state, and cached DOM element references.

// localStorage 可能不可用（隐私模式等），统一静默降级
export function readFlag(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch (_) {
    return false;
  }
}

export function writeFlag(key, on) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch (_) {
    /* 忽略 */
  }
}

export function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

export function writeJson(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch (_) {
    /* 忽略 */
  }
}

export function readText(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    return val || fallback;
  } catch (_) {
    return fallback;
  }
}

export function writeText(key, val) {
  try {
    localStorage.setItem(key, String(val));
  } catch (_) {
    /* 忽略 */
  }
}

export const state = {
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

export const els = {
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

export const GROUP_CHEVRON_SVG =
  '<svg class="group-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>';

export function matchesFilter(obj) {
  const q = state.filterText.trim().toLowerCase();
  if (!q) return true;
  return JSON.stringify(obj).toLowerCase().includes(q);
}
