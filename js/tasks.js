// Task status badges, task table view, task detail context, and global slide-over drawer.
import { actions } from "./actions.js";
import { renderParagraphs } from "./markdown.js";
import { els, matchesFilter, state } from "./state.js";
import {
  agentIconHtml,
  agentShortName,
  badgeClass,
  esc,
  fmtDateTime,
  fmtFull,
  fmtRelativeTime,
  fmtTime,
} from "./utils.js";

const TASK_STATUS_META = {
  active: { cls: "is-active", label: "进行中", group: "active" },
  in_progress: { cls: "is-active", label: "进行中", group: "active" },
  review_ready: { cls: "is-review", label: "待审查", group: "review" },
  handoff: { cls: "is-review", label: "待审查", group: "review" },
  completed: { cls: "is-done", label: "已完成", group: "done" },
  complete: { cls: "is-done", label: "已完成", group: "done" },
  done: { cls: "is-done", label: "已完成", group: "done" },
  closed: { cls: "is-done", label: "已关闭", group: "done" },
  blocked: { cls: "is-blocked", label: "阻塞", group: "other" },
};

const GIT_BRANCH_SVG =
  '<svg class="branch-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/>' +
  '<path d="M6 8v8"/><path d="M18 10a4 4 0 0 1-4 4h-2a4 4 0 0 0-4 4"/></svg>';

const TASK_STATUS_PILLS = [
  ["all", "全部"],
  ["active", "进行中"],
  ["review", "待审查"],
  ["done", "已完成"],
];

export function taskStatusMeta(status) {
  const s = String(status || "");
  return TASK_STATUS_META[s] || { cls: "is-other", label: s || "—", group: "other" };
}

export function statusPillHtml(status) {
  const meta = taskStatusMeta(status);
  return '<span class="status-pill ' + meta.cls + '"><span class="status-dot"></span>' + esc(meta.label) + "</span>";
}

function branchPillHtml(branch) {
  if (!branch) return "";
  return (
    '<span class="task-branch" title="' + esc(branch) + '">' + GIT_BRANCH_SVG +
    "<span>" + esc(branch) + "</span></span>"
  );
}

// 任务是否在当前 Agent / 关键词筛选下可见
export function taskVisibleUnderFilters(task) {
  if (!task) return false;
  if (state.selectedAgent) {
    const owners = [task.agent_id, task.assigned_agent_id, task.owner].filter(Boolean);
    if (!owners.includes(state.selectedAgent)) return false;
  }
  return matchesFilter(task);
}

function renderTaskStatusPills(base) {
  const host = document.getElementById("task-status-filters");
  if (!host) return;
  const counts = { all: base.length, active: 0, review: 0, done: 0 };
  for (const t of base) {
    const g = taskStatusMeta(t.status).group;
    if (counts[g] != null) counts[g] += 1;
  }
  const nextPillsHtml = TASK_STATUS_PILLS.map(([key, label]) => {
    const on = state.taskStatusFilter === key;
    return (
      '<button type="button" class="pill' + (on ? " active" : "") + '" data-task-status="' + key + '"' +
      ' aria-pressed="' + (on ? "true" : "false") + '">' + label + " (" + counts[key] + ")</button>"
    );
  }).join("");
  if (host.dataset.lastHtml !== nextPillsHtml) {
    host.dataset.lastHtml = nextPillsHtml;
    host.innerHTML = nextPillsHtml;
    host.querySelectorAll("[data-task-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.taskStatusFilter = btn.getAttribute("data-task-status") || "all";
        renderTasks(state.data?.tasks || []);
      });
    });
  }
}

function renderChips(items) {
  if (!items || !items.length) return '<span class="hint">无</span>';
  return `<div class="chip-list">${items.map((x) => `<span class="chip mono">${esc(x)}</span>`).join("")}</div>`;
}

function renderBullets(items) {
  if (!items || !items.length) return '<span class="hint">无</span>';
  return `<ul class="plain-list">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
}

export function renderTaskDetail(task) {
  if (!task) {
    els.detailTitle.textContent = "Task Context";
    els.detailSubtitle.textContent = "请选择任务";
    const emptyHtml = '<div class="empty">点击任务以查看声明文件、Handoff、测试与风险记录。</div>';
    if (els.taskDetail.dataset.lastHtml !== emptyHtml) {
      els.taskDetail.dataset.lastHtml = emptyHtml;
      els.taskDetail.innerHTML = emptyHtml;
    }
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
          <div><div class="kv-label">变更摘要</div><div class="detail-summary md-body">${renderParagraphs(h.what_changed)}</div></div>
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

  const nextHtml = `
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
  if (els.taskDetail.dataset.lastHtml !== nextHtml) {
    els.taskDetail.dataset.lastHtml = nextHtml;
    els.taskDetail.innerHTML = nextHtml;
  }
}

