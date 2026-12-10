// Decoupled multi-agent template engine (Roles x Formations x Topics x ACP Runtimes).
// Pure ES module with zero DOM dependencies so it runs identically in browsers and Node tests.

export const FEATURED_TEMPLATES = [
  {
    formationId: "co-scientist",
    recipeId: "co-scientist-demo",
    badge: "Google Research",
    shortLabel: "Co-Scientist",
    group: "research",
  },
  {
    formationId: "ai-scientist-v2",
    recipeId: "ai-scientist-v2-demo",
    badge: "Sakana AI",
    shortLabel: "AI Scientist-v2",
    group: "research",
  },
  {
    formationId: "dual-review-multi-worker",
    recipeId: "dual-review-workers-demo",
    badge: "双审多工位",
    shortLabel: "双审单协调多 Worker",
    group: "engineering",
  },
  {
    formationId: "virtual-lab",
    recipeId: null,
    badge: "Stanford",
    shortLabel: "Virtual Lab",
    group: "research",
  },
];

const RESEARCH_FORMATION_IDS = new Set([
  "co-scientist",
  "ai-scientist-v2",
  "virtual-lab",
]);

export function formationCategory(formationId) {
  return RESEARCH_FORMATION_IDS.has(formationId) ? "research" : "engineering";
}

export function normalizeCatalog(raw) {
  const rolesList = Array.isArray(raw?.roles) ? raw.roles : [];
  const formationsList = Array.isArray(raw?.formations) ? raw.formations : [];
  const topicsList = Array.isArray(raw?.topics) ? raw.topics : [];
  const runtimesList = Array.isArray(raw?.runtimes) ? raw.runtimes : [];
  const recipesList = Array.isArray(raw?.recipes) ? raw.recipes : [];

  // Keep featured formations at the top in a predictable scholarly + engineering order
  const priorityOrder = [
    "co-scientist",
    "ai-scientist-v2",
    "dual-review-multi-worker",
    "virtual-lab",
    "hub-spoke",
    "panel-debate",
    "relay-pipeline",
    "peer-council",
  ];
  const rankOf = (id) => {
    const idx = priorityOrder.indexOf(id);
    return idx >= 0 ? idx : 999;
  };
  const sortedFormations = [...formationsList].sort((a, b) => {
    const ra = rankOf(a.id);
    const rb = rankOf(b.id);
    if (ra !== rb) return ra - rb;
    return String(a.id).localeCompare(String(b.id));
  });

  return {
    rolesList,
    formationsList: sortedFormations,
    topicsList,
    runtimesList,
    recipesList,
    roles: new Map(rolesList.map((r) => [r.id, r])),
    formations: new Map(sortedFormations.map((f) => [f.id, f])),
    topics: new Map(topicsList.map((t) => [t.id, t])),
    runtimes: new Map(runtimesList.map((r) => [r.id, r])),
    recipes: new Map(recipesList.map((r) => [r.id, r])),
    warnings: Array.isArray(raw?.warnings) ? raw.warnings : [],
  };
}

export function matchesDynamicSlot(slotName, formation) {
  const dyn = formation?.dynamic_slots;
  if (!dyn || !slotName.startsWith(dyn.prefix)) return false;
  const suffix = slotName.slice(dyn.prefix.length);
  return /^[a-z0-9][a-z0-9_-]*$/u.test(suffix);
}

export function dynamicSlotWildcard(formation) {
  return formation?.dynamic_slots ? `${formation.dynamic_slots.prefix}*` : null;
}

