// Task status badges, task table view, task detail context (with GitHub PR-style collaboration), and global slide-over drawer.
import { actions } from "./actions.js";
import { renderInlineMd, renderParagraphs } from "./markdown.js";
import { notifyConflictCoordinator, openPrActionModal, showConsoleToast } from "./console-actions.js";
import { openPostmortemModal } from "./postmortem.js";
import { els, matchesFilter, setHtmlIfChanged, state, writeFlag, writeText } from "./state.js";
import {
  TASK_PAGE_SIZES,
  ensureTaskPaginationStyles,
  renderTaskPagination,
  taskFilterSignature,
} from "./task-pagination.js";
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

const PR_STATUS_META = {
  open: { cls: "is-pr-open", label: "待评审", icon: "●" },
  approved: { cls: "is-pr-approved", label: "已批准", icon: "✓" },
  changes_requested: { cls: "is-pr-changes", label: "需修改", icon: "!" },
  merged: { cls: "is-pr-merged", label: "已合并", icon: "⎇" },
  closed: { cls: "is-pr-closed", label: "已关闭", icon: "×" },
};

const ROLE_META = {
  owner: { cls: "is-role-owner", label: "负责人" },
  maintainer: { cls: "is-role-maintainer", label: "维护者" },
  contributor: { cls: "is-role-contributor", label: "协作者" },
  reviewer: { cls: "is-role-reviewer", label: "评审者" },
};

const REVIEW_VERDICT_META = {
  approve: { cls: "is-verdict-approve", label: "批准" },
  request_changes: { cls: "is-verdict-changes", label: "要求修改" },
  comment: { cls: "is-verdict-comment", label: "评论" },
};

const UPDATE_KIND_META = {
  progress: { cls: "is-kind-progress", label: "进度" },
  update: { cls: "is-kind-progress", label: "更新" },
  milestone: { cls: "is-kind-done", label: "里程碑" },
  decision: { cls: "is-kind-done", label: "决策" },
  done: { cls: "is-kind-done", label: "完成" },
  complete: { cls: "is-kind-done", label: "完成" },
  completed: { cls: "is-kind-done", label: "完成" },
  blocker: { cls: "is-kind-danger", label: "阻塞" },
  blocked: { cls: "is-kind-danger", label: "阻塞" },
  error: { cls: "is-kind-danger", label: "异常" },
  risk: { cls: "is-kind-danger", label: "风险" },
  warning: { cls: "is-kind-warn", label: "注意" },
  warn: { cls: "is-kind-warn", label: "注意" },
  note: { cls: "is-kind-note", label: "备注" },
  review: { cls: "is-kind-review", label: "审查" },
  handoff: { cls: "is-kind-review", label: "交接" },
};

const UPDATES_INITIAL_LIMIT = 15;
const UPDATE_COLLAPSE_CHARS = 420;
const UPDATE_COLLAPSE_LINES = 8;

function updateKindMeta(kind) {
  const key = String(kind || "progress").trim().toLowerCase();
  return UPDATE_KIND_META[key] || { cls: "is-kind-other", label: kind || "更新" };
}

function splitUpdateLeadTitle(raw) {
  const text = String(raw ?? "");
  const m = /^\s*【([^】\n]{2,120})】\s*([\s\S]*)$/.exec(text);
  if (m && m[2].trim()) {
    return { title: m[1].trim(), body: m[2] };
  }
  return { title: "", body: text };
}

function updateItemKey(taskId, u, idx) {
  return `${taskId}::${u.id ?? idx}`;
}

function isLongUpdate(text) {
  const s = String(text || "");
  if (s.length > UPDATE_COLLAPSE_CHARS) return true;
  return s.split(/\r?\n/).length > UPDATE_COLLAPSE_LINES;
}

