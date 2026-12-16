// Per-Agent persistent rules slide-over drawer + Role Templates CRUD modal.
// Keeps high-frequency controls at the top, collapses secondary previews by default,
// and never optimistically marks sessions synced after steer hot-push.

import { state } from "./state.js";
import { esc, fmtRelativeTime as fmtAgo, fmtFull as fmtFullTime } from "./utils.js";
import { copyTextToClipboard } from "./composer.js";
import { openConfirmModal, showConsoleToast } from "./console-actions.js";
import {
  clearAgentRule,
  deleteRoleRule,
  fetchAgentRule,
  fetchRoleRules,
  pushAgentRule,
  saveAgentRule,
  saveRoleRule,
} from "./rules-api.js";
import {
  DEFAULT_LENGTH_THRESHOLD,
  PUSH_POLL_INTERVAL_MS,
  canPushAgentRule,
  classifySessionSync,
  computeDraftEffective,
  createPushState,
  evaluateRuleClearNotice,
  formatTriggerLabel,
  isDraftDirty,
  transitionPushOnError,
  transitionPushOnPoll,
  transitionPushOnSent,
  truncateHash,
  truncateSessionId,
} from "./rules-core.js";

const panelState = {
  open: false,
  agentId: null,
  agentAlias: "",
  loading: false,
  saving: false,
  pushing: false,
  unsupported: false,
  error: "",
  lengthThreshold: DEFAULT_LENGTH_THRESHOLD,
  roleRules: [],
  saved: null, // server response for current agent
  draft: {
    enabled: true,
    role_key: "",
    content: "",
  },
  previewOpen: false,
  push: createPushState(),
  pollTimer: null,
  pollToken: 0,
};

const roleModalState = {
  open: false,
  editingKey: null, // null = creating new, string = editing existing
  roleKeyInput: "",
  contentInput: "",
  saving: false,
  error: "",
};

function stopPushPolling() {
  panelState.pollToken += 1;
  if (panelState.pollTimer) {
    clearTimeout(panelState.pollTimer);
    panelState.pollTimer = null;
  }
}

function findRoleContent(roleKey) {
  if (!roleKey) return "";
  const hit = panelState.roleRules.find((r) => r.role_key === roleKey);
  if (hit) return hit.content || "";
  if (panelState.saved?.role_key === roleKey) return panelState.saved.role_content || "";
  return "";
}

function getDrawerEls() {
  return {
    drawer: document.getElementById("agent-rules-drawer"),
    backdrop: document.getElementById("agent-rules-backdrop"),
    title: document.getElementById("agent-rules-title"),
    subtitle: document.getElementById("agent-rules-subtitle"),
    body: document.getElementById("agent-rules-body"),
  };
}

function syncDrawerVisibility() {
  const { drawer, backdrop } = getDrawerEls();
  if (!drawer) return;
  drawer.classList.toggle("is-open", panelState.open);
  drawer.setAttribute("aria-hidden", panelState.open ? "false" : "true");
  if (backdrop) {
    backdrop.classList.toggle("is-open", panelState.open);
    backdrop.setAttribute("aria-hidden", panelState.open ? "false" : "true");
  }
}

function isCurrentDirty() {
  if (!panelState.saved) return false;
  return isDraftDirty(panelState.saved, panelState.draft);
}

function hydrateDraftFromSaved(data) {
  panelState.saved = data;
  panelState.lengthThreshold = data.length_threshold || DEFAULT_LENGTH_THRESHOLD;
  panelState.draft = {
    enabled: data.has_record ? Boolean(data.enabled) : true,
    role_key: data.role_key || "",
    content: data.content || "",
  };
}

