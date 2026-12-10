// Interactive Multi-Agent Template Composer UI (custom Popover dropdowns, dynamic worker scaling,
// live prompt preview, and HTTP-safe one-click clipboard copy).

import { state, readText, writeText } from "./state.js";
import { esc } from "./utils.js";
import {
  FEATURED_TEMPLATES,
  normalizeCatalog,
  formationCategory,
  createDraftFromPreset,
  canRemoveSlot,
  addDynamicWorkerSlot,
  removeOrDisableSlot,
  compileComposerSession,
  buildCliCommand,
  buildBatchMarkdown,
  buildLaunchScript,
  sanitizeShellSlug,
  parseListInput,
} from "./template-engine.js";

const STORAGE_KEY_DRAFT = "concord.composerDraft.v1";

const LOBE_ICON_SLUGS = {
  codex: "codex",
  codebuddy: "codebuddy",
  qoder: "qoder",
  deepseek: "deepseek",
  antigravity: "antigravity",
};

const RUNTIME_MONOGRAMS = {
  "generic-acp": "ACP",
  "claude-code": "CC",
  gemini: "GM",
  cursor: "CU",
  opencode: "OC",
};

const CHEVRON_DOWN_SVG =
  '<svg class="c-pop-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor"' +
  ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

const COPY_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6"' +
  ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"></rect>' +
  '<path d="M10.5 5.5V3.6A1.6 1.6 0 0 0 8.9 2H3.6A1.6 1.6 0 0 0 2 3.6v5.3a1.6 1.6 0 0 0 1.6 1.6h1.9"></path></svg>';

const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"' +
  ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.5 11.7 12.8 4.8"/></svg>';

const PLUS_SVG =
  '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8"' +
  ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>';

let catalog = null;
let draft = null;
let lastComposed = null;
let catalogLoading = false;
let catalogError = "";
let activePopover = null; // { triggerEl, menuEl, close }
let toastTimer = null;

function runtimeBadgeHtml(acpId, sizeClass = "") {
  const slug = LOBE_ICON_SLUGS[acpId];
  if (slug) {
    return (
      `<span class="c-rt-icon is-brand ${sizeClass}">` +
      `<img src="/icons/lobe/${slug}-color.svg?v=4" alt="" aria-hidden="true" draggable="false" />` +
      "</span>"
    );
  }
  const mono = RUNTIME_MONOGRAMS[acpId] || String(acpId || "ACP").slice(0, 3).toUpperCase();
  return `<span class="c-rt-icon is-mono ${sizeClass}">${esc(mono)}</span>`;
}

function countOnlineAgentsByKind() {
  const counts = new Map();
  for (const agent of state.data?.agents || []) {
    if (!(agent.reachable || agent.liveness === "live")) continue;
    const id = String(agent.agent_id || "");
    const idx = id.indexOf(":");
    const prefix = idx > 0 ? id.slice(0, idx) : agent.kind || "";
    if (prefix) {
      counts.set(prefix, (counts.get(prefix) || 0) + 1);
    }
  }
  return counts;
}

/**
 * Copy text to clipboard across both HTTPS/localhost and plain HTTP IP deployments.
 */
export async function copyTextToClipboard(text) {
  const payload = String(text ?? "");
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(payload);
      return true;
    } catch (_) {
      // Fall through to execCommand fallback
    }
  }
  const ta = document.createElement("textarea");
  ta.value = payload;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  const prevFocus = document.activeElement;
  document.body.appendChild(ta);
  ta.focus({ preventScroll: true });
  ta.select();
  ta.setSelectionRange(0, payload.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (_) {
    ok = false;
  }
  document.body.removeChild(ta);
  if (prevFocus && typeof prevFocus.focus === "function") {
    try {
      prevFocus.focus({ preventScroll: true });
    } catch (_) {}
  }
  return ok;
}

function showCopyToast(message, isError = false) {
  let toast = document.getElementById("composer-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "composer-toast";
    toast.className = "composer-toast";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.toggle("is-error", isError);
  toast.classList.add("is-visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
  }, 2200);
}

function flashButtonCopied(btn, copiedLabel = "已复制") {
  if (!btn) return;
  if (!btn.dataset.origHtml) {
    btn.dataset.origHtml = btn.innerHTML;
  }
  btn.classList.add("is-copied");
  btn.innerHTML = `${CHECK_SVG}<span>${esc(copiedLabel)}</span>`;
  if (btn._copyTimer) clearTimeout(btn._copyTimer);
  btn._copyTimer = setTimeout(() => {
    btn.classList.remove("is-copied");
    if (btn.dataset.origHtml) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
  }, 1600);
}

export function closeActivePopover() {
  if (!activePopover) return;
  const { triggerEl, menuEl, cleanup } = activePopover;
  activePopover = null;
  if (triggerEl) triggerEl.setAttribute("aria-expanded", "false");
  if (cleanup) cleanup();
  if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
}