export function parseListInput(val) {
  if (Array.isArray(val)) {
    return val.map((item) => String(item).trim()).filter(Boolean);
  }
  return String(val ?? "")
    .split(/[\n,，]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Create a clean initial composer state from a recipe ID or formation ID.
 */
export function createDraftFromPreset(catalog, { recipeId = null, formationId = null } = {}) {
  const recipe = recipeId ? catalog.recipes.get(recipeId) : null;
  const resolvedFormationId =
    formationId ||
    recipe?.formation ||
    (catalog.formations.has("dual-review-multi-worker")
      ? "dual-review-multi-worker"
      : catalog.formationsList[0]?.id);

  const formation = catalog.formations.get(resolvedFormationId);
  if (!formation) {
    throw new Error(`未找到协作拓扑模板: ${resolvedFormationId}`);
  }

  let baseTopic = null;
  if (recipe?.topic_id && catalog.topics.has(recipe.topic_id)) {
    baseTopic = catalog.topics.get(recipe.topic_id);
  } else if (recipe?.topic) {
    baseTopic = recipe.topic;
  } else {
    // Pick the most natural default topic for the chosen formation
    const defaultTopicByFormation = {
      "co-scientist": "scientific-hypothesis-discovery",
      "ai-scientist-v2": "ml-tree-search-experiment",
      "virtual-lab": "scientific-hypothesis-discovery",
      "dual-review-multi-worker": "feature-delivery",
      "hub-spoke": "feature-delivery",
      "relay-pipeline": "feature-delivery",
      "panel-debate": "architecture-tradeoff",
      "peer-council": "architecture-tradeoff",
    };
    const tid = defaultTopicByFormation[formation.id];
    baseTopic = (tid && catalog.topics.get(tid)) || catalog.topicsList[0] || null;
  }

  const topic = {
    id: baseTopic?.id || "custom-topic",
    task_prefix: baseTopic?.task_prefix || "TASK-01",
    title: baseTopic?.title || "待研讨/实现的工程或科研议题",
    goal: baseTopic?.goal || "明确分工边界并通过多智能体协同收敛出可验证结论",
    background: baseTopic?.background || "",
    deliverable: baseTopic?.deliverable || "",
    context_refs: [...(baseTopic?.context_refs || [])],
    frozen_paths: [...(baseTopic?.frozen_paths || [])],
    modules: [...(baseTopic?.modules || [])],
    slot_scopes: { ...(baseTopic?.slot_scopes || {}) },
  };

  const recipeBindings = recipe?.bindings || {};
  const includeOptional = Boolean(recipe?.include_optional_slots);

  const slotOrder = [];
  const slotsByKey = {};

  for (const [slotKey, slotSpec] of Object.entries(formation.slots)) {
    const bound = recipeBindings[slotKey];
    const scope = topic.slot_scopes?.[slotKey];
    const enabled = !slotSpec.optional || includeOptional || Boolean(bound);
    const roleId = bound?.role || slotSpec.default_role;
    slotOrder.push(slotKey);
    slotsByKey[slotKey] = {
      slot: slotKey,
      enabled,
      isBuiltin: true,
      optional: Boolean(slotSpec.optional),
      isCoordinator: Boolean(slotSpec.is_coordinator),
      description: slotSpec.description || "",
      role: roleId,
      alias: bound?.alias || slotSpec.alias,
      acp: bound?.acp || "generic-acp",
      task_id: bound?.task_id || "",
      expected_files: [...(bound?.expected_files || scope?.expected_files || [])],
      modules: [...new Set([...(scope?.modules || []), ...(bound?.modules || [])])],
      notes: bound?.notes || scope?.notes || "",
      worktree: bound?.worktree || "",
      branch: bound?.branch || "",
    };
  }

  // Append extra dynamic slots declared in recipe or topic scopes (e.g. worker_3, exp_worker_3)
  if (formation.dynamic_slots) {
    const dyn = formation.dynamic_slots;
    const extraKeys = new Set([
      ...Object.keys(recipeBindings),
      ...Object.keys(topic.slot_scopes || {}),
    ]);
    const sortedExtras = [...extraKeys]
      .filter((k) => !formation.slots[k] && matchesDynamicSlot(k, formation))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    for (const slotKey of sortedExtras) {
      const bound = recipeBindings[slotKey];
      const scope = topic.slot_scopes?.[slotKey];
      const suffix = slotKey.slice(dyn.prefix.length).toUpperCase();
      slotOrder.push(slotKey);
      slotsByKey[slotKey] = {
        slot: slotKey,
        enabled: true,
        isBuiltin: false,
        optional: false,
        isCoordinator: false,
        description: dyn.description || "",
        role: bound?.role || dyn.default_role,
        alias: bound?.alias || `${dyn.alias_prefix}${suffix}`,
        acp: bound?.acp || "generic-acp",
        task_id: bound?.task_id || "",
        expected_files: [...(bound?.expected_files || scope?.expected_files || [])],
        modules: [...new Set([...(scope?.modules || []), ...(bound?.modules || [])])],
        notes: bound?.notes || scope?.notes || "",
        worktree: bound?.worktree || "",
        branch: bound?.branch || "",
      };
    }
  }

  const firstEnabled = slotOrder.find((k) => slotsByKey[k]?.enabled) || slotOrder[0] || "";

  return {
    recipeId: recipe?.id || null,
    formationId: formation.id,
    topicTemplateId: catalog.topics.has(topic.id) ? topic.id : null,
    maxRounds: recipe?.max_rounds || formation.max_rounds || 2,
    allowFileOverlap: false,
    topic,
    slotOrder,
    slotsByKey,
    selectedPreviewSlot: firstEnabled,
  };
}

/**
 * Determine whether an active slot can be removed/disabled in the UI.
 * Allows removing user-added dynamic slots, optional slots, and scaling dynamic-prefix
 * worker pools down to a minimum of 1 active worker.
 */
export function canRemoveSlot(draft, formation, slotKey) {
  const entry = draft.slotsByKey[slotKey];
  if (!entry || !entry.enabled) return false;
  if (!entry.isBuiltin) return true;
  if (entry.optional) return true;
  const dyn = formation?.dynamic_slots;
  if (dyn && slotKey.startsWith(dyn.prefix) && !entry.isCoordinator) {
    const activeDynCount = draft.slotOrder.filter(
      (k) => k.startsWith(dyn.prefix) && draft.slotsByKey[k]?.enabled,
    ).length;
    return activeDynCount > 1;
  }
  return false;
}

/**
 * Allocate and enable the next dynamic worker/specialist slot (or re-enable a disabled dynamic slot).
 */
export function addDynamicWorkerSlot(draft, formation, preferredAcp = "generic-acp") {
  const dyn = formation?.dynamic_slots;
  if (!dyn) return null;

  // First check if a built-in dynamic-prefix slot was previously disabled (e.g. worker_2)
  const disabledBuiltin = draft.slotOrder.find(
    (k) => k.startsWith(dyn.prefix) && draft.slotsByKey[k] && !draft.slotsByKey[k].enabled,
  );
  if (disabledBuiltin) {
    draft.slotsByKey[disabledBuiltin].enabled = true;
    draft.selectedPreviewSlot = disabledBuiltin;
    return disabledBuiltin;
  }

  // Otherwise allocate next numeric (or alphabetic) suffix
  const existingKeys = new Set(draft.slotOrder);
  const usedAliases = new Set(
    draft.slotOrder
      .map((k) => draft.slotsByKey[k]?.alias?.trim())
      .filter(Boolean),
  );

  let maxNum = 0;
  let usesNumeric = false;
  for (const key of existingKeys) {
    if (!key.startsWith(dyn.prefix)) continue;
    const suffix = key.slice(dyn.prefix.length);
    if (/^\d+$/u.test(suffix)) {
      usesNumeric = true;
      maxNum = Math.max(maxNum, Number.parseInt(suffix, 10));
    }
  }

  let nextNum = usesNumeric ? maxNum + 1 : existingKeys.size + 1;
  let slotKey = `${dyn.prefix}${nextNum}`;
  while (existingKeys.has(slotKey)) {
    nextNum += 1;
    slotKey = `${dyn.prefix}${nextNum}`;
  }

  let alias = `${dyn.alias_prefix}${nextNum}`;
  let aliasBump = nextNum;
  while (usedAliases.has(alias)) {
    aliasBump += 1;
    alias = `${dyn.alias_prefix}${aliasBump}`;
  }

  // Insert right after the last dynamic-prefix slot so workers stay grouped visually
  let insertAt = draft.slotOrder.length;
  for (let i = draft.slotOrder.length - 1; i >= 0; i -= 1) {
    if (draft.slotOrder[i].startsWith(dyn.prefix)) {
      insertAt = i + 1;
      break;
    }
  }

  draft.slotOrder.splice(insertAt, 0, slotKey);
  draft.slotsByKey[slotKey] = {
    slot: slotKey,
    enabled: true,
    isBuiltin: false,
    optional: false,
    isCoordinator: false,
    description: dyn.description || "",
    role: dyn.default_role,
    alias,
    acp: preferredAcp || "generic-acp",
    task_id: "",
    expected_files: [],
    modules: [],
    notes: "",
    worktree: "",
    branch: "",
  };
  draft.selectedPreviewSlot = slotKey;
  return slotKey;
}

/**
 * Remove a user-added dynamic slot or disable an optional / built-in worker slot.
 */
export function removeOrDisableSlot(draft, formation, slotKey) {
  if (!canRemoveSlot(draft, formation, slotKey)) return false;
  const entry = draft.slotsByKey[slotKey];
  if (!entry.isBuiltin) {
    draft.slotOrder = draft.slotOrder.filter((k) => k !== slotKey);
    delete draft.slotsByKey[slotKey];
  } else {
    entry.enabled = false;
  }
  if (draft.selectedPreviewSlot === slotKey) {
    draft.selectedPreviewSlot =
      draft.slotOrder.find((k) => draft.slotsByKey[k]?.enabled) || "";
  }
  return true;
}

function interpolateRoleBody(body, vars) {
  return String(body || "")
    .replaceAll("{{alias}}", vars.alias)
    .replaceAll("{{task_id}}", vars.taskId)
    .replaceAll("{{topic_title}}", vars.topicTitle)
    .replaceAll("{{slot}}", vars.slot);
}

export function renderJoinHeader(runtime) {
  if (runtime.join_mode === "wake_opt_in") {
    return (
      "请接入 concord 协作工作区，并严格按以下多智能体协议执行任务" +
      "（所有任务设定、进度记录、交接证据与跨端消息统一使用中文）："
    );
  }
  if (runtime.join_mode === "manual_or_cli") {
    return (
      "请接入 concord 协作工作区（若当前环境未挂载 Concord MCP，请改用 `concord work` CLI 完成同等调用），" +
      "所有记录与跨端消息统一使用中文："
    );
  }
  return "本项目启用 Concord MCP 多智能体协作，请按以下协议执行任务（所有记录与跨端消息统一使用中文）：";
}

function renderPhaseLines(draftSlot, allDrafts, formation) {
  const aliasBySlot = new Map(allDrafts.map((peer) => [peer.slot, peer.alias]));
  const activeSlots = new Set(allDrafts.map((peer) => peer.slot));
  const wildcard = dynamicSlotWildcard(formation);
  const dynPrefix = formation.dynamic_slots?.prefix;
  const dynamicPeers = dynPrefix
    ? allDrafts.filter((peer) => peer.slot.startsWith(dynPrefix))
    : [];

  const lines = [];
  for (const phase of formation.protocol?.phases || []) {
    const isWildcardActor = Boolean(wildcard && phase.actor === wildcard);
    if (isWildcardActor) {
      if (dynamicPeers.length === 0) continue;
    } else if (!activeSlots.has(phase.actor)) {
      continue;
    }

    const actorMatchesSelf = isWildcardActor
      ? Boolean(dynPrefix && draftSlot.slot.startsWith(dynPrefix))
      : phase.actor === draftSlot.slot;
    const prefix = actorMatchesSelf ? "**【由你执行】** " : "";
    const actorLabel = isWildcardActor
      ? dynamicPeers.map((peer) => `\`${peer.alias}\``).join(" / ")
      : `\`${aliasBySlot.get(phase.actor) || phase.actor}\``;

    const targetLabels = [];
    for (const target of phase.targets || []) {
      if (target === "all") {
        targetLabels.push("全体在线成员");
      } else if (wildcard && target === wildcard) {
        for (const peer of dynamicPeers) {
          targetLabels.push(`\`${peer.alias}\``);
        }
      } else if (activeSlots.has(target)) {
        targetLabels.push(`\`${aliasBySlot.get(target) || target}\``);
      }
    }

    const targetText = targetLabels.length === 0 ? "" : `（目标：${targetLabels.join("、")}）`;
    const replyHint = phase.expects_reply === false ? " [发送时务必设 `expects_reply: false`]" : "";
    lines.push(`${phase.step}. ${prefix}${actorLabel}${targetText}：${phase.action}${replyHint}`);
  }
  return lines;
}

function renderSingleSlotPrompt(draftSlot, allDrafts, formation, topic, maxRounds) {
  const startArgs = [
    `  - \`task_id\`: \`"${draftSlot.taskId}"\``,
    `  - \`title\`: \`"${draftSlot.alias}：${topic.title}"\``,
    `  - \`alias\`: \`"${draftSlot.alias}"\``,
  ];
  if (draftSlot.runtime.pass_kind_in_start_work) {
    startArgs.push(`  - \`kind\`: \`"${draftSlot.runtime.concord_kind}"\``);
  }
  if (draftSlot.runtime.requires_explicit_agent_id) {
    startArgs.push("  - `agent_id`: 传入当前会话钩子或启动器注入的专属 `agent_id`");
  }
  startArgs.push(
    draftSlot.role.accessMode === "read_only"
      ? "  - `expected_files`: `[]`（当前角色为只读研讨/评审定位，严禁直接修改业务源码，避免产生虚假文件冲突告警）"
      : `  - \`expected_files\`: \`${JSON.stringify(draftSlot.expectedFiles)}\``,
  );
  if (draftSlot.modules.length > 0) {
    startArgs.push(`  - \`modules\`: \`${JSON.stringify(draftSlot.modules)}\``);
  }
  if (draftSlot.worktree) {
    startArgs.push(`  - \`worktree\`: \`"${draftSlot.worktree}"\``);
  }
  if (draftSlot.branch) {
    startArgs.push(`  - \`branch\`: \`"${draftSlot.branch}"\``);
  }

  const rosterLines = allDrafts.map((peer) => {
    const selfTag = peer.slot === draftSlot.slot ? "（**你的槽位**）" : "";
    const coordTag = peer.isCoordinator ? " · 协调收敛" : "";
    const modeTag = peer.role.accessMode === "read_only" ? "只读" : "读写";
    return `- \`${peer.alias}\`${selfTag}：槽位 \`${peer.slot}\` | 角色 \`${peer.role.name}\` | 任务 \`${peer.taskId}\` | ${modeTag}${coordTag}`;
  });

  const phaseLines = renderPhaseLines(draftSlot, allDrafts, formation);

  const topicLines = [`- **议题标题**：${topic.title}`, `- **核心目标**：${topic.goal}`];
  if (topic.background) {
    topicLines.push(`- **背景说明**：${topic.background}`);
  }
  if (topic.deliverable) {
    topicLines.push(`- **交付标准**：${topic.deliverable}`);
  }
  const allRefs = [...new Set([...(topic.context_refs || []), ...draftSlot.referenceFiles])];
  if (allRefs.length > 0) {
    topicLines.push(`- **必读上下文**：${allRefs.map((ref) => `\`${ref}\``).join("、")}`);
  }
  if ((topic.frozen_paths || []).length > 0) {
    topicLines.push(
      `- **冻结禁区（严禁修改）**：${topic.frozen_paths.map((p) => `\`${p}\``).join("、")}`,
    );
  }
  if (draftSlot.notes) {
    topicLines.push(`- **本槽位补充说明**：${draftSlot.notes}`);
  }

  const mustRecord = draftSlot.role.mustRecord || [];
  const mustRecordHint =
    mustRecord.length > 0
      ? `- 关键推进节点请调用 \`update_work(operation="record", task_id="${draftSlot.taskId}", kind=...)\` 留痕（重点记录：${mustRecord.map((kind) => `\`${kind}\``).join("、")}）。\n`
      : "";

  const roleBody = interpolateRoleBody(draftSlot.role.body, {
    alias: draftSlot.alias,
    taskId: draftSlot.taskId,
    topicTitle: topic.title,
    slot: draftSlot.slot,
  });

  return [
    renderJoinHeader(draftSlot.runtime),
    "",
    "### 1. 入场注册与职责别名绑定",
    "- 第一步立即调用 `start_work` 占住职责别名并声明范围：",
    ...startArgs,
    "- 若中途职责调整可随时调用 `set_alias` 更新中文别名，底层调度 `agent_id` 保持不变。",
    "- 注册后立即调用一次 `inspect_work()` 获取在线名册，确认各同伴当前的 `alias` 与规范 `agent_id`。",
    "",
    `### 2. 本场协作阵容（拓扑：${formation.name} · 交锋上限 ${maxRounds} 轮）`,
    ...rosterLines,
    '- **解耦寻址规则**：跨端发消息（`update_work` 的 `operation="prompt"|"reply"`）或会话交接（`transfer_work`）时，`to_agent_id` 优先传 `inspect_work` 查到的目标规范 `agent_id`，也可直接传对方唯一的中文 `alias`；若目标同伴尚未上线，先完成本槽位预研并记录 `finding`，切勿盲目刷屏重试。',
    "",
    `### 3. 你的角色指令（${draftSlot.role.name}）`,
    roleBody,
    "",
    "### 4. 本场话题、上下文与边界约束",
    ...topicLines,
    "",
    "### 5. 协作步序与防死循环停机纪律",
    ...phaseLines,
    `- **收敛条件**：${formation.protocol.convergence_rule}`,
    `${mustRecordHint}- **防死循环唤醒**：本场交锋最多不超过 **${maxRounds} 轮**；仅用于礼貌确认收到或结项广播的消息，**必须显式设置 \`expects_reply: false\`**，严禁为了说“收到”而再次唤醒空闲会话。`,
    `- **优雅离场**：确认本槽位工作闭环后，调用 \`finish_work(task_id="${draftSlot.taskId}", outcome="${formation.finish_outcome}")\` 归档中文变更/结论摘要，最后调用 \`leave_concord\` 下线并停止后台唤醒监听。`,
  ].join("\n");
}

