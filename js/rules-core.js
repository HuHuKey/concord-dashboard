// Pure logic helpers for Per-Agent persistent rules, soft length warnings,
// session sync state classification, and non-optimistic steer push polling.

export const DEFAULT_LENGTH_THRESHOLD = 800;
export const PUSH_POLL_INTERVAL_MS = 2500;
export const PUSH_POLL_MAX_ATTEMPTS = 5;

export function normalizeRuleContent(raw) {
  return String(raw ?? "").replace(/\r\n?/g, "\n").trim();
}

export function computeDraftEffective({
  enabled = true,
  roleContent = "",
  agentContent = "",
  threshold = DEFAULT_LENGTH_THRESHOLD,
} = {}) {
  const limit = Number.isFinite(threshold) && threshold > 0 ? threshold : DEFAULT_LENGTH_THRESHOLD;
  const parts = [normalizeRuleContent(roleContent), normalizeRuleContent(agentContent)].filter(
    (part) => part !== "",
  );
  const mergedContent = normalizeRuleContent(parts.join("\n\n"));
  const mergedCharCount = mergedContent.length;
  const effectiveContent = enabled ? mergedContent : "";
  const activeCharCount = effectiveContent.length;
  const isOverLimit = mergedCharCount > limit;
  const warning = isOverLimit
    ? `合并规则超过 ${limit} 字（当前 ${mergedCharCount} 字），会增加压缩重注与冷启动上下文开销，建议精简`
    : null;
  return {
    mergedContent,
    mergedCharCount,
    effectiveContent,
    activeCharCount,
    isOverLimit,
    warning,
    threshold: limit,
  };
}

export function isDraftDirty(saved, draft) {
  if (!saved || !draft) return false;
  const savedRole = String(saved.role_key || "").trim();
  const draftRole = String(draft.role_key || "").trim();
  const savedEnabled = Boolean(saved.enabled);
  const draftEnabled = Boolean(draft.enabled);
  const savedContent = normalizeRuleContent(saved.content);
  const draftContent = normalizeRuleContent(draft.content);
  return savedRole !== draftRole || savedEnabled !== draftEnabled || savedContent !== draftContent;
}

export function truncateHash(sha, len = 12) {
  const s = String(sha || "").trim();
  if (!s) return "—";
  return s.length <= len ? s : s.slice(0, len);
}