function openCustomPopover(triggerEl, { width = 340, searchable = false, searchPlaceholder = "搜索…", sections = [], selectedId = "", onSelect }) {
  if (activePopover && activePopover.triggerEl === triggerEl) {
    closeActivePopover();
    return;
  }
  closeActivePopover();

  triggerEl.setAttribute("aria-expanded", "true");
  const menuEl = document.createElement("div");
  menuEl.className = "c-popover-menu";
  menuEl.setAttribute("role", "listbox");
  menuEl.style.width = `${width}px`;

  const searchHtml = searchable
    ? `<div class="c-pop-search-wrap"><input type="search" class="c-pop-search" placeholder="${esc(searchPlaceholder)}" aria-label="${esc(searchPlaceholder)}"></div>`
    : "";

  menuEl.innerHTML = `${searchHtml}<div class="c-pop-list"></div>`;
  document.body.appendChild(menuEl);

  const listEl = menuEl.querySelector(".c-pop-list");
  const searchInput = menuEl.querySelector(".c-pop-search");

  function renderItems(query = "") {
    const q = query.trim().toLowerCase();
    const chunks = [];
    for (const sec of sections) {
      const filtered = (sec.items || []).filter((item) => {
        if (!q) return true;
        const hay = `${item.title || ""} ${item.id || ""} ${item.sub || ""} ${item.badge || ""}`.toLowerCase();
        return hay.includes(q);
      });
      if (filtered.length === 0) continue;
      if (sec.label) {
        chunks.push(`<div class="c-pop-group-label">${esc(sec.label)}</div>`);
      }
      for (const item of filtered) {
        const isSelected = item.id === selectedId;
        chunks.push(
          `<button type="button" class="c-pop-option${isSelected ? " is-selected" : ""}" role="option"` +
            ` aria-selected="${isSelected ? "true" : "false"}" data-opt-id="${esc(item.id)}">` +
            (item.leadingHtml ? `<span class="c-pop-leading">${item.leadingHtml}</span>` : "") +
            `<span class="c-pop-body">` +
            `<span class="c-pop-row1">` +
            `<span class="c-pop-title">${esc(item.title)}</span>` +
            (item.badge ? `<span class="c-pop-badge ${esc(item.badgeClass || "")}">${esc(item.badge)}</span>` : "") +
            `</span>` +
            (item.sub ? `<span class="c-pop-sub">${esc(item.sub)}</span>` : "") +
            `</span>` +
            (isSelected ? `<span class="c-pop-check">${CHECK_SVG}</span>` : "") +
            `</button>`,
        );
      }
    }
    listEl.innerHTML =
      chunks.length > 0
        ? chunks.join("")
        : '<div class="c-pop-empty">无匹配项</div>';
  }

  renderItems("");

  function positionMenu() {
    const rect = triggerEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const menuW = Math.min(width, vw - 24);
    menuEl.style.width = `${menuW}px`;
    const menuH = Math.min(menuEl.offsetHeight || 320, vh - 24);

    let left = rect.left;
    if (left + menuW > vw - 12) left = Math.max(12, vw - menuW - 12);

    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    let top = rect.bottom + 6;
    if (spaceBelow < Math.min(menuH, 240) && spaceAbove > spaceBelow) {
      top = Math.max(12, rect.top - menuH - 6);
    }
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  }

  positionMenu();

  listEl.addEventListener("click", (e) => {
    const opt = e.target.closest(".c-pop-option");
    if (!opt) return;
    const val = opt.getAttribute("data-opt-id");
    closeActivePopover();
    if (onSelect) onSelect(val);
  });

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      renderItems(searchInput.value);
      positionMenu();
    });
    requestAnimationFrame(() => searchInput.focus({ preventScroll: true }));
  }

  const onDocPointerDown = (e) => {
    if (menuEl.contains(e.target) || triggerEl.contains(e.target)) return;
    closeActivePopover();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeActivePopover();
      triggerEl.focus({ preventScroll: true });
    }
  };
  const onViewportChange = () => positionMenu();

  document.addEventListener("mousedown", onDocPointerDown, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);

  activePopover = {
    triggerEl,
    menuEl,
    cleanup: () => {
      document.removeEventListener("mousedown", onDocPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    },
  };
}

function saveDraftToStorage() {
  if (!draft) return;
  writeText(STORAGE_KEY_DRAFT, JSON.stringify(draft));
}

function restoreDraftFromStorage() {
  if (!catalog) return null;
  const raw = readText(STORAGE_KEY_DRAFT, "");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !catalog.formations.has(parsed.formationId)) {
      return null;
    }
    if (!Array.isArray(parsed.slotOrder) || !parsed.slotsByKey) {
      return null;
    }
    return parsed;
  } catch (_) {
    return null;
  }
}

function ensureSelectedPreviewSlot(composed) {
  if (!composed || composed.slots.length === 0) {
    draft.selectedPreviewSlot = "";
    return null;
  }
  const found = composed.slots.find((s) => s.slot === draft.selectedPreviewSlot);
  if (found) return found;
  draft.selectedPreviewSlot = composed.slots[0].slot;
  return composed.slots[0];
}

function renderDiagnosticsHtml(composed) {
  const blocks = [];
  for (const err of composed.errors) {
    blocks.push(
      `<div class="c-banner is-error" role="alert">` +
        `<span class="c-banner-tag">校验阻断</span>` +
        `<span>${esc(err.message)}</span>` +
        `</div>`,
    );
  }
  for (const warn of composed.warnings) {
    blocks.push(
      `<div class="c-banner is-warn">` +
        `<span class="c-banner-tag">范围提示</span>` +
        `<span>${esc(warn)}</span>` +
        `</div>`,
    );
  }
  return blocks.join("");
}

