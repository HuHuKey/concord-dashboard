// Collaboration Postmortem Report & Bottleneck Analytics modal.
// Fetches `/api/postmortem` (JSON for interactive display, Markdown for one-click copy/download).

import { showConsoleToast } from "./console-actions.js";
import { state } from "./state.js";
import { esc } from "./utils.js";

let activePmBackdrop = null;
let activePmKeyHandler = null;

function fmtSec(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return "—";
  const sec = Math.round(Number(seconds));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const r = sec % 60;
    return r ? `${m}m ${r}s` : `${m}m`;
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

function buildPostmortemUrl({ taskId = "", channel = "", format = "json", download = false } = {}) {
  const params = new URLSearchParams();
  if (state.selectedWorkspace) params.set("workspace", state.selectedWorkspace);
  if (taskId) {
    params.set("task_id", taskId);
  } else if (channel && channel !== "all") {
    params.set("channel", channel);
  } else if (state.selectedChannel && state.selectedChannel !== "all") {
    params.set("channel", state.selectedChannel);
  }
  if (format && format !== "json") params.set("format", format);
  if (download) params.set("download", "1");
  return `/api/postmortem?${params.toString()}`;
}

export function closePostmortemModal() {
  if (activePmKeyHandler) {
    document.removeEventListener("keydown", activePmKeyHandler, true);
    activePmKeyHandler = null;
  }
  if (activePmBackdrop && activePmBackdrop.parentNode) {
    activePmBackdrop.parentNode.removeChild(activePmBackdrop);
  }
  activePmBackdrop = null;
}

function renderReportBody(report) {
  if (report.error) {
    return `<div class="pm-empty">${esc(report.error)}</div>`;
  }
  const scope = report.scope || {};
  const ov = report.overview || {};
  const bn = report.bottlenecks || {};
  const contributors = report.contributors || [];
  const interceptions = report.bug_interceptions || [];
  const findings = bn.top_findings || [];

  const kpis = [
    { label: "任务完成", val: `${ov.completed_tasks ?? 0}/${ov.total_tasks ?? 0}`, sub: `进行中 ${ov.active_tasks ?? 0} · 待审 ${ov.review_tasks ?? 0}` },
    { label: "PR 合并", val: `${ov.merged_prs ?? 0}/${ov.total_prs ?? 0}`, sub: `返工累计 ${ov.total_rework_rounds ?? 0} 轮` },
    { label: "缺陷拦截", val: `${ov.resolved_interceptions_count ?? 0}/${ov.bug_interceptions_count ?? 0}`, sub: `共 ${ov.total_reviews ?? 0} 条评审` },
    { label: "改动文件", val: `${ov.unique_files_changed ?? 0}`, sub: `跨度 ${fmtSec(scope.wall_clock_sec)}` },
    { label: "消息协作", val: `${ov.total_messages ?? 0}`, sub: `失败 ${ov.failed_messages ?? 0} · 待回 ${ov.unreplied_messages ?? 0}` },
  ];

  const stages = [
    { label: "PR 首次评审等待", data: bn.pr_first_review_wait || {} },
    { label: "评审至合并等待", data: bn.pr_review_to_merge_wait || {} },
    { label: "PR 端到端合并周期", data: bn.pr_open_to_merge_duration || {} },
    { label: "消息回复等待", data: bn.message_reply_wait || {} },
  ];

  const findingsHtml = findings.length
    ? `<div class="pm-findings">
        ${findings
          .map(
            (f) => `
          <div class="pm-finding is-sev-${esc(f.severity || "low")}">
            <span class="pm-sev-pill is-sev-${esc(f.severity || "low")}">${esc(String(f.severity || "low").toUpperCase())}</span>
            <div class="pm-finding-body">
              <div class="pm-finding-title">${esc(f.title || "")}</div>
              <div class="pm-finding-detail">${esc(f.detail || "")}</div>
            </div>
          </div>
        `,
          )
          .join("")}
      </div>`
    : `<div class="hint">暂无显著等待瓶颈。</div>`;

  const interceptionsHtml = interceptions.length
    ? `<div class="pm-intercept-list">
        ${interceptions
          .map(
            (b) => `
          <div class="pm-intercept-item">
            <div class="pm-intercept-head">
              <span class="pm-resolve-pill ${b.resolved ? "is-resolved" : "is-pending"}">${b.resolved ? "已修复" : "待修复"}</span>
              <span class="mono">${esc(b.task_id)} PR #${esc(b.pr_number)} (rev ${esc(b.revision)})</span>
              <span class="pm-intercept-who">${esc(b.reviewer_alias)} → ${esc(b.author_alias)}</span>
            </div>
            <div class="pm-intercept-comment">${esc(b.comment || "")}</div>
          </div>
        `,
          )
          .join("")}
      </div>`
    : `<div class="hint">本次范围内无 Reviewer 打回拦截记录。</div>`;

  const contributorsHtml = contributors.length
    ? `<div class="pm-table-wrap">
        <table class="pm-table">
          <thead>
            <tr>
              <th>成员</th>
              <th>任务</th>
              <th>PR 提交/合并</th>
              <th>返工</th>
              <th>评审 (✓/!)</th>
              <th>触及文件</th>
            </tr>
          </thead>
          <tbody>
            ${contributors
              .map((c) => {
                const filesPreview = (c.files_touched || []).slice(0, 3).map((f) => `<code>${esc(f)}</code>`).join(" ");
                const more = (c.files_touched_count || 0) > 3 ? ` <span class="hint">+${c.files_touched_count - 3}</span>` : "";
                return `
                  <tr>
                    <td>
                      <div class="pm-agent-name">${esc(c.alias)}</div>
                      ${c.alias !== c.agent_id ? `<div class="mono hint">${esc(c.agent_id)}</div>` : ""}
                    </td>
                    <td class="mono">${esc(c.tasks_owned)}</td>
                    <td class="mono">${esc(c.prs_authored)} / ${esc(c.prs_merged)}</td>
                    <td class="mono">${esc(c.rework_rounds)}</td>
                    <td class="mono">${esc(c.reviews_given)} (${esc(c.approvals_given)}/${esc(c.changes_requested_given)})</td>
                    <td class="pm-files-cell">${filesPreview || '<span class="hint">—</span>'}${more}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>`
    : `<div class="hint">暂无成员贡献记录。</div>`;

  return `
    <div class="pm-kpi-grid">
      ${kpis
        .map(
          (k) => `
        <div class="pm-kpi-card">
          <div class="pm-kpi-label">${esc(k.label)}</div>
          <div class="pm-kpi-val mono">${esc(k.val)}</div>
          <div class="pm-kpi-sub">${esc(k.sub)}</div>
        </div>
      `,
        )
        .join("")}
    </div>

    <section class="pm-section">
      <h4 class="pm-sec-title">阶段等待耗时与瓶颈统计</h4>
      <div class="pm-stage-grid">
        ${stages
          .map(
            (s) => `
          <div class="pm-stage-card">
            <div class="pm-stage-label">${esc(s.label)}</div>
            <div class="pm-stage-vals mono">
              <span>均值 ${esc(fmtSec(s.data.avg_sec))}</span>
              <span>最长 ${esc(fmtSec(s.data.max_sec))}</span>
            </div>
            <div class="pm-stage-sub">${s.data.slowest ? `最慢：${esc(s.data.slowest)}` : `样本数 ${esc(s.data.count || 0)}`}</div>
          </div>
        `,
          )
          .join("")}
      </div>
      ${findingsHtml}
    </section>

    <section class="pm-section">
      <h4 class="pm-sec-title">Reviewer 缺陷拦截记录（${interceptions.length}）</h4>
      ${interceptionsHtml}
    </section>

    <section class="pm-section">
      <h4 class="pm-sec-title">成员贡献明细（谁改了什么）</h4>
      ${contributorsHtml}
    </section>
  `;
}

export async function openPostmortemModal({ taskId = "", channel = "" } = {}) {
  closePostmortemModal();
  const scopeLabel = taskId
    ? `单任务复盘 · ${taskId}`
    : `工作区复盘 · ${channel && channel !== "all" ? `#${channel}` : state.selectedChannel !== "all" ? `#${state.selectedChannel}` : "全部频道"}`;

  const backdrop = document.createElement("div");
  backdrop.className = "hitl-modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.innerHTML = `
    <div class="hitl-modal pm-modal">
      <div class="hitl-modal-head">
        <div>
          <h3 class="hitl-modal-title">协作复盘报告与瓶颈统计</h3>
          <div class="hitl-modal-sub">${esc(scopeLabel)}</div>
        </div>
        <button type="button" class="hitl-modal-close" data-pm-close="1" aria-label="关闭">×</button>
      </div>
      <div class="hitl-modal-body pm-modal-body" id="pm-body">
        <div class="pm-loading">正在聚合 SQLite 协作事件、PR 返工与等待耗时…</div>
      </div>
      <div class="hitl-modal-foot">
        <button type="button" class="btn btn-sm" id="pm-copy-md-btn">复制 Markdown</button>
        <button type="button" class="btn btn-sm btn-primary" id="pm-download-md-btn">导出 .md 报告</button>
        <button type="button" class="btn btn-sm btn-ghost" data-pm-close="1">关闭</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  activePmBackdrop = backdrop;

  activePmKeyHandler = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closePostmortemModal();
    }
  };
  document.addEventListener("keydown", activePmKeyHandler, true);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop || e.target.closest("[data-pm-close]")) {
      closePostmortemModal();
    }
  });

  const bodyEl = backdrop.querySelector("#pm-body");
  const copyBtn = backdrop.querySelector("#pm-copy-md-btn");
  const dlBtn = backdrop.querySelector("#pm-download-md-btn");

  copyBtn?.addEventListener("click", async () => {
    copyBtn.disabled = true;
    try {
      const res = await fetch(buildPostmortemUrl({ taskId, channel, format: "markdown" }), {
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const md = await res.text();
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md);
      } else {
        const ta = document.createElement("textarea");
        ta.value = md;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showConsoleToast("已复制 Markdown 复盘报告到剪贴板");
    } catch (err) {
      showConsoleToast(`复制失败：${err.message || err}`, { isError: true });
    } finally {
      copyBtn.disabled = false;
    }
  });

  dlBtn?.addEventListener("click", () => {
    const url = buildPostmortemUrl({ taskId, channel, format: "markdown", download: true });
    window.location.href = url;
    showConsoleToast("正在导出 Markdown 复盘报告…");
  });

  try {
    const res = await fetch(buildPostmortemUrl({ taskId, channel, format: "json" }), {
      credentials: "same-origin",
    });
    if (res.status === 401) {
      showConsoleToast("需要登录鉴权后查看复盘报告", { isError: true });
      closePostmortemModal();
      return;
    }
    const report = await res.json();
    if (bodyEl) bodyEl.innerHTML = renderReportBody(report);
  } catch (err) {
    if (bodyEl) {
      bodyEl.innerHTML = `<div class="pm-empty">加载复盘报告失败：${esc(err.message || String(err))}</div>`;
    }
  }
}
