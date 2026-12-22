// Activity timeline stream: chronological date view, task-grouped lifecycle view, and overlap inspection.
import { actions } from "./actions.js";
import { GROUP_CHEVRON_SVG, els, matchesFilter, setHtmlIfChanged, state, writeJson, writeText } from "./state.js";
import { ensureTaskPaginationStyles } from "./task-pagination.js";
import { collaboratorStackHtml, statusPillHtml } from "./tasks.js";
import {
  agentIconHtml,
  agentShortName,
  esc,
  fmtDayLabel,
  fmtFull,
  fmtRelativeTime,
  fmtShort,
  localDayKey,
} from "./utils.js";

function classifyEvent(ev) {
  const tool = ev.tool || "";
  if (tool.includes("claim") || tool.includes("start") || tool === "join_task") return "claim";
  if (
    tool.includes("handoff") ||
    tool.includes("review") ||
    tool === "merge_contribution" ||
    tool === "propose_contribution"
  ) {
    return "handoff";
  }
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
    close_task: "关闭任务",
    create_task: "创建任务",
    reopen_task: "重新打开任务",
    release_work: "释放认领范围",
    join_task: "加入任务协作",
    leave_task: "退出任务协作",
    propose_contribution: "提交 PR 提案",
    update_contribution: "推送 PR 修订",
    review_contribution: "提交 PR 评审",
    merge_contribution: "合并 PR 到主任务",
    close_contribution: "关闭 PR 提案",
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

function renderStreamItem(ev, actorMap, opts = {}) {
  const { showTaskLink = true } = opts;
  const kind = classifyEvent(ev);
  const hasOverlap = eventOverlapCount(ev) > 0;
  const nodeClass = hasOverlap ? "node-warn" : "node-" + kind;
  const actor = actorMap.get(ev.task_id) || "";
  const status = String(ev.status || "");
  const isBad = ["failed", "error", "declined", "warning"].includes(status);
  const expanded = state.expandedOverlaps.has(String(ev.id));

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

  const label = toolLabel(ev.tool);
  const toolTagHtml = label !== ev.tool
    ? '<code class="stream-tool-tag">' + esc(ev.tool) + "</code>"
    : "";

  return (
    '<div class="stream-item">' +
    '<div class="stream-time mono" title="' + esc(fmtFull(ev.created_at)) + '">' +
    esc(fmtRelativeTime(ev.created_at)) + "</div>" +
    '<div class="stream-rail"><span class="stream-node ' + nodeClass + '"></span><span class="stream-line"></span></div>' +
    '<div class="stream-card">' +
    '<div class="stream-card-head"><div class="stream-card-title">' +
    (actor
      ? '<span class="stream-actor" title="' + esc(actor) + '">' + agentIconHtml(actor) + "<span>" + esc(agentShortName(actor)) + "</span></span>"
      : "") +
    '<strong class="stream-action">' + esc(label) + "</strong>" +
    toolTagHtml +
    (showTaskLink && ev.task_id
      ? '<button type="button" class="task-link mono" data-jump-task="' + esc(ev.task_id) + '">' +
        esc(ev.task_id) + "</button>"
      : "") +
    "</div>" + badgeHtml + "</div>" +
    (ev.detail && !hasOverlap ? '<div class="stream-detail">' + esc(ev.detail) + "</div>" : "") +
    overlapHtml +
    "</div></div>"
  );
}

export function syncTimelineControlState(visibleTaskKeys = []) {
  const viewSeg = document.getElementById("timeline-view-seg");
  const sortSeg = document.getElementById("timeline-task-sort-seg");
  const toggleAllBtn = document.getElementById("timeline-toggle-all-btn");
  const isTaskView = state.activityView === "task";

  if (viewSeg) {
    viewSeg.querySelectorAll("button").forEach((b) => {
      const active = b.getAttribute("data-view") === state.activityView;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  if (sortSeg) {
    sortSeg.classList.toggle("hidden", !isTaskView);
    sortSeg.querySelectorAll("button").forEach((b) => {
      const active = b.getAttribute("data-sort") === state.timelineTaskOrder;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  if (toggleAllBtn) {
    toggleAllBtn.classList.toggle("hidden", !isTaskView || !visibleTaskKeys.length);
    if (isTaskView && visibleTaskKeys.length) {
      const allCollapsed = visibleTaskKeys.every((k) => state.collapsedTaskStreams.includes(k));
      toggleAllBtn.textContent = allCollapsed ? "全部展开" : "全部收起";
    }
  }
}

function bindTimelineEvents() {
  if (els.timelineList.dataset.timelineBound === "1") return;
  els.timelineList.dataset.timelineBound = "1";

  els.timelineList.addEventListener("click", (e) => {
    const moreBtn = e.target.closest("[data-timeline-more]");
    if (moreBtn) {
      const step = Number(moreBtn.getAttribute("data-timeline-more") || "80");
      state.timelineVisibleLimit = (Number(state.timelineVisibleLimit) || 80) + (Number.isFinite(step) ? step : 80);
      renderTimeline(state.data?.events || []);
      return;
    }
    const jumpBtn = e.target.closest("[data-jump-task]");
    if (jumpBtn) {
      actions.jumpToTask(jumpBtn.getAttribute("data-jump-task"));
      return;
    }
    const overlapBtn = e.target.closest("[data-overlap-toggle]");
    if (overlapBtn) {
      const id = overlapBtn.getAttribute("data-overlap-toggle");
      if (state.expandedOverlaps.has(id)) state.expandedOverlaps.delete(id);
      else state.expandedOverlaps.add(id);
      renderTimeline(state.data?.events || []);
      return;
    }
    const dayBtn = e.target.closest("[data-day-toggle]");
    if (dayBtn) {
      const key = dayBtn.getAttribute("data-day-toggle");
      const i = state.collapsedDays.indexOf(key);
      if (i >= 0) state.collapsedDays.splice(i, 1);
      else state.collapsedDays.push(key);
      writeJson("concord.collapsedDays", state.collapsedDays);
      renderTimeline(state.data?.events || []);
      return;
    }
    const taskDayBtn = e.target.closest("[data-task-day-toggle]");
    if (taskDayBtn) {
      const key = taskDayBtn.getAttribute("data-task-day-toggle");
      const i = state.collapsedTaskDays.indexOf(key);
      if (i >= 0) state.collapsedTaskDays.splice(i, 1);
      else state.collapsedTaskDays.push(key);
      writeJson("concord.collapsedTaskDays", state.collapsedTaskDays);
      renderTimeline(state.data?.events || []);
      return;
    }
    const taskBtn = e.target.closest("[data-task-group-toggle]");
    if (taskBtn) {
      const key = taskBtn.getAttribute("data-task-group-toggle");
      const i = state.collapsedTaskStreams.indexOf(key);
      if (i >= 0) state.collapsedTaskStreams.splice(i, 1);
      else state.collapsedTaskStreams.push(key);
      writeJson("concord.collapsedTaskStreams", state.collapsedTaskStreams);
      renderTimeline(state.data?.events || []);
    }
  });
}

function buildTaskTimelineGroups(allEvents, filteredEvents) {
  const tasks = state.data?.tasks || [];
  const taskById = new Map(tasks.map((t) => [t.task_id, t]));
  const earliestEventIso = new Map();
  for (const ev of allEvents) {
    if (!ev.task_id || !ev.created_at) continue;
    const prev = earliestEventIso.get(ev.task_id);
    if (!prev || new Date(ev.created_at).getTime() < new Date(prev).getTime()) {
      earliestEventIso.set(ev.task_id, ev.created_at);
    }
  }

  const groupMap = new Map();
  for (const ev of filteredEvents) {
    const key = ev.task_id || "__unassigned__";
    let grp = groupMap.get(key);
    if (!grp) {
      const task = ev.task_id ? taskById.get(ev.task_id) || null : null;
      const startIso = task?.created_at || earliestEventIso.get(key) || ev.created_at || "";
      const parsedMs = startIso ? new Date(startIso).getTime() : NaN;
      grp = {
        key,
        task,
        startIso,
        startMs: Number.isNaN(parsedMs) ? 0 : parsedMs,
        items: [],
      };
      groupMap.set(key, grp);
    }
    grp.items.push(ev);
  }

  const groups = [...groupMap.values()];
  for (const g of groups) {
    g.items.sort((a, b) => {
      const ta = new Date(a.created_at || 0).getTime();
      const tb = new Date(b.created_at || 0).getTime();
      if (ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
  }

  groups.sort((a, b) => {
    if (a.key === "__unassigned__" && b.key !== "__unassigned__") return 1;
    if (b.key === "__unassigned__" && a.key !== "__unassigned__") return -1;
    if (a.startMs !== b.startMs) {
      return state.timelineTaskOrder === "asc" ? a.startMs - b.startMs : b.startMs - a.startMs;
    }
    return a.key.localeCompare(b.key);
  });

  return groups;
}

const TASK_DETAIL_ICON_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"' +
  ' stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2" y="2.5" width="12" height="11" rx="2"/>' +
  '<path d="M10 2.5v11"/><path d="M4.5 6h3"/><path d="M4.5 9h3"/></svg>';

function eventMatchesSelectedAgent(ev, taskById) {
  const selected = state.selectedAgent;
  if (!selected) return true;
  if (ev.agent_id === selected || ev.actor_agent_id === selected) return true;
  if (ev.detail && String(ev.detail).includes(selected)) return true;
  if (ev.task_id) {
    const t = taskById.get(ev.task_id);
    if (t) {
      if (
        t.agent_id === selected ||
        t.assigned_agent_id === selected ||
        t.owner === selected ||
        (Array.isArray(t.collaborators) && t.collaborators.some((c) => c && c.agent_id === selected)) ||
        (Array.isArray(t.contributions) && t.contributions.some((p) => p && p.author_agent_id === selected))
      ) {
        return true;
      }
    }
  }
  return false;
}

const TIMELINE_INITIAL_LIMIT = 80;
const TIMELINE_LOAD_STEP = 80;

function timelineFilterSignature() {
  return [
    state.selectedWorkspace || "",
    state.selectedChannel || "",
    state.selectedAgent || "",
    state.activityKind || "all",
    state.activityView || "time",
    state.timelineTaskOrder || "desc",
    String(state.filterText || "").trim(),
  ].join("\0");
}

export function renderTimeline(events) {
  ensureTaskPaginationStyles();
  bindTimelineEvents();
  const tlSig = timelineFilterSignature();
  if (state.timelineFilterSig !== tlSig) {
    state.timelineFilterSig = tlSig;
    state.timelineVisibleLimit = TIMELINE_INITIAL_LIMIT;
  }
  const taskById = new Map((state.data?.tasks || []).map((t) => [t.task_id, t]));
  const filtered = events.filter((ev) => {
    if (state.activityKind !== "all" && classifyEvent(ev) !== state.activityKind) return false;
    if (!eventMatchesSelectedAgent(ev, taskById)) return false;
    if (matchesFilter(ev)) return true;
    if (state.activityView === "task" && ev.task_id) {
      const t = taskById.get(ev.task_id);
      if (t && matchesFilter(t)) return true;
    }
    return false;
  });
  els.tabEventsCount.textContent = String(filtered.length);

  if (!filtered.length) {
    syncTimelineControlState([]);
    const emptyHtml = '<div class="empty">暂无符合条件的活动事件</div>';
    setHtmlIfChanged(els.timelineList, emptyHtml);
    return;
  }

  const limit = Math.max(TIMELINE_INITIAL_LIMIT, Number(state.timelineVisibleLimit) || TIMELINE_INITIAL_LIMIT);
  const visibleEvents = filtered.length > limit ? filtered.slice(0, limit) : filtered;
  const remainingCount = filtered.length - visibleEvents.length;

  const actorMap = taskAgentMap();
  let nextHtml = "";

  if (state.activityView === "task") {
    const groups = buildTaskTimelineGroups(events, visibleEvents);
    const visibleKeys = groups.map((g) => g.key);
    syncTimelineControlState(visibleKeys);

    const renderTaskGroupCard = (g) => {
      const collapsed = state.collapsedTaskStreams.includes(g.key);
      const t = g.task;
      const isUnassigned = g.key === "__unassigned__";
      const title = isUnassigned ? "未关联任务事件" : t?.title || g.key;
      const owner = t ? t.assigned_agent_id || t.agent_id || "" : actorMap.get(g.key) || "";
      const collabs = t ? (t.collaborators || []).filter((c) => c.agent_id && c.agent_id !== owner) : [];
      const collabStack = t ? collaboratorStackHtml(t) : "";
      const collabHtml = collabStack
        ? '<span class="stream-task-collabs">' +
          collabStack +
          '<span class="stream-task-collab-count">+' + collabs.length + " 协作</span></span>"
        : "";
      const statusHtml = isUnassigned
        ? '<span class="status-pill is-other"><span class="status-dot"></span>未关联</span>'
        : t
        ? statusPillHtml(t.status)
        : '<span class="status-pill is-other"><span class="status-dot"></span>历史任务</span>';
      const startLabel = g.startIso ? "开始 " + fmtShort(g.startIso) : "开始时间未知";

      return (
        '<section class="stream-task-group' + (collapsed ? " is-collapsed" : "") + '" data-task-group="' + esc(g.key) + '">' +
        '<div class="stream-task-head-wrap">' +
        '<button type="button" class="stream-task-head is-toggle" data-task-group-toggle="' + esc(g.key) + '"' +
        ' aria-expanded="' + (collapsed ? "false" : "true") + '">' +
        '<span class="stream-task-head-left">' +
        GROUP_CHEVRON_SVG +
        statusHtml +
        '<span class="stream-task-title-wrap">' +
        '<span class="stream-task-title" title="' + esc(title) + '">' + esc(title) + "</span>" +
        '<span class="stream-task-sub">' +
        (isUnassigned ? "" : '<span class="stream-task-id mono" title="' + esc(g.key) + '">' + esc(g.key) + "</span>") +
        (owner
          ? '<span class="stream-task-owner" title="' + esc(owner) + '">' + agentIconHtml(owner) + "<span>" + esc(agentShortName(owner)) + "</span></span>"
          : "") +
        collabHtml +
        "</span></span></span>" +
        '<span class="stream-task-head-right">' +
        '<span class="stream-task-start mono" title="开始时间: ' + esc(fmtFull(g.startIso)) + '">' + esc(startLabel) + "</span>" +
        '<span class="count mono">' + g.items.length + " 条</span>" +
        "</span></button>" +
        (isUnassigned
          ? ""
          : '<button type="button" class="stream-task-open" data-jump-task="' + esc(g.key) + '" aria-label="查看任务详情" title="查看任务详情">' + TASK_DETAIL_ICON_SVG + "</button>") +
        "</div>" +
        (collapsed
          ? ""
          : '<div class="stream-task-items">' + g.items.map((ev) => renderStreamItem(ev, actorMap, { showTaskLink: false })).join("") + "</div>") +
        "</section>"
      );
    };

    const dayGroups = [];
    let curDay = null;
    for (const g of groups) {
      const dk = g.startIso ? localDayKey(g.startIso) || "unknown" : "unknown";
      if (!curDay || curDay.key !== dk) {
        curDay = {
          key: dk,
          label: g.startIso ? fmtDayLabel(g.startIso) || "未知日期" : "未知日期",
          tasks: [],
        };
        dayGroups.push(curDay);
      }
      curDay.tasks.push(g);
    }

    nextHtml = dayGroups
      .map((dg) => {
        const dayCollapsed = state.collapsedTaskDays.includes(dg.key);
        return (
          '<section class="stream-day-group' + (dayCollapsed ? " is-collapsed" : "") + '" data-task-day="' + esc(dg.key) + '">' +
          '<button type="button" class="stream-day is-toggle" data-task-day-toggle="' + esc(dg.key) + '"' +
          ' aria-expanded="' + (dayCollapsed ? "false" : "true") + '">' +
          '<span class="stream-day-left">' + GROUP_CHEVRON_SVG + "<span>" + esc(dg.label) + "</span></span>" +
          '<span class="stream-day-count">' + dg.tasks.length + " 个任务</span>" +
          "</button>" +
          (dayCollapsed
            ? ""
            : '<div class="stream-day-items">' + dg.tasks.map(renderTaskGroupCard).join("") + "</div>") +
          "</section>"
        );
      })
      .join("");
  } else {
    syncTimelineControlState([]);
    const groups = [];
    let current = null;
    for (const ev of visibleEvents) {
      const dk = localDayKey(ev.created_at) || "unknown";
      if (!current || current.key !== dk) {
        current = { key: dk, label: fmtDayLabel(ev.created_at) || "未知日期", items: [] };
        groups.push(current);
      }
      current.items.push(ev);
    }

    nextHtml = groups
      .map((g) => {
        const collapsed = state.collapsedDays.includes(g.key);
        return (
          '<section class="stream-day-group' + (collapsed ? " is-collapsed" : "") + '" data-day="' + esc(g.key) + '">' +
          '<button type="button" class="stream-day is-toggle" data-day-toggle="' + esc(g.key) + '"' +
          ' aria-expanded="' + (collapsed ? "false" : "true") + '">' +
          '<span class="stream-day-left">' + GROUP_CHEVRON_SVG + "<span>" + esc(g.label) + "</span></span>" +
          '<span class="stream-day-count">' + g.items.length + " 条</span>" +
          "</button>" +
          (collapsed
            ? ""
            : '<div class="stream-day-items">' + g.items.map((ev) => renderStreamItem(ev, actorMap)).join("") + "</div>") +
          "</section>"
        );
      })
      .join("");
  }

  if (remainingCount > 0) {
    const nextBatch = Math.min(TIMELINE_LOAD_STEP, remainingCount);
    nextHtml +=
      '<div class="timeline-load-more-wrap">' +
      '<button type="button" class="timeline-load-more-btn" data-timeline-more="' +
      TIMELINE_LOAD_STEP +
      '">加载更早的 ' +
      nextBatch +
      " 条事件（已显示 " +
      visibleEvents.length +
      " / " +
      filtered.length +
      "）</button></div>";
  }

  setHtmlIfChanged(els.timelineList, nextHtml);
}

export function initTimelineControls() {
  const viewSeg = document.getElementById("timeline-view-seg");
  const sortSeg = document.getElementById("timeline-task-sort-seg");
  const toggleAllBtn = document.getElementById("timeline-toggle-all-btn");

  if (state.activityView !== "task") state.activityView = "time";
  if (state.timelineTaskOrder !== "asc") state.timelineTaskOrder = "desc";

  if (viewSeg) {
    viewSeg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activityView = btn.getAttribute("data-view") === "task" ? "task" : "time";
        writeText("concord.activityView", state.activityView);
        renderTimeline(state.data?.events || []);
      });
    });
  }

  if (sortSeg) {
    sortSeg.querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timelineTaskOrder = btn.getAttribute("data-sort") === "asc" ? "asc" : "desc";
        writeText("concord.timelineTaskOrder", state.timelineTaskOrder);
        renderTimeline(state.data?.events || []);
      });
    });
  }

  if (toggleAllBtn) {
    toggleAllBtn.addEventListener("click", () => {
      const keys = [...els.timelineList.querySelectorAll("[data-task-group-toggle]")]
        .map((el) => el.getAttribute("data-task-group-toggle"))
        .filter(Boolean);
      if (!keys.length) return;
      const allCollapsed = keys.every((k) => state.collapsedTaskStreams.includes(k));
      if (allCollapsed) {
        const removeSet = new Set(keys);
        state.collapsedTaskStreams = state.collapsedTaskStreams.filter((k) => !removeSet.has(k));
      } else {
        const set = new Set(state.collapsedTaskStreams);
        keys.forEach((k) => set.add(k));
        state.collapsedTaskStreams = [...set];
      }
      writeJson("concord.collapsedTaskStreams", state.collapsedTaskStreams);
      renderTimeline(state.data?.events || []);
    });
  }

  syncTimelineControlState([]);
}