export async function openAgentRulesDrawer({ agentId, alias = "" } = {}) {
  if (!agentId) return;
  if (panelState.open && panelState.agentId !== agentId && isCurrentDirty()) {
    openConfirmModal({
      title: "放弃未保存的规则修改？",
      subtitle: panelState.agentAlias || panelState.agentId,
      description: "当前工位规则有未保存的改动，切换工位将丢弃这些修改。",
      confirmLabel: "放弃并切换",
      danger: true,
      onConfirm: async () => {
        panelState.saved = null;
        await openAgentRulesDrawer({ agentId, alias });
      },
    });
    return;
  }

  // Close task drawer if open to keep right-side slide-over clean.
  const taskDrawer = document.getElementById("task-drawer");
  if (taskDrawer?.classList.contains("is-open")) {
    document.getElementById("detail-close-btn")?.click();
  }

  stopPushPolling();
  panelState.open = true;
  panelState.agentId = agentId;
  panelState.agentAlias = alias || agentId;
  panelState.loading = true;
  panelState.error = "";
  panelState.unsupported = false;
  panelState.previewOpen = false;
  panelState.push = createPushState();

  const { title, subtitle } = getDrawerEls();
  if (title) title.textContent = `专属规则 · ${panelState.agentAlias}`;
  if (subtitle) subtitle.textContent = agentId;
  syncDrawerVisibility();
  renderRulesDrawer();

  await loadRulesData({ resetDraft: true });
}

export function closeAgentRulesDrawer({ force = false } = {}) {
  if (!panelState.open) return;
  if (!force && isCurrentDirty()) {
    openConfirmModal({
      title: "放弃未保存的规则修改？",
      subtitle: panelState.agentAlias || panelState.agentId,
      description: "关闭抽屉将丢失当前未保存的规则改动。",
      confirmLabel: "确认关闭",
      danger: true,
      onConfirm: async () => {
        closeAgentRulesDrawer({ force: true });
      },
    });
    return;
  }
  stopPushPolling();
  panelState.open = false;
  syncDrawerVisibility();
}

async function loadRulesData({ resetDraft = false } = {}) {
  if (!panelState.agentId) return;
  panelState.loading = true;
  panelState.error = "";
  renderRulesDrawer();
  try {
    const [rolesRes, agentRes] = await Promise.all([
      fetchRoleRules(),
      fetchAgentRule(panelState.agentId),
    ]);
    if (rolesRes.unsupported || agentRes.unsupported) {
      panelState.unsupported = true;
      panelState.loading = false;
      renderRulesDrawer();
      return;
    }
    panelState.unsupported = false;
    panelState.roleRules = Array.isArray(rolesRes.role_rules) ? rolesRes.role_rules : [];
    panelState.lengthThreshold =
      agentRes.length_threshold || rolesRes.length_threshold || DEFAULT_LENGTH_THRESHOLD;
    if (resetDraft || !panelState.saved) {
      hydrateDraftFromSaved(agentRes);
    } else {
      panelState.saved = agentRes;
    }
  } catch (err) {
    panelState.error = err?.message || "加载规则失败";
  } finally {
    panelState.loading = false;
    renderRulesDrawer();
  }
}

async function refreshSessionsOnly() {
  if (!panelState.agentId || panelState.unsupported) return null;
  const agentRes = await fetchAgentRule(panelState.agentId);
  if (agentRes.unsupported) {
    panelState.unsupported = true;
    renderRulesDrawer();
    return null;
  }
  panelState.saved = agentRes;
  renderRulesDrawer();
  return agentRes;
}

async function handleSaveRule() {
  if (!panelState.agentId || panelState.saving) return;
  panelState.saving = true;
  panelState.error = "";
  renderRulesDrawer();
  try {
    const res = await saveAgentRule(panelState.agentId, {
      role_key: panelState.draft.role_key || null,
      content: panelState.draft.content,
      enabled: panelState.draft.enabled,
    });
    if (res.unsupported) {
      panelState.unsupported = true;
      return;
    }
    hydrateDraftFromSaved(res);
    panelState.push = createPushState();
    // Refresh role template counts in background
    fetchRoleRules()
      .then((r) => {
        if (!r.unsupported && Array.isArray(r.role_rules)) {
          panelState.roleRules = r.role_rules;
          renderRulesDrawer();
        }
      })
      .catch(() => {});
    showConsoleToast(
      res.warning
        ? `已保存规则（提示：${res.char_count} 字超过 ${res.length_threshold} 字建议值）`
        : "已保存工位专属规则",
    );
  } catch (err) {
    panelState.error = err?.message || "保存规则失败";
    showConsoleToast(panelState.error, { isError: true });
  } finally {
    panelState.saving = false;
    renderRulesDrawer();
  }
}