export function truncateSessionId(sid, head = 10, tail = 6) {
  const s = String(sid || "").trim();
  if (!s) return "—";
  if (s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

export function formatTriggerLabel(trigger) {
  const raw = String(trigger || "").trim().toLowerCase();
  if (!raw) return "尚未注入";
  if (raw === "session_start" || raw === "compact" || raw.includes("silent_compact")) {
    return "会话启动/压缩";
  }
  if (raw === "pre_prompt" || raw.startsWith("pre_prompt:")) {
    return "轮次前热更";
  }
  if (raw === "mcp_envelope" || raw === "watch_envelope") {
    return "MCP 信封兜底";
  }
  if (raw === "steer_read_receipt" || raw.includes("steer")) {
    return "Steer 热推";
  }
  return trigger;
}

export function classifySessionSync(session, effectiveSha256 = "") {
  const eff = String(effectiveSha256 || "").trim();
  const last = String(session?.last_injected_sha256 || "").trim();

  // Explicit backend classification takes precedence if consistent, otherwise derive deterministically.
  if ((eff === "" && last === "") || (eff !== "" && last === eff)) {
    return {
      state: "synced",
      is_synced: true,
      label: "已同步",
      tone: "ok",
      tooltip: eff
        ? `当前会话已注入最新规则（SHA ${truncateHash(eff)}）。`
        : "当前无生效专属规则，会话与默认状态一致。",
    };
  }
  if (eff === "" && last !== "") {
    return {
      state: "pending_clear",
      is_synced: false,
      label: "待撤销同步",
      tone: "danger",
      tooltip: `会话仍持有旧规则（${truncateHash(last)}），下一轮将收到 [Concord Rule Cleared] 撤销通知并恢复仅遵循 AGENTS.md。`,
    };
  }
  return {
    state: "pending_sync",
    is_synced: false,
    label: "待同步",
    tone: "warn",
    tooltip: `哈希差异：上次注入 ${truncateHash(last)} vs 当前生效 ${truncateHash(eff)}。下一轮交互或压缩时将自动注入，也可点击「立即热推」。`,
  };
}

export function evaluateRuleClearNotice(saved, draft) {
  const hadActive = Boolean(saved?.effective_sha256);
  const nextDisabled = !draft?.enabled;
  const nextEmpty = !normalizeRuleContent(draft?.content) && !String(draft?.role_key || "").trim();
  if (hadActive && (nextDisabled || nextEmpty)) {
    return "保存后，已绑定会话将在下一轮自动收到撤销通知（[Concord Rule Cleared]），恢复仅遵循 AGENTS.md。";
  }
  return null;
}

export function canPushAgentRule({
  unsupported = false,
  loading = false,
  saving = false,
  pushing = false,
  isDirty = false,
  sessions = [],
  effectiveSha256 = "",
} = {}) {
  if (unsupported) return { allowed: false, reason: "后端暂未启用规则接口" };
  if (loading || saving || pushing) return { allowed: false, reason: "正在处理中" };
  if (isDirty) return { allowed: false, reason: "请先保存未提交的规则修改后再热推" };
  const list = Array.isArray(sessions) ? sessions : [];
  if (!list.length) return { allowed: false, reason: "当前工位暂无已绑定会话" };
  const hasUnsynced = list.some((s) => !classifySessionSync(s, effectiveSha256).is_synced);
  if (!hasUnsynced) return { allowed: false, reason: "所有已绑定会话均已同步" };
  return { allowed: true, reason: "" };
}

export function isRulesApiUnsupportedStatus(status) {
  return status === 404 || status === 501;
}

export function createPushState() {
  return {
    phase: "idle", // "idle" | "sending" | "pending_confirmation" | "confirmed" | "timeout" | "error"
    message: "",
    attempts: 0,
    maxAttempts: PUSH_POLL_MAX_ATTEMPTS,
    lastMessageId: null,
  };
}

export function transitionPushOnSent(prev, { messageId = null } = {}) {
  return {
    ...prev,
    phase: "pending_confirmation",
    message: "已发送热推指令，等待工位读回执确认",
    attempts: 0,
    lastMessageId: messageId,
  };
}

export function transitionPushOnPoll(prev, { sessions = [], effectiveSha256 = "" } = {}) {
  const list = Array.isArray(sessions) ? sessions : [];
  const allSynced =
    list.length > 0 && list.every((s) => classifySessionSync(s, effectiveSha256).is_synced);
  if (allSynced) {
    return {
      ...prev,
      phase: "confirmed",
      message: "已确认所有绑定会话同步最新规则",
      attempts: prev.attempts + 1,
    };
  }
  const nextAttempts = prev.attempts + 1;
  if (nextAttempts >= (prev.maxAttempts || PUSH_POLL_MAX_ATTEMPTS)) {
    return {
      ...prev,
      phase: "timeout",
      message: "已发送热推指令，工位尚未返回读回执（可稍后手动刷新状态）",
      attempts: nextAttempts,
    };
  }
  return {
    ...prev,
    phase: "pending_confirmation",
    message: `已发送热推指令，等待工位读回执确认（第 ${nextAttempts}/${prev.maxAttempts || PUSH_POLL_MAX_ATTEMPTS} 次检查）`,
    attempts: nextAttempts,
  };
}

export function transitionPushOnError(prev, errorMessage) {
  return {
    ...prev,
    phase: "error",
    message: errorMessage || "热推指令发送失败",
  };
}
