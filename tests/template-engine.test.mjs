import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  normalizeCatalog,
  createDraftFromPreset,
  canRemoveSlot,
  addDynamicWorkerSlot,
  removeOrDisableSlot,
  compileComposerSession,
  buildCliCommand,
  buildBatchMarkdown,
  buildLaunchScript,
  buildSlotAcpCommand,
  sanitizeShellSlug,
} from "../js/template-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(__dirname, "../assets/templates-catalog.json");
const rawCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
const catalog = normalizeCatalog(rawCatalog);

// Concord wake.ts auto-join regex contracts
const JOIN_PATTERN =
  /(?:^|\s)\/concord\b|(?:加入|接入|连接|启动|开启|注册|打开|启用)\s*concord|concord\s*(?:协作|协同|加入|接入|上线|监听|唤醒|注册)|\b(?:join|connect|enable|start)\s+concord\b|\bconcord\s+(?:join|connect|enable|start|watch|wake)\b/iu;
const DELEGATED_TASK_PATTERN =
  /\bCONCORD_AGENT_ID\s*=|^\s*【[^】]*\([a-z0-9_-]+:[a-f0-9]{6,}\)/u;

test("compiles Co-Scientist, AI Scientist-v2, Dual-Review Multi-Worker, and all built-in formations cleanly", () => {
  for (const formation of catalog.formationsList) {
    const draft = createDraftFromPreset(catalog, { formationId: formation.id });
    const res = compileComposerSession(catalog, draft);
    assert.equal(res.ok, true, `Formation ${formation.id} failed: ${JSON.stringify(res.errors)}`);
    assert.ok(res.slots.length >= 3, `Expected >= 3 slots for ${formation.id}`);
  }
});

test("supports dynamic worker scaling (+ add / - remove) in dual-review-multi-worker and ai-scientist-v2", () => {
  const draft = createDraftFromPreset(catalog, { recipeId: "dual-review-workers-demo" });
  const formation = catalog.formations.get("dual-review-multi-worker");

  // Starts with coordinator + spec_reviewer + qa_reviewer + worker_1 + worker_2 + worker_3 = 6 slots
  let res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, true);
  assert.equal(res.slots.length, 6);

  // Add worker_4 and worker_5 dynamically
  const w4 = addDynamicWorkerSlot(draft, formation, "qoder");
  const w5 = addDynamicWorkerSlot(draft, formation, "deepseek");
  assert.equal(w4, "worker_4");
  assert.equal(w5, "worker_5");
  draft.slotsByKey[w4].expected_files = ["src/module_d.ts"];
  draft.slotsByKey[w5].expected_files = ["src/module_e.ts"];

  res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, true);
  assert.equal(res.slots.length, 8);
  const w5Slot = res.slots.find((s) => s.slot === "worker_5");
  assert.ok(w5Slot.prompt.includes("**【由你执行】**"));
  assert.ok(w5Slot.prompt.includes("`契约与逻辑一审`"));
  assert.ok(w5Slot.prompt.includes("`实测与回归二审`"));

  // Scale down workers all the way to 1 worker, and ensure last worker & coordinator are protected
  assert.equal(canRemoveSlot(draft, formation, "coordinator"), false);
  assert.equal(removeOrDisableSlot(draft, formation, "worker_5"), true);
  assert.equal(removeOrDisableSlot(draft, formation, "worker_4"), true);
  assert.equal(removeOrDisableSlot(draft, formation, "worker_3"), true);
  assert.equal(removeOrDisableSlot(draft, formation, "worker_2"), true);
  // Only worker_1 remains among worker_*; removing it must be blocked
  assert.equal(canRemoveSlot(draft, formation, "worker_1"), false);
  assert.equal(removeOrDisableSlot(draft, formation, "worker_1"), false);

  res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, true);
  assert.equal(res.slots.length, 4);

  // Adding again re-enables worker_2 before allocating worker_4+
  const restored = addDynamicWorkerSlot(draft, formation, "codex");
  assert.equal(restored, "worker_2");
});

