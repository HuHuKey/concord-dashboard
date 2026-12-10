// Human-in-the-Loop (HITL) console actions, modal composer, and toast feedback.
// Zero-build vanilla ES module; uses HttpOnly auth cookies via credentials: "same-origin".

import { actions } from "./actions.js";
import { state } from "./state.js";
import { esc } from "./utils.js";

let activeModal = null;
let toastTimer = null;

const STEER_PRESETS = [
  "请简要汇报当前阻塞点、已验证结论和下一步计划。",
  "请暂停继续改动，先运行现有测试并把失败输出贴到任务进展里。",
  "请按当前范围收敛改动，通过 collaborate_work 提交 PR 等待评审。",
];

export function showConsoleToast(message, { isError = false } = {}) {
  let toast = document.getElementById("hitl-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "hitl-toast";
    toast.className = "hitl-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  toast.textContent = String(message || "");
  toast.classList.toggle("is-error", Boolean(isError));
  toast.classList.add("is-visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
  }, 2600);
}

export async function postConsoleAction(endpoint, payload = {}) {
  const body = {
    ...payload,
    workspace: payload.workspace || state.selectedWorkspace || undefined,
  };
  const res = await fetch(endpoint, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let data = {};
  try {
    data = await res.json();
  } catch (_) {
    data = {};
  }
  if (res.status === 401) {
    showConsoleToast("需要登录鉴权后才能执行写操作，正在跳转登录页…", { isError: true });
    setTimeout(() => {
      window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    }, 650);
    throw new Error("Unauthorized");
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `操作失败 (HTTP ${res.status})`);
  }
  actions.fetchState?.({ manual: true });
  return data;
}

export function closeHitlModal() {
  if (!activeModal) return;
  const { backdrop, onKeyDown } = activeModal;
  activeModal = null;
  document.removeEventListener("keydown", onKeyDown, true);
  if (backdrop && backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
}

function mountModal({ title, subtitle = "", bodyHtml, footerHtml, onMount }) {
  closeHitlModal();
  const backdrop = document.createElement("div");
  backdrop.className = "hitl-modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.innerHTML = `
    <div class="hitl-modal">
      <div class="hitl-modal-head">
        <div>
          <h3 class="hitl-modal-title">${esc(title)}</h3>
          ${subtitle ? `<div class="hitl-modal-sub">${esc(subtitle)}</div>` : ""}
        </div>
        <button type="button" class="hitl-modal-close" data-modal-close="1" aria-label="关闭">×</button>
      </div>
      <div class="hitl-modal-body">${bodyHtml}</div>
      <div class="hitl-modal-foot">${footerHtml}</div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeHitlModal();
    }
  };
  document.addEventListener("keydown", onKeyDown, true);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop || e.target.closest("[data-modal-close]")) {
      closeHitlModal();
    }
  });

  activeModal = { backdrop, onKeyDown };
  if (onMount) onMount(backdrop);
}