/**
 * Compile the current UI composer state into rendered ACP prompts + validation diagnostics.
 */
export function compileComposerSession(catalog, draft) {
  const formation = catalog.formations.get(draft.formationId);
  if (!formation) {
    return {
      ok: false,
      errors: [{ code: "unknown_formation", message: `未知的协作拓扑: ${draft.formationId}` }],
      warnings: [],
      slots: [],
      formation: null,
      topic: draft.topic,
    };
  }

  const errors = [];
  const warnings = [];

  const rawPrefix = String(draft.topic?.task_prefix || "").trim() || "TOPIC";
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(rawPrefix)) {
    errors.push({
      code: "invalid_task_prefix",
      message: "任务前缀仅允许使用英文、数字、连字符 (-) 或下划线 (_)。",
    });
  }
  const title = String(draft.topic?.title || "").trim();
  if (!title) {
    errors.push({
      code: "missing_title",
      message: "请填写本场协作的议题标题（title）。",
    });
  }
  const effectiveTitle = title || "未命名协作议题";
  const effectiveGoal = String(draft.topic?.goal || "").trim() || effectiveTitle;

  const topic = {
    id: draft.topic?.id || "custom-topic",
    task_prefix: rawPrefix,
    title: effectiveTitle,
    goal: effectiveGoal,
    background: String(draft.topic?.background || "").trim(),
    deliverable: String(draft.topic?.deliverable || "").trim(),
    context_refs: parseListInput(draft.topic?.context_refs),
    frozen_paths: parseListInput(draft.topic?.frozen_paths),
    modules: parseListInput(draft.topic?.modules),
  };

  const genericRuntime = catalog.runtimes.get("generic-acp") || {
    id: "generic-acp",
    name: "通用 ACP / MCP 智能体",
    concord_kind: "generic-acp",
    join_mode: "wake_opt_in",
    pass_kind_in_start_work: false,
    requires_explicit_agent_id: false,
  };

  // Match concord-mcp ordering: builtin formation.slots order first, then sorted extra dynamic slots
  const builtinKeys = Object.keys(formation.slots).filter(
    (k) => draft.slotsByKey[k]?.enabled,
  );
  const extraKeys = draft.slotOrder
    .filter((k) => !formation.slots[k] && draft.slotsByKey[k]?.enabled)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const orderedActiveKeys = [...builtinKeys, ...extraKeys];

  const usedAliases = new Map();
  const resolvedDrafts = [];

  for (const slotKey of orderedActiveKeys) {
    const slotCfg = draft.slotsByKey[slotKey];
    const role = catalog.roles.get(slotCfg.role) || catalog.rolesList[0];
    if (!role) continue;

    const alias = String(slotCfg.alias || "").trim() || role.defaultAlias || slotKey;
    if (!String(slotCfg.alias || "").trim()) {
      errors.push({
        code: "empty_alias",
        slot: slotKey,
        message: `工位 ${slotKey} 的中文职责别名不能为空。`,
      });
    }
    if (usedAliases.has(alias)) {
      const prev = usedAliases.get(alias);
      errors.push({
        code: "duplicate_alias",
        slot: slotKey,
        message: `职责别名「${alias}」在工位 ${prev} 与 ${slotKey} 之间重复；Concord 在线别名必须唯一。`,
      });
    } else {
      usedAliases.set(alias, slotKey);
    }

    const runtime = catalog.runtimes.get(slotCfg.acp) || genericRuntime;
    const rawFiles = parseListInput(slotCfg.expected_files);
    const expectedFiles = role.accessMode === "read_only" ? [] : rawFiles;
    const referenceFiles = role.accessMode === "read_only" ? rawFiles : [];

    if (role.accessMode === "read_only" && rawFiles.length > 0) {
      warnings.push(
        `工位 ${slotKey}（${alias}）绑定了只读角色「${role.name}」，所填 ${rawFiles.length} 个路径已自动转为只读参考上下文（expected_files 保持 []，避免虚假重叠告警）。`,
      );
    }

    const suffix = slotKey.replace(/[^A-Za-z0-9]+/gu, "-").toUpperCase();
    const customTaskId = String(slotCfg.task_id || "").trim();
    const taskId = customTaskId || `${rawPrefix}-${suffix}`;
    const slotModules = parseListInput(slotCfg.modules);
    const mergedModules = [...new Set([...topic.modules, ...slotModules])];

    resolvedDrafts.push({
      slot: slotKey,
      role,
      alias,
      taskId,
      isCoordinator: Boolean(slotCfg.isCoordinator),
      runtime,
      expectedFiles,
      referenceFiles,
      modules: mergedModules,
      worktree: String(slotCfg.worktree || "").trim(),
      branch: String(slotCfg.branch || "").trim(),
      notes: String(slotCfg.notes || "").trim(),
    });
  }

  // Check concurrent write_scoped file overlaps
  const fileOwners = new Map();
  for (const item of resolvedDrafts) {
    for (const file of item.expectedFiles) {
      const norm = file.trim().replace(/\/+$/u, "");
      if (!norm) continue;
      const list = fileOwners.get(norm) || [];
      list.push(`${item.slot}(${item.alias})`);
      fileOwners.set(norm, list);
    }
  }
  for (const [path, owners] of fileOwners.entries()) {
    if (owners.length > 1) {
      const detail = `多个读写工位同时认领了重叠路径 "${path}"：${owners.join("、")}。`;
      if (draft.allowFileOverlap) {
        warnings.push(detail);
      } else {
        errors.push({
          code: "file_overlap",
          path,
          message: `${detail} 请拆分 expected_files 或勾选“允许同文件重叠”。`,
        });
      }
    }
  }

  const maxRounds = Math.max(1, Math.min(20, Number(draft.maxRounds) || formation.max_rounds || 2));

  const slots = resolvedDrafts.map((item) => ({
    slot: item.slot,
    roleId: item.role.id,
    roleName: item.role.name,
    alias: item.alias,
    taskId: item.taskId,
    accessMode: item.role.accessMode,
    isCoordinator: item.isCoordinator,
    acpId: item.runtime.id,
    acpName: item.runtime.name,
    concordKind: item.runtime.concord_kind,
    joinMode: item.runtime.join_mode,
    expectedFiles: item.expectedFiles,
    referenceFiles: item.referenceFiles,
    modules: item.modules,
    worktree: item.worktree || undefined,
    branch: item.branch || undefined,
    launchHint: item.runtime.launch_hint || undefined,
    prompt: renderSingleSlotPrompt(item, resolvedDrafts, formation, topic, maxRounds),
  }));

  return {
    ok: errors.length === 0,
    formationId: formation.id,
    formationName: formation.name,
    formation,
    maxRounds,
    finishOutcome: formation.finish_outcome,
    topic,
    errors,
    warnings,
    slots,
  };
}