function renderRightPreviewHtml(composed) {
  const activeSlot = ensureSelectedPreviewSlot(composed);
  if (!activeSlot) {
    return `<div class="composer-empty">当前没有已启用的工位，请在左侧添加或启用至少一个工位。</div>`;
  }

  const slotTabsHtml = composed.slots
    .map((s) => {
      const isActive = s.slot === activeSlot.slot;
      return (
        `<button type="button" class="c-slot-pill${isActive ? " is-active" : ""}" data-preview-slot="${esc(s.slot)}">` +
        runtimeBadgeHtml(s.acpId, "is-xs") +
        `<span class="c-slot-pill-alias">${esc(s.alias)}</span>` +
        `<span class="c-slot-pill-key mono">${esc(s.slot)}</span>` +
        `</button>`
      );
    })
    .join("");

  const joinModeLabel =
    activeSlot.joinMode === "wake_opt_in"
      ? "自动唤醒 Opt-in"
      : activeSlot.joinMode === "native_hook"
        ? "原生 Hook"
        : "MCP / CLI 兼容";

  const filesSummary =
    activeSlot.accessMode === "read_only"
      ? "expected_files: []（只读免冲突）"
      : activeSlot.expectedFiles.length > 0
        ? `expected_files: ${activeSlot.expectedFiles.join(", ")}`
        : "expected_files: []（未限定具体路径）";

  return `
    <div class="c-preview-tabs" role="tablist" aria-label="工位提示词切换">
      ${slotTabsHtml}
    </div>

    <div class="c-preview-toolbar">
      <div class="c-preview-meta">
        ${runtimeBadgeHtml(activeSlot.acpId, "is-sm")}
        <div class="c-preview-meta-text">
          <div class="c-preview-title-row">
            <strong>${esc(activeSlot.alias)}</strong>
            <span class="c-tag mono">${esc(activeSlot.taskId)}</span>
            <span class="c-tag ${activeSlot.accessMode === "read_only" ? "is-ro" : "is-rw"}">
              ${activeSlot.accessMode === "read_only" ? "只读角色" : "读写角色"}
            </span>
            <span class="c-tag">${esc(joinModeLabel)}</span>
          </div>
          <div class="c-preview-sub">
            角色：${esc(activeSlot.roleName)} · ACP：${esc(activeSlot.acpName)} · <span class="mono">${esc(filesSummary)}</span>
          </div>
        </div>
      </div>

      <div class="c-preview-actions">
        <button type="button" class="btn btn-primary c-copy-current-btn" data-copy-slot="${esc(activeSlot.slot)}">
          ${COPY_SVG}
          <span>复制「${esc(activeSlot.alias)}」提示词</span>
        </button>
        <button type="button" class="btn btn-sm" id="c-copy-all-btn" title="复制所有工位提示词 Markdown 合集">
          ${COPY_SVG}
          <span>复制全部 (${composed.slots.length})</span>
        </button>
        <button type="button" class="btn btn-sm" id="c-copy-launch-btn" title="复制一键 tmux + git worktree 启动脚本（launch.sh）">
          ${COPY_SVG}
          <span>tmux 脚本</span>
        </button>
        <button type="button" class="btn btn-sm" id="c-download-launch-btn" title="下载可执行的一键 tmux + git worktree 启动脚本（launch.sh）">
          <span class="mono">launch.sh</span>
        </button>
        <button type="button" class="btn btn-sm" id="c-copy-cli-btn" title="复制等价的 concord compose render CLI 命令">
          <span class="mono">CLI</span>
        </button>
        <button type="button" class="btn btn-sm" id="c-download-json-btn" title="导出编排 manifest.json">
          <span>导出 JSON</span>
        </button>
      </div>
    </div>

    ${
      activeSlot.launchHint
        ? `<div class="c-launch-bar">
             <span class="c-launch-label">启动参考</span>
             <code class="mono">${esc(activeSlot.launchHint)}</code>
           </div>`
        : ""
    }

    <pre class="composer-prompt-pre" id="composer-prompt-pre">${esc(activeSlot.prompt)}</pre>
  `;
}

/**
 * Lightweight reactive update when typing inside text inputs so focus & IME composition stay untouched.
 */
function syncPreviewAndDiagnosticsOnly() {
  if (!catalog || !draft) return;
  saveDraftToStorage();
  lastComposed = compileComposerSession(catalog, draft);

  const diagEl = document.getElementById("composer-diagnostics");
  if (diagEl) {
    diagEl.innerHTML = renderDiagnosticsHtml(lastComposed);
  }

  // Update each slot card's computed task_id badge without touching input elements
  const bySlot = new Map(lastComposed.slots.map((s) => [s.slot, s]));
  document.querySelectorAll("#view-composer [data-slot-task-badge]").forEach((el) => {
    const key = el.getAttribute("data-slot-task-badge");
    const s = bySlot.get(key);
    if (s) el.textContent = s.taskId;
  });

  const rightBody = document.getElementById("composer-preview-body");
  if (rightBody) {
    rightBody.innerHTML = renderRightPreviewHtml(lastComposed);
  }
}

/**
 * Full structural render of the Template Composer view.
 */