function renderUpdatesSection(task) {
  const updates = task.updates || [];
  if (!updates.length) {
    return `
      <div class="updates-section">
        <div class="updates-section-head">
          <div class="kv-label">进度更新（Updates）</div>
        </div>
        <div class="updates-empty hint">暂无进度更新</div>
      </div>
    `;
  }

  const showAll = state.showAllUpdatesForTask.has(task.task_id);
  const visible = showAll ? updates : updates.slice(0, UPDATES_INITIAL_LIMIT);
  const hiddenCount = Math.max(0, updates.length - visible.length);
  const countLabel = hiddenCount > 0
    ? `显示最新 ${visible.length} / ${updates.length} 条`
    : `${updates.length} 条记录`;

  const itemsHtml = visible
    .map((u, idx) => {
      const km = updateKindMeta(u.kind);
      const agent = u.agent || u.agent_id || task.assigned_agent_id || task.agent_id || "";
      const key = updateItemKey(task.task_id, u, idx);
      const { title, body } = splitUpdateLeadTitle(u.content);
      const canCollapse = idx > 0 && isLongUpdate(body);
      const isExpanded = !canCollapse || state.expandedUpdates.has(key);
      const relTime = fmtRelativeTime(u.created_at);
      const clockTime = fmtTime(u.created_at);
      const fullTime = fmtFull(u.created_at);
      const timeLabel = relTime && clockTime && relTime !== clockTime
        ? `${relTime} · ${clockTime}`
        : (clockTime || relTime || "—");

      return `
        <article class="update-item ${idx === 0 ? "is-latest" : ""}">
          <div class="update-rail" aria-hidden="true">
            <span class="update-dot ${km.cls}"></span>
            <span class="update-line"></span>
          </div>
          <div class="update-card">
            <header class="update-card-head">
              <div class="update-card-actor">
                ${
                  agent
                    ? `<span class="update-agent" title="${esc(agent)}">${agentIconHtml(agent)}<span class="update-agent-name">${esc(agentShortName(agent))}</span></span>`
                    : `<span class="update-agent-name hint">系统</span>`
                }
                <span class="update-kind-pill ${km.cls}" title="${esc(u.kind || "")}">${esc(km.label)}</span>
                ${idx === 0 ? '<span class="update-latest-pill">最新</span>' : ""}
              </div>
              <time class="update-time mono" title="${esc(fullTime)}">${esc(timeLabel)}</time>
            </header>
            ${title ? `<div class="update-lead-title">${renderInlineMd(title)}</div>` : ""}
            <div class="update-card-body detail-summary md-body${isExpanded ? "" : " is-collapsed"}">${renderParagraphs(body)}</div>
            ${
              canCollapse
                ? `<button type="button" class="update-toggle-btn" data-update-expand="${esc(key)}" aria-expanded="${isExpanded ? "true" : "false"}">${isExpanded ? "收起内容" : "展开全文"}</button>`
                : ""
            }
          </div>
        </article>
      `;
    })
    .join("");

  const moreBtnHtml = hiddenCount > 0
    ? `<button type="button" class="updates-more-btn" data-updates-more="${esc(task.task_id)}">展开其余 ${hiddenCount} 条历史更新</button>`
    : (updates.length > UPDATES_INITIAL_LIMIT
        ? `<button type="button" class="updates-more-btn" data-updates-less="${esc(task.task_id)}">收起历史更新（仅看最新 ${UPDATES_INITIAL_LIMIT} 条）</button>`
        : "");

  return `
    <section class="updates-section" aria-label="进度更新">
      <div class="updates-section-head">
        <div class="kv-label">进度更新（Updates）</div>
        <span class="updates-count mono hint">${esc(countLabel)}</span>
      </div>
      <div class="updates-feed">${itemsHtml}</div>
      ${moreBtnHtml}
    </section>
  `;
}

const GIT_BRANCH_SVG =
  '<svg class="branch-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="8" r="2"/>' +
  '<path d="M6 8v8"/><path d="M18 10a4 4 0 0 1-4 4h-2a4 4 0 0 0-4 4"/></svg>';

const GIT_PR_SVG =
  '<svg class="pr-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="4.5" cy="3.5" r="1.75"/><circle cx="4.5" cy="12.5" r="1.75"/><circle cx="11.5" cy="12.5" r="1.75"/>' +
  '<path d="M4.5 5.25v5.5"/><path d="M11.5 10.75V6.5a2 2 0 0 0-2-2H7.5"/><path d="M9 3 7.25 4.5 9 6"/></svg>';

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

function prSummaryPillHtml(task) {
  const prs = task.contributions || [];
  if (!prs.length) return "";
  const changes = prs.filter((p) => p.status === "changes_requested").length;
  const approved = prs.filter((p) => p.status === "approved").length;
  const open = prs.filter((p) => p.status === "open").length;
  const merged = prs.filter((p) => p.status === "merged").length;

  let cls = "is-pr-merged";
  let text = `${merged} 已合并`;
  if (changes > 0) {
    cls = "is-pr-changes";
    text = `${changes} 需修改`;
  } else if (approved > 0) {
    cls = "is-pr-approved";
    text = `${approved} 可合并`;
  } else if (open > 0) {
    cls = "is-pr-open";
    text = `${open} 待审`;
  } else if (merged === 0) {
    cls = "is-pr-closed";
    text = `${prs.length} 已关闭`;
  }
  const title = `共 ${prs.length} 个协作 PR（待审 ${open} · 需修改 ${changes} · 已批准 ${approved} · 已合并 ${merged}）`;
  return (
    '<span class="task-pr-pill ' + cls + '" title="' + esc(title) + '">' +
    GIT_PR_SVG + "<span>PR · " + esc(text) + "</span></span>"
  );
}