test("decouples role prompt body from concrete ACP runtime bindings while satisfying wake.ts auto-join regex", () => {
  const draft = createDraftFromPreset(catalog, { recipeId: "co-scientist-demo" });
  for (const acpId of ["codex", "codebuddy", "qoder", "deepseek", "generic-acp"]) {
    draft.slotsByKey.generator.acp = acpId;
    const res = compileComposerSession(catalog, draft);
    const gen = res.slots.find((s) => s.slot === "generator");
    assert.equal(JOIN_PATTERN.test(gen.prompt), true, `JOIN_PATTERN failed for ${acpId}`);
    assert.equal(DELEGATED_TASK_PATTERN.test(gen.prompt), false, `DELEGATED_TASK_PATTERN matched for ${acpId}`);
  }
});

test("enforces unique Chinese alias, read_only empty expected_files, and write_scoped overlap checks", () => {
  const draft = createDraftFromPreset(catalog, { recipeId: "ai-scientist-v2-demo" });

  // 1. Read-only role given expected_files moves them to referenceFiles with warning, keeping expectedFiles = []
  draft.slotsByKey.result_critic.expected_files = ["experiments/branch_a/"];
  let res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, true);
  const critic = res.slots.find((s) => s.slot === "result_critic");
  assert.deepEqual(critic.expectedFiles, []);
  assert.deepEqual(critic.referenceFiles, ["experiments/branch_a/"]);
  assert.ok(res.warnings.length >= 1);

  // 2. Duplicate alias triggers duplicate_alias error
  const origAlias = draft.slotsByKey.exp_worker_2.alias;
  draft.slotsByKey.exp_worker_2.alias = draft.slotsByKey.exp_worker_1.alias;
  res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === "duplicate_alias"));
  draft.slotsByKey.exp_worker_2.alias = origAlias;

  // 3. Overlapping write_scoped expected_files blocks unless allowFileOverlap is checked
  draft.slotsByKey.exp_worker_2.expected_files = ["experiments/branch_a/"];
  res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === "file_overlap"));

  draft.allowFileOverlap = true;
  res = compileComposerSession(catalog, draft);
  assert.equal(res.ok, true);
  assert.ok(res.warnings.some((w) => w.includes("experiments/branch_a")));

  // 4. CLI command & batch Markdown export
  const cli = buildCliCommand(draft, res);
  assert.ok(cli.includes("concord compose render"));
  assert.ok(cli.includes("--formation ai-scientist-v2"));
  const md = buildBatchMarkdown(res);
  assert.ok(md.includes("## 工位 1："));
});