function shellQuote(arg) {
  const s = String(arg ?? "");
  if (/^[A-Za-z0-9_./:=,@-]+$/u.test(s)) return s;
  return `'${s.replaceAll("'", "'\\''")}'`;
}

export function buildCliCommand(draft, composed) {
  const parts = [
    "concord compose render",
    `--formation ${shellQuote(draft.formationId)}`,
    `--task-prefix ${shellQuote(composed.topic.task_prefix)}`,
    `--topic-title ${shellQuote(composed.topic.title)}`,
    `--goal ${shellQuote(composed.topic.goal)}`,
    `--max-rounds ${composed.maxRounds}`,
  ];
  if (composed.topic.deliverable) {
    parts.push(`--deliverable ${shellQuote(composed.topic.deliverable)}`);
  }
  for (const ref of composed.topic.context_refs) {
    parts.push(`--context ${shellQuote(ref)}`);
  }
  for (const fp of composed.topic.frozen_paths) {
    parts.push(`--frozen ${shellQuote(fp)}`);
  }
  for (const slot of composed.slots) {
    parts.push(`--slot ${shellQuote(`${slot.slot}=${slot.roleId}:${slot.alias}`)}`);
    if (slot.acpId && slot.acpId !== "generic-acp") {
      parts.push(`--bind ${shellQuote(`${slot.slot}=${slot.acpId}`)}`);
    }
    if (slot.expectedFiles.length > 0) {
      parts.push(`--slot-files ${shellQuote(`${slot.slot}=${slot.expectedFiles.join(",")}`)}`);
    }
  }
  if (draft.allowFileOverlap) {
    parts.push("--allow-overlap");
  }
  return parts.join(" \\\n  ");
}

