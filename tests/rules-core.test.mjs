import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_LENGTH_THRESHOLD,
  canPushAgentRule,
  classifySessionSync,
  computeDraftEffective,
  createPushState,
  evaluateRuleClearNotice,
  formatTriggerLabel,
  isDraftDirty,
  isRulesApiUnsupportedStatus,
  transitionPushOnError,
  transitionPushOnPoll,
  transitionPushOnSent,
} from "../js/rules-core.js";

test("role template switching computes merged length and non-blocking >800 char warning", () => {
  const shortCalc = computeDraftEffective({
    enabled: true,
    roleContent: "Role baseline",
    agentContent: "Agent override",
    threshold: DEFAULT_LENGTH_THRESHOLD,
  });
  assert.equal(shortCalc.mergedContent, "Role baseline\n\nAgent override");
  assert.equal(shortCalc.isOverLimit, false);
  assert.equal(shortCalc.warning, null);

  const longRole = "R".repeat(500);
  const longAgent = "A".repeat(320);
  const overCalc = computeDraftEffective({
    enabled: true,
    roleContent: longRole,
    agentContent: longAgent,
    threshold: 800,
  });
  assert.equal(overCalc.mergedCharCount, 822);
  assert.equal(overCalc.isOverLimit, true);
  assert.match(overCalc.warning, /超过 800 字/);
});

test("save / disable / clear transitions track dirty state and clear revocation notice", () => {
  const saved = {
    role_key: "worker",
    content: "Run tests",
    enabled: true,
    effective_sha256: "abc123",
  };
  assert.equal(
    isDraftDirty(saved, { role_key: "worker", content: "Run tests\r\n", enabled: true }),
    false,
  );
  assert.equal(
    isDraftDirty(saved, { role_key: "reviewer", content: "Run tests", enabled: true }),
    true,
  );

  // Disabling an active rule shows [Concord Rule Cleared] notice
  const disableNotice = evaluateRuleClearNotice(saved, {
    role_key: "worker",
    content: "Run tests",
    enabled: false,
  });
  assert.match(disableNotice, /\[Concord Rule Cleared\]/);

  // Clearing both role and content also shows revocation notice
  const clearNotice = evaluateRuleClearNotice(saved, {
    role_key: "",
    content: "",
    enabled: true,
  });
  assert.match(clearNotice, /AGENTS\.md/);
});

test("classifies all 3 session sync states and human-readable trigger labels", () => {
  const synced = classifySessionSync({ last_injected_sha256: "sha111" }, "sha111");
  assert.equal(synced.state, "synced");
  assert.equal(synced.is_synced, true);
  assert.equal(synced.label, "已同步");
  assert.equal(synced.tone, "ok");

  const pendingSync = classifySessionSync({ last_injected_sha256: "sha000" }, "sha111");
  assert.equal(pendingSync.state, "pending_sync");
  assert.equal(pendingSync.is_synced, false);
  assert.equal(pendingSync.label, "待同步");
  assert.equal(pendingSync.tone, "warn");
  assert.match(pendingSync.tooltip, /sha000/);

  const pendingClear = classifySessionSync({ last_injected_sha256: "sha000" }, "");
  assert.equal(pendingClear.state, "pending_clear");
  assert.equal(pendingClear.is_synced, false);
  assert.equal(pendingClear.label, "待撤销同步");
  assert.equal(pendingClear.tone, "danger");
  assert.match(pendingClear.tooltip, /Concord Rule Cleared/);

  assert.equal(formatTriggerLabel("session_start"), "会话启动/压缩");
  assert.equal(formatTriggerLabel("pre_prompt:silent_compact"), "会话启动/压缩");
  assert.equal(formatTriggerLabel("pre_prompt"), "轮次前热更");
  assert.equal(formatTriggerLabel("mcp_envelope"), "MCP 信封兜底");
  assert.equal(formatTriggerLabel("steer_read_receipt"), "Steer 热推");
  assert.equal(formatTriggerLabel(null), "尚未注入");
});

test("steer hot-push never optimistically sets synced, handles polling, errors, and 404/501 fallback", () => {
  // Blocked when draft is dirty
  const dirtyGate = canPushAgentRule({
    isDirty: true,
    sessions: [{ session_id: "s1", last_injected_sha256: "" }],
    effectiveSha256: "sha111",
  });
  assert.equal(dirtyGate.allowed, false);

  // Allowed when clean and unsynced session exists
  const okGate = canPushAgentRule({
    isDirty: false,
    sessions: [{ session_id: "s1", last_injected_sha256: "" }],
    effectiveSha256: "sha111",
  });
  assert.equal(okGate.allowed, true);

  // Push sent -> stays pending_confirmation (NOT confirmed)
  let push = createPushState();
  push = transitionPushOnSent(push, { messageId: "msg_1" });
  assert.equal(push.phase, "pending_confirmation");
  assert.match(push.message, /等待工位读回执确认/);

  // Poll with still-unsynced session -> stays pending_confirmation
  push = transitionPushOnPoll(push, {
    sessions: [{ session_id: "s1", last_injected_sha256: "" }],
    effectiveSha256: "sha111",
  });
  assert.equal(push.phase, "pending_confirmation");
  assert.equal(push.attempts, 1);

  // Poll after backend confirms read receipt -> transitions to confirmed
  const confirmed = transitionPushOnPoll(push, {
    sessions: [{ session_id: "s1", last_injected_sha256: "sha111" }],
    effectiveSha256: "sha111",
  });
  assert.equal(confirmed.phase, "confirmed");

  // Push error transitions to error state
  const errored = transitionPushOnError(createPushState(), "目标智能体不在线");
  assert.equal(errored.phase, "error");
  assert.equal(errored.message, "目标智能体不在线");

  // 404 / 501 fallback detection
  assert.equal(isRulesApiUnsupportedStatus(404), true);
  assert.equal(isRulesApiUnsupportedStatus(501), true);
  assert.equal(isRulesApiUnsupportedStatus(200), false);
  assert.equal(isRulesApiUnsupportedStatus(500), false);
});