export function renderTasks(tasks) {
  const base = tasks.filter(taskVisibleUnderFilters);
  renderTaskStatusPills(base);

  const filtered =
    state.taskStatusFilter === "all"
      ? base
      : base.filter((t) => taskStatusMeta(t.status).group === state.taskStatusFilter);

  els.tabTasksCount.textContent = String(filtered.length);

  if (!filtered.length) {
    const emptyTasksHtml = '<div class="empty">当前没有符合条件的任务</div>';
    if (els.tasksTableWrap.dataset.lastHtml !== emptyTasksHtml) {
      els.tasksTableWrap.dataset.lastHtml = emptyTasksHtml;
      els.tasksTableWrap.innerHTML = emptyTasksHtml;
    }
    if (!state.drawerOpen) renderTaskDetail(null);
    else renderTaskDetail(tasks.find((t) => t.task_id === state.selectedTaskId) || null);
    return;
  }

  if (!state.drawerOpen && (!state.selectedTaskId || !filtered.some((t) => t.task_id === state.selectedTaskId))) {
    state.selectedTaskId = filtered[0].task_id;
  }

  const nextTasksHtml = `
    <table>
      <thead>
        <tr>
          <th class="col-status">状态</th>
          <th>任务</th>
          <th class="col-owner">负责人</th>
          <th class="col-time">更新时间</th>
        </tr>
      </thead>
      <tbody>
        ${filtered
          .map((t) => {
            const sel = state.drawerOpen && t.task_id === state.selectedTaskId ? "selected" : "";
            const owner = t.assigned_agent_id || t.agent_id || "—";
            return `
              <tr class="task-row ${sel}" tabindex="0" data-task="${esc(t.task_id)}">
                <td class="col-status">${statusPillHtml(t.status)}</td>
                <td>
                  <div class="task-main-title" title="${esc(t.title)}">${esc(t.title)}</div>
                  <div class="task-main-meta">
                    <span class="task-id">${esc(t.task_id)}</span>
                    <span class="task-ver">v${esc(t.version)}</span>
                    ${branchPillHtml(t.branch)}
                  </div>
                </td>
                <td class="col-owner">
                  <span class="task-owner" title="${esc(owner)}">
                    <span class="task-owner-avatar">${agentIconHtml(owner)}</span>
                    <span class="task-owner-name">${esc(agentShortName(owner))}</span>
                  </span>
                </td>
                <td class="col-time">
                  <div class="task-time-cell">
                    <span class="task-rel-time" title="${esc(fmtFull(t.updated_at))}">${esc(fmtRelativeTime(t.updated_at))}</span>
                    <span class="task-row-chevron" aria-hidden="true">›</span>
                  </div>
                </td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;

  if (els.tasksTableWrap.dataset.lastHtml !== nextTasksHtml) {
    els.tasksTableWrap.dataset.lastHtml = nextTasksHtml;
    els.tasksTableWrap.innerHTML = nextTasksHtml;

    els.tasksTableWrap.querySelectorAll(".task-row").forEach((row) => {
      const select = () => {
        state.selectedTaskId = row.getAttribute("data-task");
        openDrawer();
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
  }

  const selectedTask =
    tasks.find((t) => t.task_id === state.selectedTaskId) ||
    filtered.find((t) => t.task_id === state.selectedTaskId) ||
    null;
  renderTaskDetail(selectedTask);
}

// 窄屏抽屉是全屏的，锁住背景滚动防止滚动穿透
function isNarrowScreen() {
  return window.matchMedia("(max-width: 640px)").matches;
}

function syncBodyScrollLock() {
  document.body.style.overflow = state.drawerOpen && isNarrowScreen() ? "hidden" : "";
}

function applyDrawerState() {
  const drawer = document.getElementById("task-drawer");
  const backdrop = document.getElementById("drawer-backdrop");
  if (!drawer) return;
  drawer.classList.toggle("is-open", state.drawerOpen);
  drawer.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
  if (backdrop) {
    backdrop.classList.toggle("is-open", state.drawerOpen);
    backdrop.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
  }
  syncBodyScrollLock();
}

export function openDrawer() {
  state.drawerOpen = true;
  applyDrawerState();
}

export function closeDrawer() {
  state.drawerOpen = false;
  applyDrawerState();
  if (state.activeTab === "tasks" && state.data) renderTasks(state.data.tasks || []);
}

export function initDrawer() {
  const closeBtn = document.getElementById("detail-close-btn");
  const backdrop = document.getElementById("drawer-backdrop");
  if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
  if (backdrop) backdrop.addEventListener("click", closeDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.drawerOpen) closeDrawer();
  });
  window.addEventListener("resize", syncBodyScrollLock);
  applyDrawerState();
}

// 原地复用右侧 Task Context 抽屉展示任务详情，不切换当前页签或清空筛选
export function jumpToTask(taskId) {
  if (!taskId) return;
  const tasks = state.data?.tasks || [];
  const target = tasks.find((t) => t.task_id === taskId) || null;
  state.selectedTaskId = taskId;
  renderTaskDetail(target);
  openDrawer();
  if (state.activeTab === "tasks" && state.data) {
    renderTasks(tasks);
  }
}