test("buildLaunchScript generates bash-syntax-valid tmux + git worktree script with isolated writable slots", () => {
  const draft = createDraftFromPreset(catalog, { recipeId: "dual-review-workers-demo" });
  draft.topic.title = `Quoted $HOME \`cmd\` 'single' "double" 编队\n$(touch /tmp/concord-launch-header-pwn)`;
  const composed = compileComposerSession(catalog, draft);
  assert.equal(composed.ok, true);
  const coordinatorIndex = composed.slots.findIndex((slot) => slot.isCoordinator);
  assert.ok(coordinatorIndex >= 0);
  const coordinatorSlot = composed.slots[coordinatorIndex];
  assert.ok(coordinatorSlot);
  const coordinatorComposed = {
    ...composed,
    slots: composed.slots.map((slot, index) =>
      index === coordinatorIndex ? { ...slot, accessMode: "write_scoped" } : slot,
    ),
  };
  const coordinatorScript = buildLaunchScript(coordinatorComposed, { sessionName: "sprint-01" });
  const coordinatorBranch = `concord/sprint-01/${sanitizeShellSlug(coordinatorSlot.slot)}`;
  assert.equal(coordinatorScript.includes(coordinatorBranch), false);

  const writableIndex = composed.slots.findIndex(
    (slot) => slot.accessMode !== "read_only" && !slot.isCoordinator,
  );
  assert.ok(writableIndex >= 0);
  const hostileComposed = {
    ...composed,
    slots: composed.slots.map((slot, index) =>
      index === writableIndex
        ? {
            ...slot,
            alias: `agent\n__CONCORD_RUN__\n`,
            worktree: "$(touch /tmp/concord-launch-worktree-pwn)",
          }
        : slot,
    ),
  };

  const script = buildLaunchScript(hostileComposed, {
    channelId: "alpha-sprint",
    sessionName: "sprint-01",
    layout: "windows",
  });

  assert.ok(script.startsWith("#!/usr/bin/env bash\n"));
  assert.ok(script.includes("CHANNEL_ID='alpha-sprint'"));
  assert.ok(script.includes("export CONCORD_CHANNEL_ID='alpha-sprint'"));
  assert.ok(script.includes("ensure_worktree"));
  assert.ok(script.includes('tmux new-session -d -s "$SESSION_NAME"'));
  assert.ok(script.includes('tmux new-window -t "$SESSION_NAME"'));
  assert.ok(
    script.includes(`# Topic: Quoted $HOME \`cmd\` 'single' "double" 编队 $(touch /tmp/concord-launch-header-pwn)`),
  );
  const headerLines = script.split('\n').slice(0, 10);
  const topicIndex = headerLines.findIndex((line) => line.startsWith('# Topic:'));
  assert.ok(topicIndex >= 0);
  assert.match(headerLines[topicIndex + 1], /^# Channel:/u);
  assert.ok(script.includes("WORKDIR='$(touch /tmp/concord-launch-worktree-pwn)'"));
  assert.ok(script.includes("<<'__CONCORD_RUN___1'"));

  const runnerBodies = [];
  const scriptLines = script.split('\n');
  for (let index = 0; index < scriptLines.length; index += 1) {
    const match = scriptLines[index].match(/^  cat > "\$PROMPTS_DIR\/run-[^"]+\.sh" <<'([^']+)'$/u);
    if (!match) continue;
    const delimiter = match[1];
    let end = index + 1;
    while (end < scriptLines.length && scriptLines[end] !== delimiter) end += 1;
    assert.equal(scriptLines[end], delimiter);
    runnerBodies.push(scriptLines.slice(index + 1, end).join('\n'));
    index = end;
  }
  assert.equal(runnerBodies.length, composed.slots.length);
  for (const runnerBody of runnerBodies) {
    const runnerSyntax = spawnSync('bash', ['-n'], { input: runnerBody, encoding: 'utf8' });
    assert.equal(runnerSyntax.status, 0, runnerSyntax.stderr);
  }

  // Verify generated script passes bash -n syntax validation
  const syntaxCheck = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(syntaxCheck.status, 0, syntaxCheck.stderr);

  // Verify no-worktrees + tiled layout mode
  const tiled = buildLaunchScript(composed, { worktrees: false, layout: "tiled" });
  assert.equal(tiled.includes("ensure_worktree"), false);
  assert.ok(tiled.includes(`tmux select-layout -t "$SESSION_NAME:0" 'tiled'`));
  const tiledCheck = spawnSync("bash", ["-n"], { input: tiled, encoding: "utf8" });
  assert.equal(tiledCheck.status, 0, tiledCheck.stderr);

  // Verify ACP command mapping
  assert.equal(buildSlotAcpCommand("claude-code"), 'claude "$(cat "$PROMPT_FILE")"');
  assert.equal(buildSlotAcpCommand("codex"), 'codex "$(cat "$PROMPT_FILE")"');
  assert.equal(buildSlotAcpCommand("codebuddy"), 'codebuddy -p "$(cat "$PROMPT_FILE")"');
  assert.equal(buildSlotAcpCommand("qoder"), 'qodercli -p "$(cat "$PROMPT_FILE")"');
  assert.equal(buildSlotAcpCommand("gemini"), 'gemini -i "$(cat "$PROMPT_FILE")"');
});