export function buildBatchMarkdown(composed) {
  const header = [
    `# Concord 多智能体协作编排：${composed.topic.title}`,
    "",
    `- **协作拓扑**：${composed.formationName} (\`${composed.formationId}\`)`,
    `- **最大轮次**：${composed.maxRounds} 轮 | **结项状态**：\`${composed.finishOutcome}\``,
    `- **工位总数**：${composed.slots.length} 个`,
    "",
  ];
  const sections = composed.slots.map((s, idx) =>
    [
      `## 工位 ${idx + 1}：${s.alias}（\`${s.slot}\` · 角色 \`${s.roleId}\` · ACP \`${s.acpId}\`）`,
      "",
      "```markdown",
      s.prompt,
      "```",
      "",
    ].join("\n"),
  );
  return [...header, ...sections].join("\n");
}

export function sanitizeShellSlug(raw, fallback = "session") {
  const cleaned = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 48);
  return cleaned.length > 0 ? cleaned : fallback;
}

function strictSingleQuote(value) {
  return `'${String(value ?? "").replaceAll("'", `'"'"'`)}'`;
}

function uniqueHeredocDelimiter(slotSlug, content) {
  const base = `__CONCORD_PROMPT_${slotSlug.toUpperCase().replace(/[^A-Z0-9_]/gu, "_")}__`;
  let delimiter = base;
  let counter = 1;
  while (content.includes(delimiter)) {
    delimiter = `${base}_${counter}`;
    counter += 1;
  }
  return delimiter;
}