export function openPrActionModal({ taskId, prNumber, prTitle = "", mode = "approve", reviewSummary = null }) {
  const isMerge = mode === "merge";
  const isRequestChanges = mode === "request_changes";
  const testGate = reviewSummary?.test_gate || null;
  const testStatus = testGate?.status || "unknown";
  const blockingReasons = reviewSummary?.blocking_reasons || [];
  const gateBlocked = isMerge && (reviewSummary?.merge_gate_ready === false || testStatus === "missing" || testStatus === "failed");
  const gateChecklistHtml = isMerge
    ? `
      <div class="pr-merge-gate-box ${gateBlocked ? "is-blocked" : "is-ready"}">
        <div class="pr-merge-gate-title">
          ${gateBlocked ? "⚠ Merge Gate 未通过" : "✓ Merge Gate 检查通过"}
        </div>
        <ul class="pr-merge-gate-list">
          <li class="${testStatus === "passed" ? "is-ok" : "is-fail"}">
            测试通过凭证：${esc(testGate?.reason || (testStatus === "passed" ? "已附带测试凭证" : "尚未附带测试通过凭证"))}
          </li>
          ${
            (reviewSummary?.changes_requested_by || []).length
              ? `<li class="is-fail">评审状态：仍有未解决的 Request Changes（${esc((reviewSummary.changes_requested_by || []).join("、"))}）</li>`
              : `<li class="is-ok">评审状态：无未解决的打回修改意见</li>`
          }
        </ul>
        ${
          gateBlocked
            ? `<label class="hitl-check-row pr-force-check">
                 <input type="checkbox" id="hitl-pr-force">
                 <span>忽略 Merge Gate 强制合并（<code>force: true</code>）</span>
               </label>`
            : ""
        }
      </div>
    `
    : "";
  const titleMap = {
    approve: `批准 PR #${prNumber}`,
    request_changes: `打回修改 PR #${prNumber}`,
    merge: `合并 PR #${prNumber}`,
  };
  const submitMap = {
    approve: "确认通过 (Approve)",
    request_changes: "提交修改意见",
    merge: "确认合并 (Merge)",
  };
  const placeholderMap = {
    approve: "可选：填写通过意见（留空默认 Approved via Concord Dashboard）",
    request_changes: "必填：指出需要修改的具体问题、边界条件或缺失测试…",
    merge: "可选：填写合并备注（将自动推进任务版本号）",
  };

  mountModal({
    title: titleMap[mode] || `评审 PR #${prNumber}`,
    subtitle: `${taskId}${prTitle ? ` · ${prTitle}` : ""}`,
    bodyHtml: `
      ${gateChecklistHtml}
      <label class="hitl-field-label" for="hitl-pr-comment">
        ${isRequestChanges ? "评审说明（必填）" : "说明 / 备注（可选）"}
      </label>
      <textarea id="hitl-pr-comment" class="hitl-textarea" rows="4" placeholder="${esc(placeholderMap[mode] || "")}"></textarea>
      <div id="hitl-modal-err" class="hitl-modal-err hidden" role="alert"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-sm" data-modal-close="1">取消</button>
      <button type="button" class="btn btn-sm ${isRequestChanges ? "btn-danger" : "btn-primary"}" id="hitl-submit-btn">
        ${esc(submitMap[mode] || "提交")}
      </button>
    `,
    onMount: (root) => {
      const textarea = root.querySelector("#hitl-pr-comment");
      const errEl = root.querySelector("#hitl-modal-err");
      const submitBtn = root.querySelector("#hitl-submit-btn");
      requestAnimationFrame(() => textarea?.focus());

      submitBtn?.addEventListener("click", async () => {
        const comment = (textarea?.value || "").trim();
        if (isRequestChanges && !comment) {
          errEl.textContent = "打回修改时请填写具体的评审意见";
          errEl.classList.remove("hidden");
          textarea?.focus();
          return;
        }
        errEl.classList.add("hidden");
        submitBtn.disabled = true;
        try {
          if (isMerge) {
            const forceCheck = root.querySelector("#hitl-pr-force");
            const force = Boolean(forceCheck?.checked);
            await postConsoleAction("/api/actions/pr/merge", {
              task_id: taskId,
              pr_number: Number(prNumber),
              comment,
              require_tests: true,
              force,
            });
            showConsoleToast(force ? `已强制合并 ${taskId} 的 PR #${prNumber}` : `已合并 ${taskId} 的 PR #${prNumber}`);
          } else {
            await postConsoleAction("/api/actions/pr/review", {
              task_id: taskId,
              pr_number: Number(prNumber),
              verdict: mode,
              comment,
            });
            showConsoleToast(
              mode === "approve"
                ? `已批准 ${taskId} 的 PR #${prNumber}`
                : `已要求修改 ${taskId} 的 PR #${prNumber}`,
            );
          }
          closeHitlModal();
        } catch (err) {
          errEl.textContent = err.message || "操作失败";
          errEl.classList.remove("hidden");
          submitBtn.disabled = false;
        }
      });
    },
  });
}

