// Client-side pagination helpers and scoped styles for the Tasks board table.
import { state } from "./state.js";

export const TASK_PAGE_SIZES = [20, 25, 50, 100];

const PAGINATION_STYLE_ID = "concord-task-pagination-styles";

const PAGINATION_CSS = `
.tasks-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 10px 14px;
  border-top: 1px solid var(--border);
  background: var(--surface-alt);
  contain: layout style;
}
.tasks-page-summary {
  font-size: 11.5px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.tasks-page-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.tasks-page-numbers {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.tasks-page-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-secondary);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.tasks-page-btn.is-nav {
  padding: 0 9px;
  font-size: 11.5px;
}
.tasks-page-btn:hover:not(:disabled):not(.is-active) {
  background: var(--surface-muted);
  border-color: var(--border-strong);
  color: var(--ink);
}
.tasks-page-btn.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-strong);
  font-weight: 600;
}
.tasks-page-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.tasks-page-ellipsis {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 26px;
  font-size: 12px;
  color: var(--muted-faint);
  user-select: none;
}
.tasks-page-size {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tasks-page-size-label {
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
}
.tasks-page-size-seg {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--surface-muted);
  border: 1px solid var(--border);
  gap: 2px;
}
.tasks-size-btn {
  border: 0;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  padding: 2px 7px;
  border-radius: 5px;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.tasks-size-btn:hover:not(.is-active) {
  color: var(--ink);
}
.tasks-size-btn.is-active {
  background: var(--surface);
  color: var(--ink);
  font-weight: 600;
  box-shadow: var(--card-shadow);
}
.timeline-load-more-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 0 4px;
}
.timeline-load-more-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.timeline-load-more-btn:hover {
  background: var(--surface-muted);
  border-color: var(--border-strong);
  color: var(--ink);
}
@media (max-width: 720px) {
  .tasks-pagination {
    justify-content: center;
    padding: 10px 10px;
  }
  .tasks-page-summary {
    width: 100%;
    text-align: center;
  }
}
`;

export function ensureTaskPaginationStyles() {
  if (typeof document === "undefined" || !document.head) return;
  if (document.getElementById(PAGINATION_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PAGINATION_STYLE_ID;
  style.textContent = PAGINATION_CSS;
  document.head.appendChild(style);
}

export function taskFilterSignature() {
  return [
    state.selectedWorkspace || "",
    state.selectedChannel || "",
    state.selectedAgent || "",
    String(state.filterText || "").trim(),
    state.taskStatusFilter || "all",
  ].join("\0");
}

export function buildPageRange(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);
  if (left > 2) pages.push("...");
  for (let p = left; p <= right; p += 1) pages.push(p);
  if (right < total - 1) pages.push("...");
  pages.push(total);
  return pages;
}

export function renderTaskPagination(totalItems, page, pageSize, totalPages) {
  if (totalItems <= 0) return "";
  if (totalPages <= 1 && totalItems <= TASK_PAGE_SIZES[0]) return "";

  const startNum = (page - 1) * pageSize + 1;
  const endNum = Math.min(totalItems, page * pageSize);
  const items = buildPageRange(page, totalPages);

  const pageBtnsHtml =
    totalPages > 1
      ? `
      <div class="tasks-page-nav" role="navigation" aria-label="任务列表分页">
        <button type="button" class="tasks-page-btn is-nav" data-task-page="${page - 1}" ${page <= 1 ? "disabled" : ""} aria-label="上一页">‹ 上一页</button>
        <div class="tasks-page-numbers">
          ${items
            .map((it) =>
              it === "..."
                ? '<span class="tasks-page-ellipsis" aria-hidden="true">…</span>'
                : `<button type="button" class="tasks-page-btn${it === page ? " is-active" : ""}" data-task-page="${it}"${it === page ? ' aria-current="page"' : ""}>${it}</button>`,
            )
            .join("")}
        </div>
        <button type="button" class="tasks-page-btn is-nav" data-task-page="${page + 1}" ${page >= totalPages ? "disabled" : ""} aria-label="下一页">下一页 ›</button>
      </div>
    `
      : "";

  const sizeBtnsHtml = `
    <div class="tasks-page-size" role="group" aria-label="每页显示数量">
      <span class="tasks-page-size-label">每页</span>
      <div class="tasks-page-size-seg">
        ${TASK_PAGE_SIZES.map(
          (sz) =>
            `<button type="button" class="tasks-size-btn${sz === pageSize ? " is-active" : ""}" data-task-page-size="${sz}" aria-pressed="${sz === pageSize ? "true" : "false"}">${sz}</button>`,
        ).join("")}
      </div>
    </div>
  `;

  return `
    <footer class="tasks-pagination">
      <div class="tasks-page-summary mono">显示 ${startNum}–${endNum} / 共 ${totalItems} 条</div>
      ${pageBtnsHtml}
      ${sizeBtnsHtml}
    </footer>
  `;
}
