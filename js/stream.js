// Event-driven SSE /api/stream connection, 15s fallback polling, and sync spinner feedback.
import { actions } from "./actions.js";
import { els, state, syncUrlParams, writeText } from "./state.js";

let syncDepth = 0;
let syncHideTimer = null;
let syncDelayTimer = null;
let fetchInFlight = false;
let fetchQueued = false;
let fetchManualQueued = false;
let reactiveTimer = null;
let pendingHiddenRefresh = false;

export function scheduleReactiveFetch() {
  if (!state.live) return;
  if (document.hidden) {
    pendingHiddenRefresh = true;
    return;
  }
  if (reactiveTimer) return;
  reactiveTimer = setTimeout(() => {
    reactiveTimer = null;
    if (!state.live) return;
    if (document.hidden) {
      pendingHiddenRefresh = true;
      return;
    }
    fetchState({ reactive: true });
  }, 850);
}

export function flushHiddenRefresh() {
  if (!pendingHiddenRefresh || !state.live || document.hidden) return;
  pendingHiddenRefresh = false;
  fetchState({ reactive: true });
}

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

export async function fetchWorkspaces() {
  try {
    const res = await fetch("/api/workspaces", { cache: "no-store" });
    if (!res.ok) return;
    const payload = await res.json();
    const list = Array.isArray(payload.workspaces) ? payload.workspaces : [];
    state.workspaces = list;
    const validIds = new Set(list.map((w) => w.id));
    if (!state.selectedWorkspace || !validIds.has(state.selectedWorkspace)) {
      state.selectedWorkspace = payload.default_workspace || list[0]?.id || "";
    }
    if (state.selectedWorkspace) {
      writeText("concord.workspace", state.selectedWorkspace);
      syncUrlParams(state.selectedWorkspace, state.selectedChannel);
    }
    actions.renderWorkspaces?.();
  } catch (_) {
    /* 降级沿用 /api/state 默认工作区 */
  }
}

export async function fetchState(opts = {}) {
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
    const params = new URLSearchParams();
    if (state.selectedWorkspace) params.set("workspace", state.selectedWorkspace);
    if (state.selectedChannel) params.set("channel", state.selectedChannel);
    if (state.includeArchived) params.set("include_archived", "1");
    const qs = params.toString();
    const res = await fetch(`/api/state${qs ? `?${qs}` : ""}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.data = await res.json();
    if (state.data?.workspace_id && !state.selectedWorkspace) {
      state.selectedWorkspace = state.data.workspace_id;
    }
    actions.render({ fromStream: true });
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
    state.timer = setInterval(() => {
      if (document.hidden) {
        pendingHiddenRefresh = true;
        return;
      }
      fetchState({ reactive: true });
    }, 15000);
  }
}

export function disconnectStream() {
  if (reactiveTimer) {
    clearTimeout(reactiveTimer);
    reactiveTimer = null;
  }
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

  const streamQs = state.selectedWorkspace
    ? `?workspace=${encodeURIComponent(state.selectedWorkspace)}`
    : "";
  const es = new EventSource(`/api/stream${streamQs}`);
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
    if (state.live) scheduleReactiveFetch();
  });
  es.addEventListener("heartbeat", () => {
    if (state.live) scheduleReactiveFetch();
  });
  es.onerror = () => {
    if (state.eventSource !== es || !state.live) return;
    state.hadStreamError = true;
    state.streamMode = "fallback";
    updateLiveIndicator();
    startFallbackPolling();
  };
}

export function setupPolling() {
  if (state.live) connectStream();
  else {
    disconnectStream();
    state.streamMode = "paused";
    updateLiveIndicator();
  }
}

export function reconnectStream() {
  setupPolling();
}