export function openSteerModal({ agentId, alias = "", taskId = "", channelId = "" }) {
  const displayName = alias ? `${alias} (${agentId})` : agentId;
  const presetsHtml = STEER_PRESETS.map(
    (text, i) =>
      `<button type="button" class="hitl-preset-chip" data-steer-preset="${i}">${esc(text)}</button>`,
  ).join("");

  mountModal({
    title: `向智能体发送纠偏指令 (Steer)`,
    subtitle: displayName,
    bodyHtml: `
      <div class="hitl-preset-row">${presetsHtml}</div>
      <label class="hitl-field-label" for="hitl-steer-content">指令内容</label>
      <textarea id="hitl-steer-content" class="hitl-textarea" rows="4" placeholder="输入 Prompt / Steer 纠偏指令，写入 agent_messages 队列后由唤醒器自动投递…"></textarea>
      <label class="hitl-check-row">
        <input type="checkbox" id="hitl-steer-expects-reply" checked>
        <span>期望智能体回复确认（expects_reply = true）</span>
      </label>
      <div id="hitl-modal-err" class="hitl-modal-err hidden" role="alert"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-sm" data-modal-close="1">取消</button>
      <button type="button" class="btn btn-sm btn-primary" id="hitl-submit-btn">发送指令</button>
    `,
    onMount: (root) => {
      const textarea = root.querySelector("#hitl-steer-content");
      const replyCheck = root.querySelector("#hitl-steer-expects-reply");
      const errEl = root.querySelector("#hitl-modal-err");
      const submitBtn = root.querySelector("#hitl-submit-btn");
      requestAnimationFrame(() => textarea?.focus());

      root.querySelectorAll("[data-steer-preset]").forEach((chip) => {
        chip.addEventListener("click", () => {
          const idx = Number(chip.getAttribute("data-steer-preset"));
          if (textarea && STEER_PRESETS[idx]) {
            textarea.value = STEER_PRESETS[idx];
            textarea.focus();
          }
        });
      });

      submitBtn?.addEventListener("click", async () => {
        const content = (textarea?.value || "").trim();
        if (!content) {
          errEl.textContent = "请输入要发送的纠偏指令内容";
          errEl.classList.remove("hidden");
          textarea?.focus();
          return;
        }
        errEl.classList.add("hidden");
        submitBtn.disabled = true;
        try {
          await postConsoleAction("/api/actions/agent/steer", {
            recipient_agent_id: agentId,
            content,
            task_id: taskId || undefined,
            channel_id: channelId || (state.selectedChannel !== "all" ? state.selectedChannel : "general"),
            expects_reply: Boolean(replyCheck?.checked),
          });
          showConsoleToast(`已向 ${alias || agentId} 发送 Steer 指令`);
          closeHitlModal();
        } catch (err) {
          errEl.textContent = err.message || "发送失败";
          errEl.classList.remove("hidden");
          submitBtn.disabled = false;
        }
      });
    },
  });
}

export function openConfirmModal({ title, subtitle = "", description, confirmLabel = "确认", danger = false, onConfirm }) {
  mountModal({
    title,
    subtitle,
    bodyHtml: `
      <p class="hitl-confirm-text">${esc(description)}</p>
      <div id="hitl-modal-err" class="hitl-modal-err hidden" role="alert"></div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-sm" data-modal-close="1">取消</button>
      <button type="button" class="btn btn-sm ${danger ? "btn-danger" : "btn-primary"}" id="hitl-submit-btn">${esc(confirmLabel)}</button>
    `,
    onMount: (root) => {
      const errEl = root.querySelector("#hitl-modal-err");
      const submitBtn = root.querySelector("#hitl-submit-btn");
      submitBtn?.addEventListener("click", async () => {
        errEl.classList.add("hidden");
        submitBtn.disabled = true;
        try {
          await onConfirm();
          closeHitlModal();
        } catch (err) {
          errEl.textContent = err.message || "操作失败";
          errEl.classList.remove("hidden");
          submitBtn.disabled = false;
        }
      });
    },
  });
}


export async function notifyConflictCoordinator({
  filePath,
  tasks = [],
  openPrs = [],
  coordinatorAgentId = "",
  note = "",
}) {
  const res = await postConsoleAction("/api/actions/conflict/notify", {
    file_path: filePath,
    tasks,
    open_prs: openPrs,
    recipient_agent_id: coordinatorAgentId || undefined,
    note,
    channel_id: state.selectedChannel !== "all" ? state.selectedChannel : undefined,
  });
  showConsoleToast(`已提醒主控 Agent (${res.recipient_agent_id}) 处理 ${filePath} 冲突`);
  return res;
}