function handleClearRule() {
  if (!panelState.agentId) return;
  openConfirmModal({
    title: "清空该工位专属规则？",
    subtitle: `${panelState.agentAlias} (${panelState.agentId})`,
    description:
      "清空后，已绑定会话将在下一轮自动收到撤销通知（[Concord Rule Cleared]），恢复仅遵循 AGENTS.md。",
    confirmLabel: "确认清空",
    danger: true,
    onConfirm: async () => {
      const res = await clearAgentRule(panelState.agentId);
      if (res.unsupported) {
        panelState.unsupported = true;
        renderRulesDrawer();
        return;
      }
      hydrateDraftFromSaved(res);
      panelState.push = createPushState();
      renderRulesDrawer();
      showConsoleToast("已清空工位专属规则");
    },
  });
}

async function handlePushRule() {
  if (!panelState.agentId || panelState.pushing) return;
  const check = canPushAgentRule({
    unsupported: panelState.unsupported,
    loading: panelState.loading,
    saving: panelState.saving,
    pushing: panelState.pushing,
    isDirty: isCurrentDirty(),
    sessions: panelState.saved?.sessions || [],
    effectiveSha256: panelState.saved?.effective_sha256 || "",
  });
  if (!check.allowed) {
    showConsoleToast(check.reason, { isError: true });
    return;
  }

  stopPushPolling();
  panelState.pushing = true;
  panelState.push = {
    ...createPushState(),
    phase: "sending",
    message: "正在发送热推指令…",
  };
  renderRulesDrawer();

  try {
    const res = await pushAgentRule(panelState.agentId);
    if (res.unsupported) {
      panelState.unsupported = true;
      panelState.pushing = false;
      renderRulesDrawer();
      return;
    }
    if (panelState.saved && Array.isArray(res.sessions)) {
      panelState.saved = { ...panelState.saved, sessions: res.sessions };
    }
    // NEVER optimistically mark is_synced = true; stay in pending_confirmation and poll.
    panelState.push = transitionPushOnSent(panelState.push, {
      messageId: res.message_id || null,
    });
    panelState.pushing = false;
    renderRulesDrawer();
    showConsoleToast("已发送热推指令，等待工位读回执确认");

    const token = ++panelState.pollToken;
    const schedulePoll = () => {
      panelState.pollTimer = setTimeout(async () => {
        if (token !== panelState.pollToken || !panelState.open) return;
        try {
          const latest = await refreshSessionsOnly();
          if (token !== panelState.pollToken || !latest) return;
          panelState.push = transitionPushOnPoll(panelState.push, {
            sessions: latest.sessions || [],
            effectiveSha256: latest.effective_sha256 || "",
          });
          renderRulesDrawer();
          if (panelState.push.phase === "pending_confirmation") {
            schedulePoll();
          } else if (panelState.push.phase === "confirmed") {
            showConsoleToast("工位已确认同步最新规则");
          }
        } catch {
          if (token !== panelState.pollToken) return;
          panelState.push = transitionPushOnPoll(panelState.push, {
            sessions: panelState.saved?.sessions || [],
            effectiveSha256: panelState.saved?.effective_sha256 || "",
          });
          renderRulesDrawer();
          if (panelState.push.phase === "pending_confirmation") {
            schedulePoll();
          }
        }
      }, PUSH_POLL_INTERVAL_MS);
    };
    schedulePoll();
  } catch (err) {
    panelState.pushing = false;
    panelState.push = transitionPushOnError(panelState.push, err?.message || "热推失败");
    renderRulesDrawer();
    showConsoleToast(panelState.push.message, { isError: true });
  }
}