export function renderComposer() {
  const root = document.getElementById("composer-root");
  if (!root) return;

  if (catalogLoading && !catalog) {
    root.innerHTML = `<div class="panel composer-loading">正在加载多智能体编排模板目录…</div>`;
    return;
  }

  if (catalogError && !catalog) {
    root.innerHTML = `
      <div class="panel composer-loading">
        <div class="c-banner is-error"><span>模板目录加载失败：${esc(catalogError)}</span></div>
        <button type="button" class="btn btn-sm" id="composer-retry-btn">重试加载</button>
      </div>`;
    root.querySelector("#composer-retry-btn")?.addEventListener("click", () => {
      loadComposerCatalog({ force: true });
    });
    return;
  }

  if (!catalog || !draft) return;

  const tabBadge = document.getElementById("tab-composer-count");
  if (tabBadge) tabBadge.textContent = String(catalog.formationsList.length);

  lastComposed = compileComposerSession(catalog, draft);
  const formation = catalog.formations.get(draft.formationId);
  const dyn = formation?.dynamic_slots || null;
  const activeRecipe = draft.recipeId ? catalog.recipes.get(draft.recipeId) : null;
  const onlineByKind = countOnlineAgentsByKind();

  const presetPillsHtml = FEATURED_TEMPLATES.filter((ft) =>
    catalog.formations.has(ft.formationId),
  )
    .map((ft) => {
      const isCurrent = draft.formationId === ft.formationId;
      return (
        `<button type="button" class="c-preset-pill${isCurrent ? " is-active" : ""}"` +
        ` data-preset-formation="${esc(ft.formationId)}"` +
        ` data-preset-recipe="${esc(ft.recipeId || "")}">` +
        `<span class="c-preset-title">${esc(ft.shortLabel)}</span>` +
        `<span class="c-preset-badge">${esc(ft.badge)}</span>` +
        `</button>`
      );
    })
    .join("");

  const activeSlotKeys = draft.slotOrder.filter((k) => draft.slotsByKey[k]?.enabled);
  const inactiveSlotKeys = draft.slotOrder.filter((k) => !draft.slotsByKey[k]?.enabled);

  const slotCardsHtml = activeSlotKeys
    .map((slotKey) => {
      const slotCfg = draft.slotsByKey[slotKey];
      const role = catalog.roles.get(slotCfg.role) || catalog.rolesList[0];
      const runtime = catalog.runtimes.get(slotCfg.acp) || catalog.runtimes.get("generic-acp");
      const compiledSlot = lastComposed.slots.find((s) => s.slot === slotKey);
      const isSelected = draft.selectedPreviewSlot === slotKey;
      const isReadOnly = role?.accessMode === "read_only";
      const removable = canRemoveSlot(draft, formation, slotKey);
      const onlineCount = onlineByKind.get(runtime?.concord_kind) || 0;
      const filesText = Array.isArray(slotCfg.expected_files)
        ? slotCfg.expected_files.join(", ")
        : String(slotCfg.expected_files || "");

      return `
        <div class="c-slot-card${isSelected ? " is-selected" : ""}" data-slot-card="${esc(slotKey)}">
          <div class="c-slot-head">
            <div class="c-slot-head-left">
              <span class="c-slot-key mono">${esc(slotKey)}</span>
              ${slotCfg.isCoordinator ? '<span class="c-tag is-coord">协调总控</span>' : ""}
              <span class="c-tag ${isReadOnly ? "is-ro" : "is-rw"}">${isReadOnly ? "只读" : "读写"}</span>
              <span class="c-slot-task mono" data-slot-task-badge="${esc(slotKey)}">${esc(compiledSlot?.taskId || "")}</span>
            </div>
            <div class="c-slot-head-right">
              <button type="button" class="btn btn-sm c-slot-preview-btn${isSelected ? " is-active" : ""}" data-select-preview="${esc(slotKey)}">
                预览
              </button>
              <button type="button" class="btn btn-sm btn-ghost c-slot-copy-btn" data-copy-slot="${esc(slotKey)}" title="一键复制该工位的 ACP 提示词">
                ${COPY_SVG}
                <span>复制提示词</span>
              </button>
              ${
                removable
                  ? `<button type="button" class="c-slot-remove-btn" data-remove-slot="${esc(slotKey)}" title="移除该工位" aria-label="移除工位 ${esc(slotKey)}">×</button>`
                  : ""
              }
            </div>
          </div>

          <div class="c-slot-grid">
            <div class="c-field">
              <label class="c-label">角色提示词（与 ACP 解耦）</label>
              <button type="button" class="c-popover-trigger" data-pop="role" data-slot="${esc(slotKey)}" aria-haspopup="listbox" aria-expanded="false">
                <span class="c-pop-trig-main">
                  <span class="c-pop-trig-title">${esc(role?.name || slotCfg.role)}</span>
                </span>
                ${CHEVRON_DOWN_SVG}
              </button>
            </div>

            <div class="c-field">
              <label class="c-label" for="c-alias-${esc(slotKey)}">Concord 职责别名（唯一中文端口）</label>
              <input
                id="c-alias-${esc(slotKey)}"
                class="c-input"
                type="text"
                value="${esc(slotCfg.alias)}"
                placeholder="例如：契约与逻辑一审 / 执行工位1"
                data-slot-input="alias"
                data-slot="${esc(slotKey)}"
              >
            </div>

            <div class="c-field">
              <label class="c-label">绑定 ACP 执行端</label>
              <button type="button" class="c-popover-trigger" data-pop="acp" data-slot="${esc(slotKey)}" aria-haspopup="listbox" aria-expanded="false">
                <span class="c-pop-trig-main">
                  ${runtimeBadgeHtml(runtime?.id || "generic-acp", "is-xs")}
                  <span class="c-pop-trig-title">${esc(runtime?.name || slotCfg.acp)}</span>
                  ${onlineCount > 0 ? `<span class="c-online-pill">${onlineCount} 在线</span>` : ""}
                </span>
                ${CHEVRON_DOWN_SVG}
              </button>
            </div>

            <div class="c-field">
              <label class="c-label" for="c-files-${esc(slotKey)}">
                ${isReadOnly ? "只读参考文件（expected_files 自动置 []）" : "预期修改范围 expected_files（逗号分隔）"}
              </label>
              <input
                id="c-files-${esc(slotKey)}"
                class="c-input mono"
                type="text"
                value="${esc(filesText)}"
                placeholder="${isReadOnly ? "可选参考文件，不计入写锁冲突" : "src/module_a.ts, test/module_a.test.ts"}"
                data-slot-input="expected_files"
                data-slot="${esc(slotKey)}"
              >
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  const inactiveTrayHtml =
    inactiveSlotKeys.length > 0
      ? `<div class="c-inactive-tray">
           <span class="c-inactive-label">可选 / 已停用工位：</span>
           ${inactiveSlotKeys
             .map((k) => {
               const s = draft.slotsByKey[k];
               return (
                 `<button type="button" class="c-restore-chip" data-enable-slot="${esc(k)}">` +
                 `${PLUS_SVG}<span>启用 ${esc(s.alias)}</span><span class="mono">(${esc(k)})</span>` +
                 `</button>`
               );
             })
             .join("")}
         </div>`
      : "";

  const addDynBtnHtml = dyn
    ? `<button type="button" class="btn btn-sm btn-ghost" id="c-add-worker-btn">
         ${PLUS_SVG}
         <span>新增${esc(dyn.alias_prefix || "并行工位")}</span>
       </button>`
    : "";

  root.innerHTML = `
    <div class="panel composer-header-panel">
      <div class="panel-head composer-top-bar">
        <div class="composer-top-left">
          <h2>多智能体解耦模板编排</h2>
          <span class="hint">Role 提示词 × Formation 协作拓扑 × Topic 议题边界 × ACP 执行端自由搭配</span>
        </div>
        <div class="composer-preset-strip" role="group" aria-label="核心科研与工程模板快捷切换">
          ${presetPillsHtml}
        </div>
      </div>

      <div id="composer-diagnostics" class="composer-diagnostics">${renderDiagnosticsHtml(lastComposed)}</div>
    </div>

    <div class="composer-workbench">
      <div class="composer-left-col">
        <div class="panel composer-config-panel">
          <div class="panel-head">
            <h2>1. 协作组织模板与话题边界</h2>
            <div class="head-actions">
              <button type="button" class="c-popover-trigger is-compact" data-pop="recipe" aria-haspopup="listbox" aria-expanded="false">
                <span class="c-pop-trig-main">
                  <span class="c-pop-trig-title">${esc(activeRecipe ? `配方：${activeRecipe.name || activeRecipe.id}` : "载入预设配方…")}</span>
                </span>
                ${CHEVRON_DOWN_SVG}
              </button>
              <button type="button" class="c-popover-trigger is-compact" data-pop="topic" aria-haspopup="listbox" aria-expanded="false">
                <span class="c-pop-trig-main">
                  <span class="c-pop-trig-title">套用话题模板…</span>
                </span>
                ${CHEVRON_DOWN_SVG}
              </button>
            </div>
          </div>

          <div class="composer-form-body">
            <div class="c-form-row is-2col">
              <div class="c-field">
                <label class="c-label">协作拓扑 / 研究组织（Formation）</label>
                <button type="button" class="c-popover-trigger" data-pop="formation" aria-haspopup="listbox" aria-expanded="false">
                  <span class="c-pop-trig-main">
                    <span class="c-pop-trig-title">${esc(formation?.name || draft.formationId)}</span>
                    <span class="c-tag mono">${esc(draft.formationId)}</span>
                  </span>
                  ${CHEVRON_DOWN_SVG}
                </button>
              </div>

              <div class="c-form-subgrid">
                <div class="c-field">
                  <label class="c-label" for="c-task-prefix">任务前缀</label>
                  <input id="c-task-prefix" class="c-input mono" type="text" value="${esc(draft.topic.task_prefix)}" data-topic-input="task_prefix">
                </div>
                <div class="c-field">
                  <label class="c-label" for="c-max-rounds">交锋轮次上限</label>
                  <input id="c-max-rounds" class="c-input mono" type="number" min="1" max="20" value="${esc(draft.maxRounds)}" data-draft-input="maxRounds">
                </div>
              </div>
            </div>

            ${
              formation?.summary
                ? `<div class="c-formation-note">
                     <span>${esc(formation.summary)}</span>
                     ${formation.reference ? `<span class="c-formation-ref mono">文献基准：${esc(formation.reference)}</span>` : ""}
                   </div>`
                : ""
            }

            <div class="c-field">
              <label class="c-label" for="c-topic-title">议题标题（所有工位共享任务主题）</label>
              <input id="c-topic-title" class="c-input" type="text" value="${esc(draft.topic.title)}" placeholder="输入本次科研探索或工程研发议题…" data-topic-input="title">
            </div>

            <div class="c-field">
              <label class="c-label" for="c-topic-goal">核心目标与验收口径</label>
              <textarea id="c-topic-goal" class="c-textarea" rows="2" placeholder="明确本场多智能体协作需要收敛出的结论、代码或实验证据…" data-topic-input="goal">${esc(draft.topic.goal)}</textarea>
            </div>

            <div class="c-form-row is-2col">
              <div class="c-field">
                <label class="c-label" for="c-topic-refs">必读上下文路径 / URI（逗号分隔）</label>
                <input id="c-topic-refs" class="c-input mono" type="text" value="${esc((draft.topic.context_refs || []).join(", "))}" placeholder="README.md, docs/spec.md" data-topic-list="context_refs">
              </div>
              <div class="c-field">
                <label class="c-label" for="c-topic-frozen">冻结禁区 frozen_paths（严禁修改）</label>
                <input id="c-topic-frozen" class="c-input mono" type="text" value="${esc((draft.topic.frozen_paths || []).join(", "))}" placeholder="configs/frozen/, src/core/" data-topic-list="frozen_paths">
              </div>
            </div>
          </div>
        </div>

        <div class="panel composer-slots-panel">
          <div class="panel-head">
            <div class="c-slots-head-left">
              <h2>2. 工位编排与 ACP 解耦绑定</h2>
              <span class="count mono">${activeSlotKeys.length} 工位</span>
            </div>
            <div class="head-actions">
              <label class="c-check-inline" title="允许多个读写工位声明相同文件（仅输出警告而不阻断）">
                <input type="checkbox" id="c-allow-overlap" ${draft.allowFileOverlap ? "checked" : ""}>
                <span>允许文件重叠</span>
              </label>
              ${addDynBtnHtml}
            </div>
          </div>

          <div class="c-slots-list">
            ${slotCardsHtml}
          </div>
          ${inactiveTrayHtml}
        </div>
      </div>

      <div class="composer-right-col">
        <div class="panel composer-preview-panel">
          <div class="panel-head">
            <h2>3. 各工位 ACP 引导提示词（一键复制）</h2>
            <span class="hint">自动适配 wake_opt_in 唤醒前缀与 expects_reply=false 停机护栏</span>
          </div>
          <div id="composer-preview-body" class="composer-preview-body">
            ${renderRightPreviewHtml(lastComposed)}
          </div>
        </div>
      </div>
    </div>
  `;
}

function openFormationPopover(triggerEl) {
  const researchItems = [];
  const engItems = [];
  for (const f of catalog.formationsList) {
    const slotCount = Object.keys(f.slots || {}).length;
    const dynBadge = f.dynamic_slots ? `动态 ${f.dynamic_slots.prefix}*` : `${slotCount} 槽位`;
    const item = {
      id: f.id,
      title: f.name,
      badge: dynBadge,
      badgeClass: f.dynamic_slots ? "is-accent" : "",
      sub: f.summary,
    };
    if (formationCategory(f.id) === "research") {
      researchItems.push(item);
    } else {
      engItems.push(item);
    }
  }

  openCustomPopover(triggerEl, {
    width: 420,
    searchable: false,
    selectedId: draft.formationId,
    sections: [
      { label: "权威科研组织模板（Co-Scientist / Scientist-v2 / Virtual Lab）", items: researchItems },
      { label: "工程与实验并行研发模板（双审多 Worker / 攻防 / 拆解 / 盲评）", items: engItems },
    ],
    onSelect: (formationId) => {
      if (formationId === draft.formationId) return;
      const prevTopic = { ...draft.topic };
      draft = createDraftFromPreset(catalog, { formationId });
      // Preserve user's custom topic if they edited one, unless switching to a featured preset pill
      if (prevTopic.title) {
        draft.topic = {
          ...draft.topic,
          task_prefix: prevTopic.task_prefix,
          title: prevTopic.title,
          goal: prevTopic.goal,
          context_refs: prevTopic.context_refs,
          frozen_paths: prevTopic.frozen_paths,
        };
      }
      saveDraftToStorage();
      renderComposer();
    },
  });
}

function openRecipePopover(triggerEl) {
  const items = catalog.recipesList.map((r) => {
    const f = catalog.formations.get(r.formation);
    const slotCount = Object.keys(r.bindings || {}).length || Object.keys(f?.slots || {}).length;
    return {
      id: r.id,
      title: r.name || r.id,
      badge: `${slotCount} 工位`,
      sub: `拓扑：${f?.name || r.formation}`,
    };
  });

  openCustomPopover(triggerEl, {
    width: 380,
    selectedId: draft.recipeId || "",
    sections: [{ label: "开箱即用预设配方（含话题与多 ACP 示范绑定）", items }],
    onSelect: (recipeId) => {
      draft = createDraftFromPreset(catalog, { recipeId });
      saveDraftToStorage();
      renderComposer();
    },
  });
}

function openTopicPopover(triggerEl) {
  const items = catalog.topicsList.map((t) => ({
    id: t.id,
    title: t.title,
    badge: t.task_prefix,
    sub: t.goal,
  }));

  openCustomPopover(triggerEl, {
    width: 390,
    selectedId: draft.topicTemplateId || "",
    sections: [{ label: "内置与工作区话题模板", items }],
    onSelect: (topicId) => {
      const t = catalog.topics.get(topicId);
      if (!t) return;
      draft.topicTemplateId = t.id;
      draft.topic = {
        id: t.id,
        task_prefix: t.task_prefix,
        title: t.title,
        goal: t.goal,
        background: t.background || "",
        deliverable: t.deliverable || "",
        context_refs: [...(t.context_refs || [])],
        frozen_paths: [...(t.frozen_paths || [])],
        modules: [...(t.modules || [])],
        slot_scopes: { ...(t.slot_scopes || {}) },
      };
      // Apply slot_scopes expected_files hints where matching slots exist and are empty
      for (const [slotKey, scope] of Object.entries(t.slot_scopes || {})) {
        if (draft.slotsByKey[slotKey] && scope?.expected_files?.length) {
          draft.slotsByKey[slotKey].expected_files = [...scope.expected_files];
        }
      }
      saveDraftToStorage();
      renderComposer();
    },
  });
}

function openRolePopover(triggerEl, slotKey) {
  const slotCfg = draft.slotsByKey[slotKey];
  if (!slotCfg) return;
  const roItems = [];
  const rwItems = [];

  for (const r of catalog.rolesList) {
    const item = {
      id: r.id,
      title: r.name,
      badge: r.defaultAlias,
      badgeClass: r.accessMode === "read_only" ? "is-ro" : "is-rw",
      sub: r.summary || (r.capabilities || []).join(" · "),
    };
    if (r.accessMode === "read_only") {
      roItems.push(item);
    } else {
      rwItems.push(item);
    }
  }

  openCustomPopover(triggerEl, {
    width: 400,
    searchable: true,
    searchPlaceholder: "搜索角色（如：逻辑一审、假设生成、实验树、实现…）",
    selectedId: slotCfg.role,
    sections: [
      { label: "只读研讨 / 审查 / 协调角色（read_only · 免文件冲突）", items: roItems },
      { label: "读写实现 / 实验执行角色（write_scoped · 需隔离 expected_files）", items: rwItems },
    ],
    onSelect: (roleId) => {
      const prevRole = catalog.roles.get(slotCfg.role);
      const nextRole = catalog.roles.get(roleId);
      if (!nextRole) return;
      slotCfg.role = roleId;
      // Only auto-update alias if current alias matched previous role's defaultAlias and doesn't collide
      if (prevRole && slotCfg.alias === prevRole.defaultAlias) {
        const otherAliases = new Set(
          draft.slotOrder
            .filter((k) => k !== slotKey && draft.slotsByKey[k]?.enabled)
            .map((k) => draft.slotsByKey[k].alias),
        );
        if (!otherAliases.has(nextRole.defaultAlias)) {
          slotCfg.alias = nextRole.defaultAlias;
        }
      }
      saveDraftToStorage();
      renderComposer();
    },
  });
}

function openAcpPopover(triggerEl, slotKey) {
  const slotCfg = draft.slotsByKey[slotKey];
  if (!slotCfg) return;
  const onlineByKind = countOnlineAgentsByKind();

  const items = catalog.runtimesList.map((rt) => {
    const online = onlineByKind.get(rt.concord_kind) || 0;
    const modeText =
      rt.join_mode === "wake_opt_in"
        ? "wake 自动唤醒"
        : rt.join_mode === "native_hook"
          ? "原生 Hook"
          : "CLI / MCP";
    return {
      id: rt.id,
      title: rt.name,
      leadingHtml: runtimeBadgeHtml(rt.id, "is-sm"),
      badge: online > 0 ? `${online} 在线` : modeText,
      badgeClass: online > 0 ? "is-online" : "",
      sub: rt.notes || `concord_kind: ${rt.concord_kind}`,
    };
  });

  openCustomPopover(triggerEl, {
    width: 380,
    searchable: false,
    selectedId: slotCfg.acp,
    sections: [{ label: "选择具体 ACP 执行端（随时切换，不影响角色提示词）", items }],
    onSelect: (acpId) => {
      slotCfg.acp = acpId;
      saveDraftToStorage();
      renderComposer();
    },
  });
}

function downloadLaunchScript(composed) {
  const script = buildLaunchScript(composed);
  const blob = new Blob([script], { type: "text/x-shellscript;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const prefix = sanitizeShellSlug(composed.topic.task_prefix || composed.topic.id, "concord");
  const formation = sanitizeShellSlug(composed.formationId, "team");
  a.href = url;
  a.download = `${prefix}-${formation}-launch.sh`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadManifestJson(composed) {
  const payload = JSON.stringify(
    {
      formationId: composed.formationId,
      formationName: composed.formationName,
      maxRounds: composed.maxRounds,
      finishOutcome: composed.finishOutcome,
      topic: composed.topic,
      warnings: composed.warnings,
      slots: composed.slots,
    },
    null,
    2,
  );
  const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${composed.topic.task_prefix.toLowerCase()}-${composed.formationId}-manifest.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function loadComposerCatalog({ force = false } = {}) {
  if (catalogLoading || (catalog && !force)) return catalog;
  catalogLoading = true;
  catalogError = "";
  if (state.activeTab === "composer") renderComposer();

  try {
    let res = await fetch("/api/templates", { cache: "no-store" });
    if (!res.ok) {
      res = await fetch("/assets/templates-catalog.json", { cache: "no-store" });
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = await res.json();
    catalog = normalizeCatalog(raw);

    const restored = restoreDraftFromStorage();
    draft =
      restored ||
      createDraftFromPreset(catalog, {
        recipeId: catalog.recipes.has("dual-review-workers-demo")
          ? "dual-review-workers-demo"
          : catalog.recipesList[0]?.id || null,
      });

    const tabBadge = document.getElementById("tab-composer-count");
    if (tabBadge) tabBadge.textContent = String(catalog.formationsList.length);
  } catch (err) {
    catalogError = err instanceof Error ? err.message : String(err);
  } finally {
    catalogLoading = false;
    if (state.activeTab === "composer") {
      renderComposer();
    }
  }
  return catalog;
}

export function initComposer() {
  const root = document.getElementById("composer-root");
  if (!root) return;

  // Event delegation on #composer-root for clicks, custom Popovers, dynamic slots, and copy actions
  root.addEventListener("click", async (e) => {
    const popBtn = e.target.closest(".c-popover-trigger");
    if (popBtn) {
      const kind = popBtn.getAttribute("data-pop");
      const slotKey = popBtn.getAttribute("data-slot");
      if (kind === "formation") openFormationPopover(popBtn);
      else if (kind === "recipe") openRecipePopover(popBtn);
      else if (kind === "topic") openTopicPopover(popBtn);
      else if (kind === "role" && slotKey) openRolePopover(popBtn, slotKey);
      else if (kind === "acp" && slotKey) openAcpPopover(popBtn, slotKey);
      return;
    }

    const presetBtn = e.target.closest("[data-preset-formation]");
    if (presetBtn && catalog) {
      const formationId = presetBtn.getAttribute("data-preset-formation");
      const recipeId = presetBtn.getAttribute("data-preset-recipe") || null;
      draft = createDraftFromPreset(catalog, {
        recipeId: recipeId && catalog.recipes.has(recipeId) ? recipeId : null,
        formationId,
      });
      saveDraftToStorage();
      renderComposer();
      return;
    }

    if (e.target.closest("#c-add-worker-btn") && catalog && draft) {
      const formation = catalog.formations.get(draft.formationId);
      const preferredCycle = ["codex", "codebuddy", "qoder", "deepseek", "antigravity"];
      const activeCount = draft.slotOrder.filter((k) => draft.slotsByKey[k]?.enabled).length;
      const acp = preferredCycle[activeCount % preferredCycle.length] || "generic-acp";
      const added = addDynamicWorkerSlot(draft, formation, acp);
      if (added) {
        saveDraftToStorage();
        renderComposer();
        showCopyToast(`已新增工位 ${draft.slotsByKey[added].alias} (${added})`);
      }
      return;
    }

    const removeBtn = e.target.closest("[data-remove-slot]");
    if (removeBtn && catalog && draft) {
      const slotKey = removeBtn.getAttribute("data-remove-slot");
      const formation = catalog.formations.get(draft.formationId);
      if (removeOrDisableSlot(draft, formation, slotKey)) {
        saveDraftToStorage();
        renderComposer();
      }
      return;
    }

    const enableBtn = e.target.closest("[data-enable-slot]");
    if (enableBtn && draft) {
      const slotKey = enableBtn.getAttribute("data-enable-slot");
      if (draft.slotsByKey[slotKey]) {
        draft.slotsByKey[slotKey].enabled = true;
        draft.selectedPreviewSlot = slotKey;
        saveDraftToStorage();
        renderComposer();
      }
      return;
    }

    const copySlotBtn = e.target.closest("[data-copy-slot]");
    if (copySlotBtn && lastComposed) {
      const slotKey = copySlotBtn.getAttribute("data-copy-slot");
      const target = lastComposed.slots.find((s) => s.slot === slotKey);
      if (!target) return;
      const ok = await copyTextToClipboard(target.prompt);
      if (ok) {
        flashButtonCopied(copySlotBtn, "已复制");
        showCopyToast(`已复制「${target.alias}」(${target.acpId}) 的 ACP 引导提示词`);
      } else {
        showCopyToast("浏览器剪贴板受限，请手动选中右侧文本框复制", true);
      }
      return;
    }

    if (e.target.closest("#c-copy-all-btn") && lastComposed) {
      const btn = e.target.closest("#c-copy-all-btn");
      const md = buildBatchMarkdown(lastComposed);
      const ok = await copyTextToClipboard(md);
      if (ok) {
        flashButtonCopied(btn, "已复制全部");
        showCopyToast(`已复制全部 ${lastComposed.slots.length} 个工位的提示词 Markdown`);
      } else {
        showCopyToast("复制失败，请使用导出 JSON", true);
      }
      return;
    }

    if (e.target.closest("#c-copy-launch-btn") && lastComposed) {
      const btn = e.target.closest("#c-copy-launch-btn");
      const script = buildLaunchScript(lastComposed);
      const ok = await copyTextToClipboard(script);
      if (ok) {
        flashButtonCopied(btn, "已复制脚本");
        showCopyToast("已复制一键 tmux + git worktree 启动脚本，可在仓库根目录执行");
      } else {
        showCopyToast("复制失败，请点击 launch.sh 直接下载脚本", true);
      }
      return;
    }

    if (e.target.closest("#c-download-launch-btn") && lastComposed) {
      downloadLaunchScript(lastComposed);
      showCopyToast("已下载一键启动脚本 launch.sh（执行 bash <file>.sh 即可拉起编队）");
      return;
    }

    if (e.target.closest("#c-copy-cli-btn") && lastComposed && draft) {
      const btn = e.target.closest("#c-copy-cli-btn");
      const cmd = buildCliCommand(draft, lastComposed);
      const ok = await copyTextToClipboard(cmd);
      if (ok) {
        flashButtonCopied(btn, "已复制 CLI");
        showCopyToast("已复制等价 concord compose render 命令行");
      }
      return;
    }

    if (e.target.closest("#c-download-json-btn") && lastComposed) {
      downloadManifestJson(lastComposed);
      showCopyToast("已导出编排 manifest.json");
      return;
    }

    const previewTabBtn = e.target.closest("[data-preview-slot], [data-select-preview]");
    if (previewTabBtn && draft) {
      const slotKey =
        previewTabBtn.getAttribute("data-preview-slot") ||
        previewTabBtn.getAttribute("data-select-preview");
      if (slotKey && draft.selectedPreviewSlot !== slotKey) {
        draft.selectedPreviewSlot = slotKey;
        saveDraftToStorage();
        root.querySelectorAll("[data-slot-card]").forEach((card) => {
          card.classList.toggle("is-selected", card.getAttribute("data-slot-card") === slotKey);
        });
        root.querySelectorAll(".c-slot-preview-btn").forEach((btn) => {
          btn.classList.toggle("is-active", btn.getAttribute("data-select-preview") === slotKey);
        });
        if (lastComposed) {
          const rightBody = document.getElementById("composer-preview-body");
          if (rightBody) rightBody.innerHTML = renderRightPreviewHtml(lastComposed);
        }
      }
    }
  });

  // Input delegation: keep focus & Chinese IME undisturbed while live-updating right preview
  root.addEventListener("input", (e) => {
    if (!draft) return;
    const t = e.target;

    const topicField = t.getAttribute("data-topic-input");
    if (topicField) {
      draft.topic[topicField] = t.value;
      syncPreviewAndDiagnosticsOnly();
      return;
    }

    const topicListField = t.getAttribute("data-topic-list");
    if (topicListField) {
      draft.topic[topicListField] = parseListInput(t.value);
      syncPreviewAndDiagnosticsOnly();
      return;
    }

    const draftField = t.getAttribute("data-draft-input");
    if (draftField === "maxRounds") {
      draft.maxRounds = Math.max(1, Math.min(20, Number.parseInt(t.value, 10) || 1));
      syncPreviewAndDiagnosticsOnly();
      return;
    }

    const slotField = t.getAttribute("data-slot-input");
    const slotKey = t.getAttribute("data-slot");
    if (slotField && slotKey && draft.slotsByKey[slotKey]) {
      if (slotField === "expected_files") {
        draft.slotsByKey[slotKey].expected_files = parseListInput(t.value);
      } else {
        draft.slotsByKey[slotKey][slotField] = t.value;
      }
      syncPreviewAndDiagnosticsOnly();
    }
  });

  root.addEventListener("change", (e) => {
    if (!draft) return;
    if (e.target.id === "c-allow-overlap") {
      draft.allowFileOverlap = Boolean(e.target.checked);
      syncPreviewAndDiagnosticsOnly();
    }
  });

  // Preload catalog in background so tab badge and first switch are instant
  loadComposerCatalog();
}
