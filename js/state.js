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

export function readUrlParam(key) {
  try {
    return new URLSearchParams(window.location.search).get(key) || "";
  } catch (_) {
    return "";
  }
}

export function syncUrlParams(workspace, channel) {
  try {
    const url = new URL(window.location.href);
    if (workspace) url.searchParams.set("workspace", workspace);
    else url.searchParams.delete("workspace");
    if (channel && channel !== "all") url.searchParams.set("channel", channel);
    else url.searchParams.delete("channel");
    window.history.replaceState(null, "", url.toString());
  } catch (_) {
    /* 忽略 */
  }
}

export const state = {
  data: null,
  workspaces: [],
  selectedWorkspace: readUrlParam("workspace") || readText("concord.workspace", ""),
  selectedChannel: readUrlParam("channel") || readText("concord.channel", "all"),
  includeArchived: false,
  archivedExpanded: false,
  ephemeralExpanded: false,
  showArchivedChannels: false,
  selectedAgent: null,
  selectedPair: null,
  selectedTaskId: null,
  activeTab: "tasks",
  tasksSubView: readText("concord.tasksSubView", "board"),
  heatmapExpanded: readFlag("concord.heatmapExpanded"),
  showHints: readFlag("concord.showHints"),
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
  taskPage: 1,
  taskPageSize: (() => {
    const n = Number(readText("concord.taskPageSize", "25"));
    return [20, 25, 50, 100].includes(n) ? n : 25;
  })(),
  taskPageFilterSig: "",
  timelineVisibleLimit: 80,
  timelineFilterSig: "",
  drawerOpen: false,
  expandedOverlaps: new Set(),
  expandedUpdates: new Set(),
  showAllUpdatesForTask: new Set(),
};

export const els = {
  workspacePicker: document.getElementById("workspace-picker"),
  workspaceTrigger: document.getElementById("workspace-trigger"),
  workspaceTriggerName: document.getElementById("workspace-trigger-name"),
  workspaceTriggerBadge: document.getElementById("workspace-trigger-badge"),
  workspaceTriggerCount: document.getElementById("workspace-trigger-count"),
  workspacePopover: document.getElementById("workspace-popover"),
  repoPath: document.getElementById("repo-path"),
  channelStrip: document.getElementById("channel-strip"),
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
  stageNavBar: document.getElementById("stage-nav-bar"),
  tasksSummaryMeta: document.getElementById("tasks-summary-meta"),
  interactionsSummaryMeta: document.getElementById("interactions-summary-meta"),
  navOverlapBtn: document.getElementById("nav-overlap-btn"),
  navOverlapLabel: document.getElementById("nav-overlap-label"),
  tasksBoardPane: document.getElementById("tasks-board-pane"),
  tasksActivityPane: document.getElementById("tasks-activity-pane"),
  tasksBoardControls: document.getElementById("tasks-board-controls"),
  tasksActivityControls: document.getElementById("tasks-activity-controls"),
  tasksHintBar: document.getElementById("tasks-hint-bar"),
};

export const GROUP_CHEVRON_SVG =
  '<svg class="group-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4l4 4-4 4"/></svg>';

const filterTextCache = new WeakMap();

function searchableText(obj) {
  if (!obj || typeof obj !== "object") return String(obj || "").toLowerCase();
  let cached = filterTextCache.get(obj);
  if (cached !== undefined) return cached;
  const parts = [
    obj.agent_id,
    obj.alias,
    obj.kind,
    obj.branch,
    obj.summary,
    obj.channel_id,
    obj.sender_agent_id,
    obj.recipient_agent_id,
    obj.content,
    obj.task_id,
    obj.title,
    obj.tool,
    obj.detail,
    obj.assigned_agent_id,
    obj.owner,
  ];
  cached = parts.filter(Boolean).join("\n").toLowerCase();
  filterTextCache.set(obj, cached);
  return cached;
}

export function matchesFilter(obj) {
  const q = state.filterText.trim().toLowerCase();
  if (!q) return true;
  return searchableText(obj).includes(q);
}

// Use an in-memory WeakMap instead of el.dataset.lastHtml to avoid serializing
// large HTML payloads into DOM attributes on every render/SSE refresh.
const lastHtmlMap = new WeakMap();

export function setHtmlIfChanged(el, html) {
  if (!el) return false;
  if (lastHtmlMap.get(el) === html) return false;
  lastHtmlMap.set(el, html);
  el.innerHTML = html;
  return true;
}