function renderRulesDrawer() {
  const { body } = getDrawerEls();
  if (!body) return;

  if (panelState.loading && !panelState.saved && !panelState.unsupported) {
    body.innerHTML = `<div class="rules-empty-state">正在加载工位规则与会话同步状态…</div>`;
    return;
  }

  if (panelState.unsupported) {
    body.innerHTML = `
      <div class="rules-notice is-muted">
        <strong>后端暂未启用规则接口</strong>
        <p>当前连接的 Dashboard 后端不支持 Per-Agent 规则管理接口（404/501）。既有智能体列表与任务看板功能不受影响。</p>
      </div>
    `;
    return;
  }

  const dirty = isCurrentDirty();
  const roleContent = findRoleContent(panelState.draft.role_key);
  const draftCalc = computeDraftEffective({
    enabled: panelState.draft.enabled,
    roleContent,
    agentContent: panelState.draft.content,
    threshold: panelState.lengthThreshold,
  });

  // After save (clean), align char count & warning with backend response when enabled.
  const displayCharCount =
    !dirty && panelState.saved && panelState.draft.enabled
      ? Number(panelState.saved.char_count ?? draftCalc.mergedCharCount)
      : draftCalc.mergedCharCount;
  const displayThreshold = panelState.lengthThreshold || DEFAULT_LENGTH_THRESHOLD;
  const displayOverLimit = displayCharCount > displayThreshold;
  const displayWarning =
    (!dirty && panelState.saved?.warning) || (displayOverLimit ? draftCalc.warning : null);

  const clearNotice = evaluateRuleClearNotice(panelState.saved, panelState.draft);
  const effectiveSha = panelState.saved?.effective_sha256 || "";
  const effectivePreviewText = dirty
    ? draftCalc.effectiveContent
    : panelState.saved?.effective_content || "";
  const sessions = Array.isArray(panelState.saved?.sessions) ? panelState.saved.sessions : [];
  const pushCheck = canPushAgentRule({
    unsupported: panelState.unsupported,
    loading: panelState.loading,
    saving: panelState.saving,
    pushing: panelState.pushing,
    isDirty: dirty,
    sessions,
    effectiveSha256: effectiveSha,
  });

  const roleOptions = [
    `<option value="">无角色模板</option>`,
    ...panelState.roleRules.map(
      (r) =>
        `<option value="${esc(r.role_key)}" ${
          panelState.draft.role_key === r.role_key ? "selected" : ""
        }>${esc(r.role_key)}（${r.char_count} 字）</option>`,
    ),
  ].join("");

  const pushBannerHtml =
    panelState.push.phase !== "idle"
      ? `<div class="rules-push-banner is-${esc(panelState.push.phase)}">${esc(panelState.push.message)}</div>`
      : "";

  const sessionsHtml = sessions.length
    ? sessions
        .map((s) => {
          const syncInfo = classifySessionSync(s, effectiveSha);
          const triggerLabel = formatTriggerLabel(s.last_trigger);
          const ago = s.last_injected_at ? fmtAgo(s.last_injected_at) : "—";
          const fullTs = s.last_injected_at ? fmtFullTime(s.last_injected_at) : "尚未注入";
          return `
            <div class="rules-session-row">
              <div class="rules-session-main">
                <span class="rules-session-id mono" title="${esc(s.session_id)}">${esc(
            truncateSessionId(s.session_id),
          )}</span>
                <button type="button" class="rules-copy-btn" data-copy-text="${esc(
                  s.session_id,
                )}" title="复制完整 session_id">复制</button>
                <span class="rules-sync-badge is-${esc(syncInfo.tone)}" title="${esc(
            syncInfo.tooltip,
          )}">${esc(syncInfo.label)}</span>
              </div>
              <div class="rules-session-meta">
                <span>${esc(triggerLabel)}</span>
                <span title="${esc(fullTs)}">${esc(ago)}</span>
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="rules-empty-inline">暂无已绑定会话；下次该工位启动或通过 Hook 绑定后会自动显示同步状态。</div>`;

  body.innerHTML = `
    ${panelState.error ? `<div class="rules-notice is-danger">${esc(panelState.error)}</div>` : ""}

    <section class="rules-section">
      <div class="rules-toolbar">
        <label class="rules-switch" title="停用后不会删除文本，保存后向会话下发撤销通知">
          <input type="checkbox" id="rules-enabled-toggle" ${panelState.draft.enabled ? "checked" : ""} />
          <span class="rules-switch-track"></span>
          <span class="rules-switch-label">${panelState.draft.enabled ? "已启用" : "已停用"}</span>
        </label>

        <div class="rules-role-picker">
          <select id="rules-role-select" class="console-input rules-select" aria-label="绑定角色模板">
            ${roleOptions}
          </select>
          <button type="button" class="console-btn" id="rules-manage-roles-btn">管理角色模板</button>
        </div>
      </div>

      <div class="rules-actions-row">
        <button type="button" class="console-btn is-primary ${dirty ? "is-dirty" : ""}" id="rules-save-btn" ${
          panelState.saving ? "disabled" : ""
        }>
          ${panelState.saving ? "保存中…" : "保存"}
          ${dirty ? `<span class="rules-dirty-dot" title="有未保存改动"></span>` : ""}
        </button>
        <button type="button" class="console-btn" id="rules-reset-btn" ${
          !dirty || panelState.saving ? "disabled" : ""
        }>重置</button>
        <button type="button" class="console-btn is-danger-ghost" id="rules-clear-btn" ${
          panelState.saving ? "disabled" : ""
        }>清空规则</button>
        ${dirty ? `<span class="rules-unsaved-tag">未保存</span>` : ""}
      </div>
    </section>

    <section class="rules-section">
      <div class="rules-field-head">
        <label for="rules-content-textarea" class="rules-section-label">单工位补充 / 覆盖规则</label>
        <span class="rules-char-badge ${displayOverLimit ? "is-warn" : ""}" title="当前绑定角色模板 + 单工位补充内容合并字数">
          ${displayCharCount} / ${displayThreshold} 字
        </span>
      </div>
      <textarea
        id="rules-content-textarea"
        class="console-input rules-textarea mono"
        rows="7"
        placeholder="输入该工位专属的补充或覆盖条款（留空则仅生效所选角色模板）"
      >${esc(panelState.draft.content)}</textarea>
      ${
        displayWarning
          ? `<div class="rules-length-warn" role="status">${esc(displayWarning)}</div>`
          : ""
      }
      ${
        clearNotice
          ? `<div class="rules-clear-hint" role="status">${esc(clearNotice)}</div>`
          : ""
      }
    </section>

    <details class="rules-preview-details" id="rules-preview-details" ${panelState.previewOpen ? "open" : ""}>
      <summary class="rules-preview-summary">
        <span>合并规则预览${dirty ? "（草稿）" : ""}</span>
        <span class="rules-preview-sha-wrap">
          <code class="mono">${esc(dirty ? "保存后生成" : truncateHash(effectiveSha))}</code>
          ${
            !dirty && effectiveSha
              ? `<button type="button" class="rules-copy-btn" data-copy-text="${esc(
                  effectiveSha,
                )}" title="复制完整 effective_sha256">复制哈希</button>`
              : ""
          }
        </span>
      </summary>
      <pre class="rules-preview-code mono">${esc(
        effectivePreviewText || "当前无生效专属规则（仅遵循 AGENTS.md）。",
      )}</pre>
    </details>

    <section class="rules-section rules-sessions-section">
      <div class="rules-field-head">
        <span class="rules-section-label">会话同步状态（${sessions.length}）</span>
        <div class="rules-sessions-actions">
          <button type="button" class="console-btn is-sm" id="rules-refresh-sessions-btn">刷新</button>
          <button
            type="button"
            class="console-btn is-sm is-accent"
            id="rules-push-btn"
            ${pushCheck.allowed ? "" : "disabled"}
            title="${esc(pushCheck.allowed ? "向运行中的工位下发 Steer 热推指令" : pushCheck.reason)}"
          >${panelState.pushing ? "发送中…" : "立即热推"}</button>
        </div>
      </div>
      ${pushBannerHtml}
      <div class="rules-sessions-list">
        ${sessionsHtml}
      </div>
    </section>
  `;
}

// ---- Role Templates CRUD Modal ----

function openRoleTemplatesModal() {
  roleModalState.open = true;
  roleModalState.editingKey = null;
  roleModalState.roleKeyInput = "";
  roleModalState.contentInput = "";
  roleModalState.saving = false;
  roleModalState.error = "";
  renderRoleTemplatesModal();
}

function closeRoleTemplatesModal() {
  roleModalState.open = false;
  document.getElementById("role-templates-modal-backdrop")?.remove();
}

function renderRoleTemplatesModal() {
  if (!roleModalState.open) return;
  let backdrop = document.getElementById("role-templates-modal-backdrop");
  if (!backdrop) {
    backdrop = document.createElement("div");
    backdrop.id = "role-templates-modal-backdrop";
    backdrop.className = "console-modal-backdrop";
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeRoleTemplatesModal();
    });
    document.body.appendChild(backdrop);
  }

  const threshold = panelState.lengthThreshold || DEFAULT_LENGTH_THRESHOLD;
  const inputLen = roleModalState.contentInput.trim().length;
  const overLimit = inputLen > threshold;

  const listHtml = panelState.roleRules.length
    ? panelState.roleRules
        .map((r) => {
          const isEditing = roleModalState.editingKey === r.role_key;
          const isOver = r.char_count > threshold;
          return `
            <div class="role-tpl-item ${isEditing ? "is-active" : ""}">
              <div class="role-tpl-item-head">
                <strong class="mono">${esc(r.role_key)}</strong>
                <span class="role-tpl-meta">
                  <span class="rules-char-badge ${isOver ? "is-warn" : ""}">${r.char_count} 字</span>
                  <span class="role-tpl-ref-badge" title="引用该角色模板的工位数量">引用 ${r.agent_count || 0}</span>
                  <span title="${esc(fmtFullTime(r.updated_at))}">${esc(fmtAgo(r.updated_at))}</span>
                </span>
              </div>
              <div class="role-tpl-item-actions">
                <button type="button" class="console-btn is-sm" data-role-edit="${esc(r.role_key)}">编辑</button>
                <button type="button" class="console-btn is-sm is-danger-ghost" data-role-delete="${esc(
                  r.role_key,
                )}" data-role-count="${r.agent_count || 0}">删除</button>
              </div>
            </div>
          `;
        })
        .join("")
    : `<div class="rules-empty-inline">暂无角色模板，可在下方新建（如 coordinator / reviewer / worker）。</div>`;

  backdrop.innerHTML = `
    <div class="console-modal rules-role-modal" role="dialog" aria-modal="true" aria-label="管理角色模板">
      <div class="console-modal-head">
        <div>
          <h3 class="console-modal-title">角色规则模板</h3>
          <div class="console-modal-sub">跨会话复用的角色级长期纪律</div>
        </div>
        <button type="button" class="console-modal-close" id="role-modal-close" aria-label="关闭">×</button>
      </div>
      <div class="console-modal-body rules-role-modal-body">
        ${roleModalState.error ? `<div class="rules-notice is-danger">${esc(roleModalState.error)}</div>` : ""}
        <div class="role-tpl-list">${listHtml}</div>

        <form class="role-tpl-form" id="role-tpl-form">
          <div class="rules-field-head">
            <span class="rules-section-label">${
              roleModalState.editingKey ? `编辑模板：${esc(roleModalState.editingKey)}` : "新建角色模板"
            }</span>
            <span class="rules-char-badge ${overLimit ? "is-warn" : ""}">${inputLen} / ${threshold} 字</span>
          </div>
          <input
            type="text"
            id="role-tpl-key-input"
            class="console-input mono"
            placeholder="模板标识（如 coordinator / reviewer / worker）"
            value="${esc(roleModalState.roleKeyInput)}"
            ${roleModalState.editingKey ? "readonly" : ""}
            required
          />
          <textarea
            id="role-tpl-content-input"
            class="console-input rules-textarea mono"
            rows="5"
            placeholder="输入该角色的复用规则内容"
          >${esc(roleModalState.contentInput)}</textarea>
          ${
            overLimit
              ? `<div class="rules-length-warn">模板字数超过 ${threshold} 字，合并后容易超预算，建议精简（仍可保存）</div>`
              : ""
          }
          <div class="console-modal-foot role-tpl-form-foot">
            ${
              roleModalState.editingKey
                ? `<button type="button" class="console-btn" id="role-tpl-cancel-edit">新建模式</button>`
                : ""
            }
            <button type="submit" class="console-btn is-primary" ${roleModalState.saving ? "disabled" : ""}>
              ${roleModalState.saving ? "保存中…" : "保存模板"}
            </button>
          </div>
        </form>
      </div>
    </div>
  `;

  backdrop.querySelector("#role-modal-close")?.addEventListener("click", closeRoleTemplatesModal);
  backdrop.querySelector("#role-tpl-cancel-edit")?.addEventListener("click", () => {
    roleModalState.editingKey = null;
    roleModalState.roleKeyInput = "";
    roleModalState.contentInput = "";
    roleModalState.error = "";
    renderRoleTemplatesModal();
  });

  const keyInput = backdrop.querySelector("#role-tpl-key-input");
  const contentInput = backdrop.querySelector("#role-tpl-content-input");
  keyInput?.addEventListener("input", (e) => {
    roleModalState.roleKeyInput = e.target.value;
  });
  contentInput?.addEventListener("input", (e) => {
    roleModalState.contentInput = e.target.value;
    const badge = backdrop.querySelector(".role-tpl-form .rules-char-badge");
    const len = roleModalState.contentInput.trim().length;
    if (badge) {
      badge.textContent = `${len} / ${threshold} 字`;
      badge.classList.toggle("is-warn", len > threshold);
    }
  });

  backdrop.querySelectorAll("[data-role-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-role-edit") || "";
      const hit = panelState.roleRules.find((r) => r.role_key === key);
      if (!hit) return;
      roleModalState.editingKey = hit.role_key;
      roleModalState.roleKeyInput = hit.role_key;
      roleModalState.contentInput = hit.content || "";
      roleModalState.error = "";
      renderRoleTemplatesModal();
    });
  });

  backdrop.querySelectorAll("[data-role-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-role-delete") || "";
      const count = Number(btn.getAttribute("data-role-count") || "0");
      if (!key) return;
      const desc =
        count > 0
          ? `当前有 ${count} 个工位正在引用角色模板「${key}」。删除后这些工位将失去该模板条款，建议确认后再操作。`
          : `确认删除角色模板「${key}」？删除后不可恢复。`;
      openConfirmModal({
        title: `删除角色模板 ${key}`,
        subtitle: count > 0 ? `将影响 ${count} 个绑定工位` : "",
        description: desc,
        confirmLabel: "确认删除",
        danger: true,
        onConfirm: async () => {
          await deleteRoleRule(key);
          if (roleModalState.editingKey === key) {
            roleModalState.editingKey = null;
            roleModalState.roleKeyInput = "";
            roleModalState.contentInput = "";
          }
          if (panelState.draft.role_key === key) {
            panelState.draft.role_key = "";
          }
          await loadRulesData({ resetDraft: false });
          renderRoleTemplatesModal();
          showConsoleToast(`已删除角色模板 ${key}`);
        },
      });
    });
  });

  backdrop.querySelector("#role-tpl-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const key = (roleModalState.editingKey || roleModalState.roleKeyInput || "").trim();
    if (!key) {
      roleModalState.error = "请填写角色模板名称";
      renderRoleTemplatesModal();
      return;
    }
    roleModalState.saving = true;
    roleModalState.error = "";
    renderRoleTemplatesModal();
    try {
      await saveRoleRule(key, roleModalState.contentInput);
      roleModalState.editingKey = key;
      roleModalState.roleKeyInput = key;
      await loadRulesData({ resetDraft: false });
      renderRoleTemplatesModal();
      showConsoleToast(`已保存角色模板 ${key}`);
    } catch (err) {
      roleModalState.error = err?.message || "保存角色模板失败";
      renderRoleTemplatesModal();
    } finally {
      roleModalState.saving = false;
    }
  });
}

export function initAgentRulesDrawer() {
  const { drawer, backdrop, body } = getDrawerEls();
  if (!drawer || drawer.dataset.bound) return;
  drawer.dataset.bound = "1";

  document.getElementById("agent-rules-close")?.addEventListener("click", () => {
    closeAgentRulesDrawer();
  });
  backdrop?.addEventListener("click", () => {
    closeAgentRulesDrawer();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (roleModalState.open) {
      closeRoleTemplatesModal();
      return;
    }
    if (panelState.open) {
      closeAgentRulesDrawer();
    }
  });

  body?.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest("[data-copy-text]");
    if (copyBtn) {
      e.preventDefault();
      e.stopPropagation();
      const text = copyBtn.getAttribute("data-copy-text") || "";
      if (text) {
        const ok = await copyTextToClipboard(text);
        showConsoleToast(ok ? "已复制到剪贴板" : "复制失败", { isError: !ok });
      }
      return;
    }
    if (e.target.closest("#rules-manage-roles-btn")) {
      openRoleTemplatesModal();
      return;
    }
    if (e.target.closest("#rules-save-btn")) {
      handleSaveRule();
      return;
    }
    if (e.target.closest("#rules-reset-btn")) {
      if (panelState.saved) hydrateDraftFromSaved(panelState.saved);
      renderRulesDrawer();
      return;
    }
    if (e.target.closest("#rules-clear-btn")) {
      handleClearRule();
      return;
    }
    if (e.target.closest("#rules-refresh-sessions-btn")) {
      refreshSessionsOnly()
        .then(() => showConsoleToast("已刷新会话同步状态"))
        .catch((err) => showConsoleToast(err?.message || "刷新失败", { isError: true }));
      return;
    }
    if (e.target.closest("#rules-push-btn")) {
      handlePushRule();
    }
  });

  body?.addEventListener("change", (e) => {
    if (e.target.id === "rules-enabled-toggle") {
      panelState.draft.enabled = Boolean(e.target.checked);
      renderRulesDrawer();
      return;
    }
    if (e.target.id === "rules-role-select") {
      panelState.draft.role_key = e.target.value || "";
      renderRulesDrawer();
    }
  });

  body?.addEventListener("input", (e) => {
    if (e.target.id === "rules-content-textarea") {
      panelState.draft.content = e.target.value;
      // Live update char badge, warning, and dirty state without losing textarea focus/cursor.
      const roleContent = findRoleContent(panelState.draft.role_key);
      const calc = computeDraftEffective({
        enabled: panelState.draft.enabled,
        roleContent,
        agentContent: panelState.draft.content,
        threshold: panelState.lengthThreshold,
      });
      const badge = body.querySelector(".rules-char-badge");
      if (badge) {
        badge.textContent = `${calc.mergedCharCount} / ${calc.threshold} 字`;
        badge.classList.toggle("is-warn", calc.isOverLimit);
      }
      const existingWarn = body.querySelector(".rules-length-warn");
      if (calc.warning) {
        if (existingWarn) {
          existingWarn.textContent = calc.warning;
        } else {
          const warnEl = document.createElement("div");
          warnEl.className = "rules-length-warn";
          warnEl.setAttribute("role", "status");
          warnEl.textContent = calc.warning;
          e.target.insertAdjacentElement("afterend", warnEl);
        }
      } else if (existingWarn) {
        existingWarn.remove();
      }
      const dirty = isCurrentDirty();
      const saveBtn = body.querySelector("#rules-save-btn");
      const resetBtn = body.querySelector("#rules-reset-btn");
      const pushBtn = body.querySelector("#rules-push-btn");
      if (saveBtn) saveBtn.classList.toggle("is-dirty", dirty);
      if (resetBtn) resetBtn.disabled = !dirty || panelState.saving;
      if (pushBtn && dirty) {
        pushBtn.disabled = true;
        pushBtn.title = "请先保存未提交的规则修改后再热推";
      }
    }
  });

  body?.addEventListener(
    "toggle",
    (e) => {
      if (e.target.id === "rules-preview-details") {
        panelState.previewOpen = Boolean(e.target.open);
      }
    },
    true,
  );
}