function uniqueRunnerDelimiter(content) {
  const base = "__CONCORD_RUN__";
  let delimiter = base;
  let counter = 1;
  while (content.includes(delimiter)) {
    delimiter = `${base}_${counter}`;
    counter += 1;
  }
  return delimiter;
}

/** Collapse line breaks so a title/name can never escape a `#` comment line. */
function singleLine(value) {
  return String(value ?? "").replace(/[\r\n]+/gu, " ");
}

export function buildSlotAcpCommand(acpId) {
  switch (acpId) {
    case "claude-code":
      return 'claude "$(cat "$PROMPT_FILE")"';
    case "codex":
      return 'codex "$(cat "$PROMPT_FILE")"';
    case "codebuddy":
      return 'codebuddy -p "$(cat "$PROMPT_FILE")"';
    case "qoder":
      return 'qodercli -p "$(cat "$PROMPT_FILE")"';
    case "deepseek":
      return 'dsh-assign -C "$WORKDIR" --mode queue "$(cat "$PROMPT_FILE")"';
    case "gemini":
      return 'gemini -i "$(cat "$PROMPT_FILE")"';
    case "opencode":
      return 'opencode --prompt "$(cat "$PROMPT_FILE")"';
    default:
      return (
        'printf "\\n[Concord] Slot %s (%s) ready.\\nPrompt file: %s\\nRun your ACP client with this prompt.\\n\\n" ' +
        '"$CONCORD_SLOT" "$CONCORD_ALIAS" "$PROMPT_FILE"; exec "${SHELL:-/bin/bash}"'
      );
  }
}