export function collaboratorStackHtml(task) {
  const owner = task.assigned_agent_id || task.agent_id || "";
  const collabs = (task.collaborators || []).filter((c) => c.agent_id && c.agent_id !== owner);
  if (!collabs.length) return "";
  const shown = collabs.slice(0, 3);
  const extra = collabs.length - shown.length;
  const names = collabs.map((c) => `${agentShortName(c.agent_id)} (${ROLE_META[c.role]?.label || c.role})`).join("、");
  return (
    '<span class="collab-avatar-stack" title="协作者: ' + esc(names) + '">' +
    shown
      .map((c) => '<span class="collab-mini-avatar">' + agentIconHtml(c.agent_id) + "</span>")
      .join("") +
    (extra > 0 ? `<span class="collab-mini-more">+${extra}</span>` : "") +
    "</span>"
  );
}

// 任务是否在当前 Agent / 关键词筛选下可见
export function taskVisibleUnderFilters(task) {
  if (!task) return false;
  const sel = state.selectedAgent;
  if (sel) {
    const matchOwner =
      task.agent_id === sel || task.assigned_agent_id === sel || task.owner === sel;
    const matchCollab =
      !matchOwner &&
      Array.isArray(task.collaborators) &&
      task.collaborators.some((c) => c && c.agent_id === sel);
    const matchPr =
      !matchOwner &&
      !matchCollab &&
      Array.isArray(task.contributions) &&
      task.contributions.some((p) => p && p.author_agent_id === sel);
    if (!matchOwner && !matchCollab && !matchPr) return false;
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
  if (setHtmlIfChanged(host, nextPillsHtml)) {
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

function renderCollaboratorsSection(task) {
  const owner = task.assigned_agent_id || task.agent_id || "";
  const collabs = task.collaborators || [];
  if (!collabs.length && !owner) return "";

  const members = [];
  if (owner) {
    members.push({
      agent_id: owner,
      role: "owner",
      branch: task.branch || null,
    });
  }
  for (const c of collabs) {
    if (c.agent_id === owner) continue;
    members.push(c);
  }

  return `
    <div class="collab-section">
      <div class="kv-label">任务协作成员（${members.length}）</div>
      <div class="collab-roster">
        ${members
          .map((m) => {
            const roleMeta = ROLE_META[m.role] || { cls: "is-role-contributor", label: m.role || "协作者" };
            return `
              <div class="collab-member" title="${esc(m.agent_id)}">
                <span class="collab-member-avatar">${agentIconHtml(m.agent_id)}</span>
                <span class="collab-member-name">${esc(agentShortName(m.agent_id))}</span>
                <span class="role-badge ${roleMeta.cls}">${esc(roleMeta.label)}</span>
                ${m.branch ? `<span class="collab-member-branch mono" title="${esc(m.branch)}">${GIT_BRANCH_SVG}<span>${esc(m.branch)}</span></span>` : ""}
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function renderPrCard(pr, taskId) {
  const statusMeta = PR_STATUS_META[pr.status] || { cls: "is-pr-open", label: pr.status || "open", icon: "●" };
  const summary = pr.review_summary || {};
  const approvedBy = summary.approved_by || [];
  const changesBy = summary.changes_requested_by || [];
  const reviews = pr.reviews || [];

  let gateBadge = "";
  if (pr.status === "merged") {
    const merger = pr.merged_by_agent_id ? agentShortName(pr.merged_by_agent_id) : "owner";
    const mergeVer = pr.merge_commit_version ? ` → v${pr.merge_commit_version}` : "";
    gateBadge = `<span class="pr-gate-chip is-merged">已由 ${esc(merger)} 合并${esc(mergeVer)}</span>`;
  } else if (pr.status === "closed") {
    const reason = pr.close_reason ? ` · ${pr.close_reason}` : "";
    gateBadge = `<span class="pr-gate-chip is-closed">已关闭${esc(reason)}</span>`;
  } else if (changesBy.length > 0) {
    gateBadge = `<span class="pr-gate-chip is-blocked">待修改 · ${esc(changesBy.map(agentShortName).join("、"))}</span>`;
  } else if (approvedBy.length > 0) {
    gateBadge = `<span class="pr-gate-chip is-ready">已批准 · 可合并 (${approvedBy.length})</span>`;
  } else {
    gateBadge = '<span class="pr-gate-chip is-open">等待评审 / 可合并</span>';
  }

  let testGateBadge = "";
  const testGate = summary.test_gate || null;
  if (!["merged", "closed"].includes(pr.status) && testGate) {
    if (testGate.status === "passed") {
      testGateBadge = `<span class="pr-gate-chip is-test-pass" title="${esc(testGate.reason || "")}">✓ 测试凭证 (${esc(testGate.test_count)})</span>`;
    } else if (testGate.status === "failed") {
      testGateBadge = `<span class="pr-gate-chip is-test-fail" title="${esc(testGate.reason || "")}">✕ 测试失败 (${esc((testGate.failing_entries || []).length)})</span>`;
    } else {
      testGateBadge = `<span class="pr-gate-chip is-test-missing" title="${esc(testGate.reason || "")}">⚠ 缺少测试凭证</span>`;
    }
  }

  const reviewersHtml =
    approvedBy.length || changesBy.length
      ? `
        <div class="pr-reviewers-row">
          ${approvedBy
            .map(
              (a) =>
                `<span class="pr-reviewer-pill is-verdict-approve" title="${esc(a)}">✓ ${esc(agentShortName(a))}</span>`,
            )
            .join("")}
          ${changesBy
            .map(
              (a) =>
                `<span class="pr-reviewer-pill is-verdict-changes" title="${esc(a)}">! ${esc(agentShortName(a))}</span>`,
            )
            .join("")}
        </div>
      `
      : "";

  const reviewsHtml = reviews.length
    ? `
      <div class="pr-reviews">
        <div class="pr-sub-label">评审记录（${reviews.length}）</div>
        <div class="pr-review-list">
          ${reviews
            .map((rv) => {
              const vm = REVIEW_VERDICT_META[rv.verdict] || { cls: "is-verdict-comment", label: rv.verdict };
              return `
                <div class="pr-review-item">
                  <div class="pr-review-head">
                    <span class="pr-review-author" title="${esc(rv.reviewer_agent_id)}">
                      ${agentIconHtml(rv.reviewer_agent_id)}
                      <span>${esc(agentShortName(rv.reviewer_agent_id))}</span>
                    </span>
                    <span class="pr-verdict-badge ${vm.cls}">${esc(vm.label)}</span>
                    <span class="mono hint">@rev ${esc(rv.revision)}</span>
                    <span class="mono hint pr-review-time" title="${esc(fmtFull(rv.created_at))}">${esc(fmtRelativeTime(rv.created_at))}</span>
                  </div>
                  <div class="pr-review-comment">${esc(rv.comment)}</div>
                </div>
              `;
            })
            .join("")}
        </div>
      </div>
    `
    : "";

  return `
    <article class="pr-card ${statusMeta.cls}" data-pr-number="${esc(pr.pr_number)}">
      <div class="pr-card-head">
        <div class="pr-card-title-row">
          <span class="pr-number mono">#${esc(pr.pr_number)}</span>
          <span class="pr-title">${esc(pr.title)}</span>
        </div>
        <span class="pr-status-pill ${statusMeta.cls}">${statusMeta.icon} ${esc(statusMeta.label)}</span>
      </div>
      <div class="pr-card-meta">
        <span class="pr-author" title="${esc(pr.author_agent_id)}">
          ${agentIconHtml(pr.author_agent_id)}
          <span>${esc(agentShortName(pr.author_agent_id))}</span>
        </span>
        <span class="mono hint">rev ${esc(pr.revision)} · base v${esc(pr.base_version)}</span>
        ${pr.branch ? branchPillHtml(pr.branch) : ""}
        <span class="mono hint pr-meta-time" title="${esc(fmtFull(pr.updated_at || pr.created_at))}">${esc(fmtRelativeTime(pr.updated_at || pr.created_at))}</span>
      </div>
      <div class="pr-review-bar">
        ${gateBadge}
        ${testGateBadge}
        ${reviewersHtml}
      </div>
      <div class="pr-card-body">
        <div class="detail-summary md-body">${renderParagraphs(pr.what_changed)}</div>
        ${(pr.changed_files || []).length ? `<div class="pr-field"><div class="pr-sub-label">改动文件</div>${renderChips(pr.changed_files)}</div>` : ""}
        ${(pr.tests_run || []).length ? `<div class="pr-field"><div class="pr-sub-label">已运行测试</div>${renderBullets(pr.tests_run)}</div>` : ""}
        ${(pr.decisions || []).length ? `<div class="pr-field"><div class="pr-sub-label">关键决策</div>${renderBullets(pr.decisions)}</div>` : ""}
        ${(pr.known_risks || []).length ? `<div class="pr-field"><div class="pr-sub-label">已知风险</div>${renderBullets(pr.known_risks)}</div>` : ""}
      </div>
      ${reviewsHtml}
      ${
        !["merged", "closed"].includes(pr.status)
          ? `<div class="pr-hitl-actions" data-pr-task="${esc(taskId)}" data-pr-num="${esc(pr.pr_number)}" data-pr-title="${esc(pr.title || "")}">
               <button type="button" class="btn btn-sm pr-act-approve" data-pr-action="approve">✓ Approve</button>
               <button type="button" class="btn btn-sm pr-act-changes" data-pr-action="request_changes">✕ Request Changes</button>
               <button type="button" class="btn btn-sm btn-primary pr-act-merge" data-pr-action="merge">⛙ Merge</button>
             </div>`
          : ""
      }
    </article>
  `;
}

function renderContributionsSection(task) {
  const prs = task.contributions || [];
  const openCount = prs.filter((p) => !["merged", "closed"].includes(p.status)).length;
  const mergedCount = prs.filter((p) => p.status === "merged").length;

  if (!prs.length) {
    return `
      <div class="pr-section">
        <div class="kv-label">协作提案 / Pull Requests</div>
        <div class="hint">暂无协作 PR 提案（可通过 <code>collaborate_work</code> 提交与评审）</div>
      </div>
    `;
  }

  const statsText = `${prs.length} 个提案 · ${openCount} 进行中 · ${mergedCount} 已合并`;
  return `
    <div class="pr-section">
      <div class="pr-section-head">
        <div class="kv-label">协作提案 / Pull Requests</div>
        <span class="mono hint">${esc(statsText)}</span>
      </div>
      <div class="pr-list">
        ${prs.map((p) => renderPrCard(p, task.task_id)).join("")}
      </div>
    </div>
  `;
}

export function renderTaskDetail(task) {
  if (!task) {
    els.detailTitle.textContent = "Task Context";
    els.detailSubtitle.textContent = "请选择任务";
    const emptyHtml = '<div class="empty">点击任务以查看协作者、PR 提案评审、声明文件与交接记录。</div>';
    setHtmlIfChanged(els.taskDetail, emptyHtml);
    return;
  }

  els.detailTitle.textContent = task.title;
  const prCount = (task.contributions || []).length;
  const collabCount = (task.collaborators || []).length;
  const subParts = [`${task.task_id}`, `v${task.version}`];
  if (collabCount > 0) subParts.push(`${collabCount} 协作`);
  if (prCount > 0) subParts.push(`${prCount} PR`);
  els.detailSubtitle.textContent = subParts.join(" · ");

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
    ${renderCollaboratorsSection(task)}
    <div><div class="kv-label">声明范围（Expected Files）</div>${renderChips(task.expected_files)}</div>
    ${(task.modules || []).length ? `<div><div class="kv-label">模块（Modules）</div>${renderChips(task.modules)}</div>` : ""}
    ${renderContributionsSection(task)}
    <div><div class="kv-label">Handoffs / 交接记录</div>${handoffsHtml}</div>
    ${renderUpdatesSection(task)}
  `;
  setHtmlIfChanged(els.taskDetail, nextHtml);
}


function splitFilePath(fullPath) {
  const raw = String(fullPath || "");
  const idx = raw.lastIndexOf("/");
  if (idx < 0) return { basename: raw, dirname: "" };
  return {
    basename: raw.slice(idx + 1) || raw,
    dirname: raw.slice(0, idx),
  };
}

function syncHeatmapSwitchUI() {
  const sw = document.getElementById("sw-heatmap");
  if (sw) sw.classList.toggle("is-on", Boolean(state.heatmapExpanded));
}

function renderFileHeatmap(heatmap) {
  const host = document.getElementById("file-heatmap-panel");
  if (!host) return;
  const files = heatmap?.files || [];
  if (!files.length) {
    host.classList.add("hidden");
    setHtmlIfChanged(host, "");
    return;
  }
  host.classList.remove("hidden");
  const conflictCount = Number(heatmap?.conflict_count || 0);
  const expanded = Boolean(state.heatmapExpanded);
  host.classList.toggle("is-expanded", expanded);
  host.classList.toggle("has-conflicts", conflictCount > 0);
  const topFiles = files.slice(0, 8);
  const maxHeat = Math.max(...topFiles.map((f) => Number(f.heat_score || 1)), 1);

  const nextHtml = `
    <div class="heatmap-head" role="button" tabindex="0" data-hm-toggle="1" aria-expanded="${expanded ? "true" : "false"}">
      <div class="heatmap-title-wrap">
        <span class="heatmap-head-icon${conflictCount > 0 ? " is-hot" : ""}" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M7.13 2.5a1 1 0 0 1 1.74 0l5.2 9A1 1 0 0 1 13.2 13H2.8a1 1 0 0 1-.87-1.5l5.2-9Z"></path>
            <path d="M8 6v3"></path>
            <circle cx="8" cy="11" r="0.6" fill="currentColor" stroke="none"></circle>
          </svg>
        </span>
        <span class="heatmap-title">文件冲突热力图</span>
        <span class="heatmap-count ${conflictCount > 0 ? "is-hot" : ""}">
          ${conflictCount > 0 ? `${conflictCount} 个高风险重叠文件` : `${files.length} 个活跃改动文件`}
        </span>
      </div>
      <div class="heatmap-head-right">
        <span class="heatmap-toggle-label">${expanded ? "收起" : "展开"}</span>
        <svg class="heatmap-chevron${expanded ? " is-open" : ""}" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 6l4 4 4-4"></path>
        </svg>
      </div>
    </div>
    <div class="heatmap-list${expanded ? "" : " hidden"}">
      ${(expanded ? topFiles : [])
        .map((f) => {
          const sev = f.severity || "normal";
          const pct = Math.min(100, Math.max(18, Math.round(((f.heat_score || 1) / maxHeat) * 100)));
          const sevLabel = sev === "critical" ? "高冲突" : sev === "warning" ? "并行预警" : "独占";
          const { basename, dirname } = splitFilePath(f.file);
          const taskChips = (f.tasks || [])
            .map(
              (tk) =>
                `<button type="button" class="heatmap-task-chip" data-hm-jump="${esc(tk.task_id)}" title="${esc(tk.title || tk.task_id)}">${esc(tk.task_id)}</button>`,
            )
            .join("");
          const prChips = (f.open_prs || [])
            .map((p) => `<span class="heatmap-pr-chip mono">${esc(p.task_id)}#${esc(p.pr_number)}</span>`)
            .join("");
          const agentNames = (f.agents || []).map((a) => agentShortName(a)).join(" · ");
          const showNotify = sev === "critical" || sev === "warning";
          const taskIdsCsv = (f.tasks || []).map((tk) => tk.task_id).join(",");
          const prRefsCsv = (f.open_prs || []).map((p) => `${p.task_id} PR #${p.pr_number}`).join(",");
          return `
            <div class="heatmap-row is-sev-${esc(sev)}">
              <div class="heatmap-file-col">
                <span class="heatmap-sev-badge is-sev-${esc(sev)}">${esc(sevLabel)}</span>
                <div class="heatmap-file-text" title="${esc(f.file)}">
                  <code class="heatmap-file-name">${esc(basename)}</code>
                  ${dirname ? `<code class="heatmap-file-dir">${esc(dirname)}</code>` : ""}
                </div>
                <div class="heatmap-bar-track" title="热度评分 ${esc(f.heat_score)}">
                  <div class="heatmap-bar-fill is-sev-${esc(sev)}" style="width:${pct}%"></div>
                </div>
              </div>
              <div class="heatmap-meta-col">
                <div class="heatmap-chips">${taskChips}${prChips}</div>
                <span class="hint heatmap-agents" title="${esc((f.agents || []).join(", "))}">${esc(agentNames || "—")}</span>
                ${
                  showNotify
                    ? `<button type="button" class="btn btn-sm heatmap-notify-btn"
                         data-hm-notify="1"
                         data-hm-file="${esc(f.file)}"
                         data-hm-tasks="${esc(taskIdsCsv)}"
                         data-hm-prs="${esc(prRefsCsv)}"
                         data-hm-coord="${esc(f.coordinator_agent_id || "")}">
                         <svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5.5a4 4 0 0 0-8 0c0 4-1.5 5.5-1.5 5.5h11S12 9.5 12 5.5Z"></path><path d="M9.15 13.5a1.35 1.35 0 0 1-2.3 0"></path></svg>
                         <span>提醒主控</span>
                       </button>`
                    : ""
                }
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;

  setHtmlIfChanged(host, nextHtml);
  syncHeatmapSwitchUI();

  if (!host.dataset.hmBound) {
    host.dataset.hmBound = "1";
    const toggleHeatmap = () => {
      state.heatmapExpanded = !state.heatmapExpanded;
      writeFlag("concord.heatmapExpanded", state.heatmapExpanded);
      renderFileHeatmap(state.data?.file_heatmap || null);
    };
    host.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.closest("[data-hm-toggle]")) {
        e.preventDefault();
        toggleHeatmap();
      }
    });
    host.addEventListener("click", async (e) => {
      const toggleHead = e.target.closest("[data-hm-toggle]");
      if (toggleHead) {
        toggleHeatmap();
        return;
      }
      const jumpBtn = e.target.closest("[data-hm-jump]");
      if (jumpBtn) {
        const tid = jumpBtn.getAttribute("data-hm-jump");
        if (tid) jumpToTask(tid);
        return;
      }
      const notifyBtn = e.target.closest("[data-hm-notify]");
      if (notifyBtn) {
        const filePath = notifyBtn.getAttribute("data-hm-file") || "";
        const taskIds = (notifyBtn.getAttribute("data-hm-tasks") || "").split(",").filter(Boolean);
        const openPrs = (notifyBtn.getAttribute("data-hm-prs") || "").split(",").filter(Boolean);
        const coord = notifyBtn.getAttribute("data-hm-coord") || "";
        notifyBtn.disabled = true;
        try {
          await notifyConflictCoordinator({
            filePath,
            tasks: taskIds,
            openPrs,
            coordinatorAgentId: coord,
          });
        } catch (err) {
          showConsoleToast(`提醒失败：${err.message || err}`, { isError: true });
        } finally {
          notifyBtn.disabled = false;
        }
      }
    });
  }
}

function bindTasksTableEvents() {
  const host = els.tasksTableWrap;
  if (!host || host.dataset.tasksTableBound === "1") return;
  host.dataset.tasksTableBound = "1";

  const selectRow = (row) => {
    const taskId = row?.getAttribute("data-task");
    if (!taskId) return;
    state.selectedTaskId = taskId;
    openDrawer();
    renderTasks(state.data?.tasks || []);
  };

  host.addEventListener("click", (e) => {
    const pageBtn = e.target.closest("[data-task-page]");
    if (pageBtn) {
      if (pageBtn.disabled) return;
      const nextPage = Number(pageBtn.getAttribute("data-task-page") || "1");
      if (Number.isFinite(nextPage) && nextPage >= 1 && nextPage !== state.taskPage) {
        state.taskPage = nextPage;
        renderTasks(state.data?.tasks || []);
        if (typeof host.scrollIntoView === "function") {
          host.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }
      return;
    }

    const sizeBtn = e.target.closest("[data-task-page-size]");
    if (sizeBtn) {
      const nextSize = Number(sizeBtn.getAttribute("data-task-page-size") || "25");
      if (TASK_PAGE_SIZES.includes(nextSize) && nextSize !== state.taskPageSize) {
        state.taskPageSize = nextSize;
        state.taskPage = 1;
        writeText("concord.taskPageSize", String(nextSize));
        renderTasks(state.data?.tasks || []);
      }
      return;
    }

    const row = e.target.closest(".task-row[data-task]");
    if (row) selectRow(row);
  });

  host.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target.closest(".task-row[data-task]");
    if (!row) return;
    e.preventDefault();
    selectRow(row);
  });
}

export function renderTasks(tasks) {
  ensureTaskPaginationStyles();
  bindTasksTableEvents();
  renderFileHeatmap(state.data?.file_heatmap || null);
  const base = tasks.filter(taskVisibleUnderFilters);
  renderTaskStatusPills(base);

  const filtered =
    state.taskStatusFilter === "all"
      ? base
      : base.filter((t) => taskStatusMeta(t.status).group === state.taskStatusFilter);

  els.tabTasksCount.textContent = String(filtered.length);

  const filterSig = taskFilterSignature();
  if (state.taskPageFilterSig !== filterSig) {
    state.taskPageFilterSig = filterSig;
    state.taskPage = 1;
  }

  if (!filtered.length) {
    const emptyTasksHtml = '<div class="empty">当前没有符合条件的任务</div>';
    setHtmlIfChanged(els.tasksTableWrap, emptyTasksHtml);
    if (state.drawerOpen) {
      renderTaskDetail(tasks.find((t) => t.task_id === state.selectedTaskId) || null);
    }
    return;
  }

  const pageSize = TASK_PAGE_SIZES.includes(state.taskPageSize) ? state.taskPageSize : 25;
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(Math.max(1, Number(state.taskPage) || 1), totalPages);
  state.taskPage = currentPage;

  const startIdx = (currentPage - 1) * pageSize;
  const pageItems = filtered.slice(startIdx, startIdx + pageSize);

  if (!state.drawerOpen && (!state.selectedTaskId || !filtered.some((t) => t.task_id === state.selectedTaskId))) {
    state.selectedTaskId = pageItems[0]?.task_id || filtered[0].task_id;
  }

  const nextTasksHtml = `
    <table>
      <thead>
        <tr>
          <th class="col-status">状态</th>
          <th>任务</th>
          <th class="col-owner">负责人 / 协作</th>
          <th class="col-time">更新时间</th>
        </tr>
      </thead>
      <tbody>
        ${pageItems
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
                    ${prSummaryPillHtml(t)}
                  </div>
                </td>
                <td class="col-owner">
                  <div class="task-owner-wrap">
                    <span class="task-owner" title="${esc(owner)}">
                      <span class="task-owner-avatar">${agentIconHtml(owner)}</span>
                      <span class="task-owner-name">${esc(agentShortName(owner))}</span>
                    </span>
                    ${collaboratorStackHtml(t)}
                  </div>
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
    ${renderTaskPagination(filtered.length, currentPage, pageSize, totalPages)}
  `;

  setHtmlIfChanged(els.tasksTableWrap, nextTasksHtml);

  if (state.drawerOpen) {
    const selectedTask =
      tasks.find((t) => t.task_id === state.selectedTaskId) ||
      filtered.find((t) => t.task_id === state.selectedTaskId) ||
      null;
    renderTaskDetail(selectedTask);
  }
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

function bindTaskDetailEvents() {
  const host = els.taskDetail;
  if (!host || host.dataset.detailEventsBound === "1") return;
  host.dataset.detailEventsBound = "1";

  host.addEventListener("click", (e) => {
    const expandBtn = e.target.closest("[data-update-expand]");
    if (expandBtn) {
      const key = expandBtn.getAttribute("data-update-expand");
      if (state.expandedUpdates.has(key)) state.expandedUpdates.delete(key);
      else state.expandedUpdates.add(key);
      const task = (state.data?.tasks || []).find((t) => t.task_id === state.selectedTaskId) || null;
      renderTaskDetail(task);
      return;
    }
    const moreBtn = e.target.closest("[data-updates-more]");
    if (moreBtn) {
      state.showAllUpdatesForTask.add(moreBtn.getAttribute("data-updates-more"));
      const task = (state.data?.tasks || []).find((t) => t.task_id === state.selectedTaskId) || null;
      renderTaskDetail(task);
      return;
    }
    const lessBtn = e.target.closest("[data-updates-less]");
    if (lessBtn) {
      state.showAllUpdatesForTask.delete(lessBtn.getAttribute("data-updates-less"));
      const task = (state.data?.tasks || []).find((t) => t.task_id === state.selectedTaskId) || null;
      renderTaskDetail(task);
    }
  });
}

export function initDrawer() {
  const closeBtn = document.getElementById("detail-close-btn");
  if (els.taskDetailBody && !els.taskDetailBody.dataset.hitlBound) {
    els.taskDetailBody.dataset.hitlBound = "1";
    els.taskDetailBody.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-pr-action]");
      if (!btn) return;
      const bar = btn.closest(".pr-hitl-actions");
      if (!bar) return;
      const taskId = bar.getAttribute("data-pr-task") || "";
      const prNumber = Number(bar.getAttribute("data-pr-num") || "0");
      const prTitle = bar.getAttribute("data-pr-title") || "";
      const mode = btn.getAttribute("data-pr-action") || "approve";
      if (!taskId || !prNumber) return;
      const taskObj = (state.data?.tasks || []).find((item) => item.task_id === taskId);
      const prObj = (taskObj?.contributions || []).find((item) => Number(item.pr_number) === prNumber);
      openPrActionModal({
        taskId,
        prNumber,
        prTitle,
        mode,
        reviewSummary: prObj?.review_summary || null,
      });
    });
  }
  const backdrop = document.getElementById("drawer-backdrop");
  if (closeBtn) closeBtn.addEventListener("click", closeDrawer);
  if (backdrop) backdrop.addEventListener("click", closeDrawer);
  bindTaskDetailEvents();
  bindTasksTableEvents();
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.drawerOpen) closeDrawer();
  });
  const tasksPmBtn = document.getElementById("tasks-postmortem-btn");
  if (tasksPmBtn && !tasksPmBtn.dataset.bound) {
    tasksPmBtn.dataset.bound = "1";
    tasksPmBtn.addEventListener("click", () => {
      openPostmortemModal({ channel: state.selectedChannel });
    });
  }
  const detailPmBtn = document.getElementById("detail-postmortem-btn");
  if (detailPmBtn && !detailPmBtn.dataset.bound) {
    detailPmBtn.dataset.bound = "1";
    detailPmBtn.addEventListener("click", () => {
      openPostmortemModal({ taskId: state.selectedTaskId || "" });
    });
  }
  window.addEventListener("resize", syncBodyScrollLock);
  applyDrawerState();
}

// 原地复用右侧 Task Context 抽屉展示任务详情，不切换当前页签或清空筛选
export function jumpToTask(taskId) {
  if (!taskId) return;
  const tasks = state.data?.tasks || [];
  const target = tasks.find((t) => t.task_id === taskId) || null;
  state.selectedTaskId = taskId;
  if (target) {
    const base = tasks.filter(taskVisibleUnderFilters);
    const filtered =
      state.taskStatusFilter === "all"
        ? base
        : base.filter((t) => taskStatusMeta(t.status).group === state.taskStatusFilter);
    const idx = filtered.findIndex((t) => t.task_id === taskId);
    if (idx >= 0) {
      const pageSize = TASK_PAGE_SIZES.includes(state.taskPageSize) ? state.taskPageSize : 25;
      state.taskPage = Math.floor(idx / pageSize) + 1;
      state.taskPageFilterSig = taskFilterSignature();
    }
  }
  renderTaskDetail(target);
  openDrawer();
  if (state.activeTab === "tasks" && state.data) {
    renderTasks(tasks);
  }
}