export function buildLaunchScript(composed, options = {}) {
  const channelId = sanitizeShellSlug(
    options.channelId || composed.topic.id || composed.topic.task_prefix,
    "general",
  );
  const defaultSession = `concord-${sanitizeShellSlug(composed.formationId, "team")}-${channelId}`;
  const sessionName = sanitizeShellSlug(options.sessionName || defaultSession, "concord-team");
  const layout = ["windows", "tiled", "main-vertical"].includes(options.layout)
    ? options.layout
    : "windows";
  const worktreesEnabled = options.worktrees !== false;
  const baseRef = options.baseRef || "HEAD";
  const promptsDir = `.concord/sessions/${sessionName}/prompts`;
  const worktreeRoot = `.concord/worktrees/${sessionName}`;

  const slots = composed.slots.map((item, idx) => {
    const safeSlot = sanitizeShellSlug(item.slot, `slot-${idx + 1}`);
    const num = String(idx + 1).padStart(2, "0");
    const promptFileName = `${num}-${safeSlot}.md`;
    const needsWorktree = worktreesEnabled && item.accessMode !== "read_only" && !item.isCoordinator;
    const branchName = needsWorktree
      ? item.branch || `concord/${sessionName}/${safeSlot}`
      : null;
    const workdirExpr = !needsWorktree
      ? '"$REPO_ROOT"'
      : item.worktree
        ? strictSingleQuote(item.worktree)
        : `"$REPO_ROOT/${worktreeRoot}/${safeSlot}"`;
    return {
      ...item,
      safeSlot,
      promptFileName,
      needsWorktree,
      branchName,
      workdirExpr,
      acpCommand: buildSlotAcpCommand(item.acpId),
    };
  });

  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    "# Concord One-Click Multi-Agent Launcher",
    `# Formation: ${singleLine(composed.formationName)} (${singleLine(composed.formationId)})`,
    `# Topic: ${singleLine(composed.topic.title)}`,
    `# Channel: ${channelId} | Session: ${sessionName} | Layout: ${layout}`,
    "",
    'command -v tmux >/dev/null 2>&1 || { echo "Error: tmux is required to launch the formation." >&2; exit 1; }',
    'REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"',
    `SESSION_NAME=${strictSingleQuote(sessionName)}`,
    `CHANNEL_ID=${strictSingleQuote(channelId)}`,
    `BASE_REF=${strictSingleQuote(baseRef)}`,
    `PROMPTS_DIR="$REPO_ROOT/${promptsDir}"`,
    'mkdir -p "$PROMPTS_DIR"',
    "",
    "# --- 1. Materialize per-slot prompts ---",
  ];

  for (const slot of slots) {
    const promptBody = slot.prompt || "";
    const delim = uniqueHeredocDelimiter(slot.safeSlot, promptBody);
    lines.push(`cat > "$PROMPTS_DIR/${slot.promptFileName}" <<'${delim}'`);
    lines.push(promptBody);
    lines.push(delim);
    lines.push("");
  }

  const worktreeSlots = slots.filter((s) => s.needsWorktree);
  if (worktreeSlots.length > 0) {
    lines.push("# --- 2. Prepare isolated git worktrees for writable slots ---");
    lines.push('command -v git >/dev/null 2>&1 || { echo "Error: git is required for worktree isolation." >&2; exit 1; }');
    lines.push(`mkdir -p "$REPO_ROOT/${worktreeRoot}"`);
    lines.push("ensure_worktree() {");
    lines.push('  local wt_path="$1"');
    lines.push('  local branch_name="$2"');
    lines.push('  if [ -d "$wt_path/.git" ] || [ -f "$wt_path/.git" ]; then');
    lines.push('    echo "[worktree] reusing $wt_path ($branch_name)"');
    lines.push("    return 0");
    lines.push("  fi");
    lines.push('  if git -C "$REPO_ROOT" show-ref --verify --quiet "refs/heads/$branch_name"; then');
    lines.push('    git -C "$REPO_ROOT" worktree add "$wt_path" "$branch_name"');
    lines.push("  else");
    lines.push('    git -C "$REPO_ROOT" worktree add -b "$branch_name" "$wt_path" "$BASE_REF"');
    lines.push("  fi");
    lines.push("}");
    lines.push("");
    for (const slot of worktreeSlots) {
      if (slot.branchName) {
        lines.push(`ensure_worktree ${slot.workdirExpr} ${strictSingleQuote(slot.branchName)}`);
      }
    }
    lines.push("");
  }

  lines.push("# --- 3. Launch tmux session with per-slot environment & ACP runtime ---");
  lines.push('if tmux has-session -t "$SESSION_NAME" 2>/dev/null; then');
  lines.push('  echo "[tmux] session $SESSION_NAME already exists; attaching..."');
  lines.push("else");

  for (const [idx, slot] of slots.entries()) {
    const runnerFileName = `run-${slot.promptFileName.replace(/\.md$/u, ".sh")}`;
    const runnerScriptPath = `"$PROMPTS_DIR/${runnerFileName}"`;
    const runnerBody = [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `export CONCORD_CHANNEL_ID=${strictSingleQuote(channelId)}`,
      `export CONCORD_SLOT=${strictSingleQuote(slot.slot)}`,
      `export CONCORD_ALIAS=${strictSingleQuote(slot.alias)}`,
      `export CONCORD_TASK_ID=${strictSingleQuote(slot.taskId)}`,
      `WORKDIR=${slot.workdirExpr}`,
      `PROMPT_FILE="$PROMPTS_DIR/${slot.promptFileName}"`,
      'cd "$WORKDIR"',
      slot.acpCommand,
    ].join("\n");
    const runDelim = uniqueRunnerDelimiter(runnerBody);
    lines.push(`  cat > ${runnerScriptPath} <<'${runDelim}'`);
    lines.push(runnerBody);
    lines.push(runDelim);
    lines.push(`  chmod +x ${runnerScriptPath}`);
    const paneCmd = `"REPO_ROOT=$(printf '%q' "$REPO_ROOT") PROMPTS_DIR=$(printf '%q' "$PROMPTS_DIR") bash $(printf '%q' "$PROMPTS_DIR/${runnerFileName}")"`;
    if (idx === 0) {
      lines.push(
        `  tmux new-session -d -s "$SESSION_NAME" -n ${strictSingleQuote(slot.safeSlot)} -c ${slot.workdirExpr} ${paneCmd}`,
      );
    } else if (layout === "windows") {
      lines.push(
        `  tmux new-window -t "$SESSION_NAME" -n ${strictSingleQuote(slot.safeSlot)} -c ${slot.workdirExpr} ${paneCmd}`,
      );
    } else {
      lines.push(
        `  tmux split-window -t "$SESSION_NAME:0" -c ${slot.workdirExpr} ${paneCmd}`,
      );
      lines.push(`  tmux select-layout -t "$SESSION_NAME:0" ${strictSingleQuote(layout)}`);
    }
  }

  lines.push('  tmux set-option -t "$SESSION_NAME" remain-on-exit on >/dev/null 2>&1 || true');
  lines.push("fi");
  lines.push("");
  lines.push('if [ -n "${TMUX:-}" ]; then');
  lines.push('  exec tmux switch-client -t "$SESSION_NAME"');
  lines.push("else");
  lines.push('  exec tmux attach-session -t "$SESSION_NAME"');
  lines.push("fi");
  lines.push("");

  return lines.join("\n");
}
