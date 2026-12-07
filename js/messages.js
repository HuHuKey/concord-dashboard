// Agent interaction chat-style thread: bottom-anchored latest messages, upward lazy loading, and sort controls.
import { actions } from "./actions.js";
import { renderInteractionGraph } from "./graph.js";
import { renderMarkdown, stripMarkdownPreview } from "./markdown.js";
import { els, matchesFilter, state } from "./state.js";
import {
  agentAliasOf,
  agentDisplayName,
  agentIconHtml,
  agentShortId,
  esc,
  fmtFull,
  localDayKey,
  pad2,
} from "./utils.js";

const INITIAL_VISIBLE = 25;
const LOAD_STEP = 25;
const TOP_LOAD_THRESHOLD_PX = 80;
const BOTTOM_STICKY_THRESHOLD_PX = 80;
const JUMP_BTN_THRESHOLD_PX = 140;
const GAP_MS = 3 * 60 * 1000;

const MD_CACHE_MAX = 500;
const markdownCache = new Map();

function cachedMarkdown(m) {
  const raw = m.content || "";
  const key = m.message_id ? `${m.message_id}:${raw.length}` : raw;
  let html = markdownCache.get(key);
  if (html !== undefined) return html;
  html = renderMarkdown(raw);
  if (markdownCache.size >= MD_CACHE_MAX) {
    const oldest = markdownCache.keys().next().value;
    if (oldest !== undefined) markdownCache.delete(oldest);
  }
  markdownCache.set(key, html);
  return html;
}

export function clearMarkdownCache() {
  markdownCache.clear();
  renderedMsgIds = [];
  renderedSliceContext = "";
}

let activeThreadKey = null;
let visibleCount = INITIAL_VISIBLE;
let renderedMsgIds = [];
let renderedSliceContext = "";
let pendingScrollToBottom = false;
let pendingScrollMode = null; // "bottom" | "keep-bottom-anchor" | "preserve-top" | null
let prevScrollHeight = 0;
let prevScrollTop = 0;
let unreadBelowCount = 0;
let lastKnownTotal = 0;
let lastNewestId = null;
let loadingMoreGuard = false;
let lastOrderedCount = 0;
let seenMsgIds = new Set();
let seenInitialized = false;

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

export function fmtChatCapsule(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const key = localDayKey(iso);
  const now = new Date();
  const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${pad2(y.getMonth() + 1)}-${pad2(y.getDate())}`;
  if (key === today) return hhmm;
  if (key === yesterday) return `昨天 ${hhmm}`;
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hhmm}`;
}

function chatStateGlyph(m) {
  switch (m.status) {
    case "read": return "✓✓ 已读";
    case "delivered": return "✓ 已送达";
    case "replied": return "✓✓ 已回复";
    case "sent": return "✓ 已发送";
    case "failed":
    case "declined":
    case "error": return "⚠ 投递失败";
    default: return esc(m.status || "");
  }
}

function renderChatMessage(m, selfId, msgById) {
  const isSelf = Boolean(selfId && m.sender_agent_id === selfId);
  const parent = m.reply_to_message_id ? msgById.get(m.reply_to_message_id) : null;
  const raw = m.content || "";
  const isLong = raw.length > 260 || raw.split("\n").length > 5;
  const expanded = state.expandedMsgs.has(m.message_id);
  const failed = ["failed", "declined", "error"].includes(m.status);

  const stateGlyph = chatStateGlyph(m);
  const sender = m.sender_agent_id || "";
  const rcpt = m.recipient_agent_id || "";
  const alias = agentAliasOf(sender);
  const recipientDisplay = agentDisplayName(rcpt);
  const hang = /^[\s]*[【「『（《〔［｛〈]/.test(raw);

  return `
    <article class="chat-msg ${isSelf ? "is-self" : ""}" data-msg-id="${esc(m.message_id)}">
      <div class="chat-main">
        <div class="chat-name-row">
          <span class="chat-avatar" title="${esc(agentDisplayName(sender))}">${agentIconHtml(sender)}</span>
          <span class="chat-sender" title="${esc(sender)}">${esc(alias || agentShortId(sender))}</span>
          ${alias ? `<span class="chat-sender-id">${esc(sender)}</span>` : ""}
          <span class="chat-recipient" title="${esc(recipientDisplay)}">→ ${esc(agentAliasOf(rcpt) || agentShortId(rcpt))}</span>
          ${
            m.task_id
              ? `<button type="button" class="chat-task-link" data-jump-task="${esc(m.task_id)}" title="跳转任务">⎇ ${esc(m.task_id)}</button>`
              : ""
          }
        </div>
        <div class="chat-bubble">
          ${
            parent
              ? (() => {
                  const q = stripMarkdownPreview(parent.content || "");
                  return `<div class="chat-quote">${esc(q.slice(0, 140))}${q.length > 140 ? "…" : ""}</div>`;
                })()
              : ""
          }
          <div class="chat-content md-body${isLong && !expanded ? " collapsed" : ""}${hang ? " hang-punct" : ""}">${cachedMarkdown(m)}</div>
          ${
            isLong
              ? `<button type="button" class="expand-btn" data-expand="${esc(m.message_id)}">${
                  expanded ? "收起全文" : "展开全文"
                }</button>`
              : ""
          }
        </div>
        <div class="chat-meta" title="${esc(fmtFull(m.created_at))}">
          ${m.delivered_via ? `<span>via ${esc(m.delivered_via)}</span><span>·</span>` : ""}
          <span class="chat-meta-state ${failed ? "is-failed" : ""}">${stateGlyph}</span>
        </div>
      </div>
    </article>
  `;
}

function isNearBottom(wrap, threshold = BOTTOM_STICKY_THRESHOLD_PX) {
  if (!wrap || wrap.clientHeight === 0) return true;
  return wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight <= threshold;
}

function isNearTop(wrap, threshold = TOP_LOAD_THRESHOLD_PX) {
  if (!wrap || wrap.clientHeight === 0) return false;
  return wrap.scrollTop <= threshold;
}

function updateScrollBottomButton() {
  const btn = document.getElementById("thread-scroll-bottom-btn");
  const label = document.getElementById("thread-scroll-bottom-label");
  const wrap = els.messagesList;
  if (!btn || !label || !wrap) return;

  if (state.threadOrder !== "asc" || wrap.clientHeight === 0) {
    btn.classList.add("hidden");
    return;
  }

  const distFromBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight;
  const show = unreadBelowCount > 0 || distFromBottom > JUMP_BTN_THRESHOLD_PX;
  btn.classList.toggle("hidden", !show);
  btn.classList.toggle("has-unread", unreadBelowCount > 0);
  label.textContent = unreadBelowCount > 0 ? `${unreadBelowCount} 条新消息` : "回到底部";
}

function scrollToBottomImmediate(wrap) {
  if (!wrap || wrap.clientHeight === 0) return false;
  wrap.scrollTop = wrap.scrollHeight;
  unreadBelowCount = 0;
  updateScrollBottomButton();
  return true;
}

function triggerLoadOlder() {
  if (loadingMoreGuard) return;
  if (visibleCount >= lastOrderedCount) return;
  const wrap = els.messagesList;
  if (!wrap) return;

  loadingMoreGuard = true;
  prevScrollHeight = wrap.scrollHeight;
  prevScrollTop = wrap.scrollTop;
  visibleCount = Math.min(lastOrderedCount, visibleCount + LOAD_STEP);
  pendingScrollMode = state.threadOrder === "asc" ? "keep-bottom-anchor" : "preserve-top";
  renderMessages(state.data?.messages || [], state.data?.agents || []);
  requestAnimationFrame(() => {
    loadingMoreGuard = false;
  });
}

function bindMessageEvents() {
  const wrap = els.messagesList;
  if (!wrap || wrap.dataset.messagesBound === "1") return;
  wrap.dataset.messagesBound = "1";

  wrap.addEventListener("click", (e) => {
    const loadBtn = e.target.closest("[data-load-older]");
    if (loadBtn) {
      triggerLoadOlder();
      return;
    }
    const expandBtn = e.target.closest("[data-expand]");
    if (expandBtn) {
      const id = expandBtn.getAttribute("data-expand");
      prevScrollTop = wrap.scrollTop;
      pendingScrollMode = "preserve-top";
      if (state.expandedMsgs.has(id)) state.expandedMsgs.delete(id);
      else state.expandedMsgs.add(id);
      renderMessages(state.data?.messages || [], state.data?.agents || []);
      return;
    }
    const jumpBtn = e.target.closest("[data-jump-task]");
    if (jumpBtn) {
      actions.jumpToTask(jumpBtn.getAttribute("data-jump-task"));
    }
  });

  wrap.addEventListener(
    "scroll",
    () => {
      if (state.threadOrder === "asc") {
        if (isNearBottom(wrap)) {
          unreadBelowCount = 0;
        }
        if (isNearTop(wrap) && visibleCount < lastOrderedCount) {
          triggerLoadOlder();
        }
      } else {
        const distFromBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight;
        if (distFromBottom <= TOP_LOAD_THRESHOLD_PX && visibleCount < lastOrderedCount) {
          triggerLoadOlder();
        }
      }
      updateScrollBottomButton();
    },
    { passive: true }
  );

  const bottomBtn = document.getElementById("thread-scroll-bottom-btn");
  if (bottomBtn) {
    bottomBtn.addEventListener("click", () => {
      unreadBelowCount = 0;
      wrap.scrollTo({ top: wrap.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      updateScrollBottomButton();
    });
  }
}

export function syncMessagesScroll() {
  if (!pendingScrollToBottom) {
    updateScrollBottomButton();
    return;
  }
  const wrap = els.messagesList;
  if (scrollToBottomImmediate(wrap)) {
    pendingScrollToBottom = false;
  }
}

export function renderMessages(messages, agents) {
  bindMessageEvents();
  renderInteractionGraph(messages, agents);

  const wrap = els.messagesList;
  const msgById = new Map(messages.map((m) => [m.message_id, m]));
  const pairEnds = state.selectedPair ? state.selectedPair.split("⇄") : null;
  const filtered = messages.filter((m) => {
    if (state.selectedPair && pairEnds.length === 2) {
      const [p1, p2] = pairEnds;
      const both =
        (m.sender_agent_id === p1 && m.recipient_agent_id === p2) ||
        (m.sender_agent_id === p2 && m.recipient_agent_id === p1);
      if (!both) return false;
    } else if (state.selectedAgent) {
      if (m.sender_agent_id !== state.selectedAgent && m.recipient_agent_id !== state.selectedAgent) {
        return false;
      }
    }
    return matchesFilter(m);
  });

  const ordered = [...filtered].sort((a, b) => {
    const ta = new Date(a.created_at || 0).getTime();
    const tb = new Date(b.created_at || 0).getTime();
    if (ta !== tb) return state.threadOrder === "desc" ? tb - ta : ta - tb;
    return String(a.message_id || "").localeCompare(String(b.message_id || ""));
  });

  lastOrderedCount = ordered.length;
  els.tabMessagesCount.textContent = String(filtered.length);
  els.clearPairBtn.classList.toggle("hidden", !state.selectedPair);

  const threadKey = [
    state.selectedAgent || "",
    state.selectedPair || "",
    state.filterText.trim(),
    state.threadOrder,
  ].join("|");

  const newestItem = state.threadOrder === "asc" ? ordered[ordered.length - 1] : ordered[0];
  const newestId = newestItem ? newestItem.message_id : null;
  const isNewContext = threadKey !== activeThreadKey;

  let wasNearBottom = false;
  if (pendingScrollMode === null) {
    prevScrollTop = wrap.scrollTop;
    prevScrollHeight = wrap.scrollHeight;
    wasNearBottom = isNearBottom(wrap) || pendingScrollToBottom;
  }

  let freshIds = new Set();
  let smoothToBottom = false;
  let bumpPill = false;

  if (isNewContext || !seenInitialized) {
    seenMsgIds = new Set(ordered.map((m) => m.message_id));
    seenInitialized = true;
  } else {
    freshIds = new Set(ordered.filter((m) => !seenMsgIds.has(m.message_id)).map((m) => m.message_id));
    freshIds.forEach((id) => seenMsgIds.add(id));
  }

  if (isNewContext) {
    activeThreadKey = threadKey;
    visibleCount = INITIAL_VISIBLE;
    unreadBelowCount = 0;
    lastKnownTotal = ordered.length;
    lastNewestId = newestId;
    if (state.threadOrder === "asc") {
      pendingScrollMode = "bottom";
      pendingScrollToBottom = true;
    } else {
      pendingScrollMode = "top";
      pendingScrollToBottom = false;
    }
  } else {
    const deltaCount = Math.max(0, ordered.length - lastKnownTotal);
    const hasNewIncoming = newestId !== lastNewestId || deltaCount > 0 || freshIds.size > 0;
    lastKnownTotal = ordered.length;
    lastNewestId = newestId;

    if (hasNewIncoming && pendingScrollMode === null) {
      if (state.threadOrder === "asc") {
        if (wasNearBottom) {
          pendingScrollMode = "preserve-top";
          smoothToBottom = true;
        } else {
          // 用户正在上翻看历史：同步扩大窗口，避免底部新消息挤掉顶部已加载记录
          visibleCount += deltaCount;
          unreadBelowCount += Math.max(1, deltaCount);
          pendingScrollMode = "preserve-top";
          bumpPill = true;
        }
      }
    }
  }

  if (!ordered.length) {
    wrap.classList.toggle("is-duplex", Boolean(state.selectedAgent));
    els.threadSubtitle.textContent = state.selectedPair
      ? `正在查看 ${state.selectedPair.split("⇄").join(" ⇄ ")} 的 1v1 对话`
      : state.selectedAgent
      ? `正在查看与 ${state.selectedAgent} 相关的消息`
      : "最新在底部 · 上翻加载更早记录";
    const emptyMsgHtml = '<div class="empty">暂无符合条件的消息记录</div>';
    if (wrap.dataset.lastHtml !== emptyMsgHtml) {
      wrap.dataset.lastHtml = emptyMsgHtml;
      wrap.innerHTML = emptyMsgHtml;
    }
    pendingScrollMode = null;
    pendingScrollToBottom = false;
    updateScrollBottomButton();
    return;
  }

  const total = ordered.length;
  const shownCount = Math.min(total, visibleCount);
  const remaining = total - shownCount;
  const slice =
    state.threadOrder === "asc"
      ? ordered.slice(total - shownCount)
      : ordered.slice(0, shownCount);

  els.threadSubtitle.textContent = state.selectedPair
    ? `1v1 对话 · 显示 ${shownCount}/${total} 条`
    : state.selectedAgent
    ? `与 ${state.selectedAgent} 相关 · 显示 ${shownCount}/${total} 条`
    : state.threadOrder === "asc"
    ? `最新在底部 · 已显示 ${shownCount}/${total} 条`
    : `最新在顶部 · 已显示 ${shownCount}/${total} 条`;

  const loadBarHtml =
    remaining > 0
      ? `<div class="thread-load-bar">
          <button type="button" class="thread-load-btn" data-load-older="1">
            ${state.threadOrder === "asc" ? "↑ 上翻或点击加载更早记录" : "↓ 下翻或点击加载更早记录"}（还有 ${remaining} 条）
          </button>
        </div>`
      : `<div class="thread-load-bar is-end"><span>已显示全部 ${total} 条记录</span></div>`;

  const selfId = state.selectedAgent || null;
  wrap.classList.toggle("is-duplex", Boolean(selfId));

  // Incremental append when 1-2 new messages arrive at the bottom in asc mode without context/filter changes
  const sliceContext = `${threadKey}|${state.threadOrder}|${state.filterText}|${selfId || ""}|${state.expandedMsgs.size}`;
  const sliceIds = slice.map((m) => `${m.message_id}:${m.status || ""}`);
  const prevLen = renderedMsgIds.length;
  const canAppend =
    state.threadOrder === "asc" &&
    renderedSliceContext === sliceContext &&
    prevLen > 0 &&
    sliceIds.length > prevLen &&
    sliceIds.length - prevLen <= 2 &&
    renderedMsgIds.every((id, i) => sliceIds[i] === id) &&
    wrap.querySelector(".chat-msg");

  let htmlChanged = false;
  if (canAppend) {
    const newMsgs = slice.slice(prevLen);
    const prevLast = slice[prevLen - 1];
    let pTs = new Date(prevLast?.created_at || 0).getTime();
    let pDay = localDayKey(prevLast?.created_at);
    const appendParts = [];
    for (const m of newMsgs) {
      const ts = new Date(m.created_at || 0).getTime();
      const dk = localDayKey(m.created_at);
      const validTs = !Number.isNaN(ts);
      if (dk !== pDay || (validTs && Math.abs(ts - pTs) > GAP_MS)) {
        const cap = fmtChatCapsule(m.created_at);
        if (cap) appendParts.push(`<div class="chat-time-sep"><span>${esc(cap)}</span></div>`);
      }
      if (validTs) pTs = ts;
      pDay = dk;
      appendParts.push(renderChatMessage(m, selfId, msgById));
    }
    wrap.insertAdjacentHTML("beforeend", appendParts.join(""));
    renderedMsgIds = sliceIds;
    wrap.dataset.lastHtml = "";
    htmlChanged = true;
  } else {
    const blocks = [];
    if (state.threadOrder === "asc") {
      blocks.push(loadBarHtml);
      blocks.push('<div class="thread-spacer" aria-hidden="true"></div>');
    }

    let prevTs = null;
    let prevDay = null;
    for (const m of slice) {
      const ts = new Date(m.created_at || 0).getTime();
      const dk = localDayKey(m.created_at);
      const validTs = !Number.isNaN(ts);
      if (prevTs === null || dk !== prevDay || (validTs && Math.abs(ts - prevTs) > GAP_MS)) {
        const cap = fmtChatCapsule(m.created_at);
        if (cap) blocks.push(`<div class="chat-time-sep"><span>${esc(cap)}</span></div>`);
      }
      if (validTs) prevTs = ts;
      prevDay = dk;
      blocks.push(renderChatMessage(m, selfId, msgById));
    }

    if (state.threadOrder === "desc") {
      blocks.push(loadBarHtml);
    }

    const nextMsgHtml = blocks.join("");
    htmlChanged = wrap.dataset.lastHtml !== nextMsgHtml;
    if (htmlChanged) {
      wrap.dataset.lastHtml = nextMsgHtml;
      wrap.innerHTML = nextMsgHtml;
    }
    renderedMsgIds = sliceIds;
    renderedSliceContext = sliceContext;
  }

  const mode = pendingScrollMode;
  pendingScrollMode = null;

  if (mode === "bottom") {
    if (scrollToBottomImmediate(wrap)) {
      pendingScrollToBottom = false;
    }
  } else if (mode === "top") {
    if (wrap.clientHeight > 0) wrap.scrollTop = 0;
  } else if (mode === "keep-bottom-anchor" && htmlChanged) {
    const deltaH = wrap.scrollHeight - prevScrollHeight;
    wrap.scrollTop = Math.max(0, prevScrollTop + deltaH);
  } else if (mode === "preserve-top" && htmlChanged) {
    wrap.scrollTop = prevScrollTop;
  } else if (pendingScrollToBottom) {
    if (scrollToBottomImmediate(wrap)) {
      pendingScrollToBottom = false;
    }
  }

  if (freshIds.size > 0) {
    wrap.querySelectorAll("[data-msg-id]").forEach((node) => {
      if (!freshIds.has(node.getAttribute("data-msg-id"))) return;
      node.classList.add("is-entering");
      let enterDone = false;
      let timerDone = false;
      const cleanup = () => {
        if (enterDone && timerDone) node.classList.remove("is-entering");
      };
      node.addEventListener(
        "animationend",
        (e) => {
          if (e.target === node && (e.animationName === "chat-msg-in" || e.animationName === "chat-msg-fade")) {
            enterDone = true;
            cleanup();
          }
        },
        { once: true }
      );
      setTimeout(() => {
        enterDone = true;
        timerDone = true;
        node.classList.remove("is-entering");
      }, 1200);
    });
  }

  if (smoothToBottom) {
    unreadBelowCount = 0;
    requestAnimationFrame(() => {
      wrap.scrollTo({
        top: wrap.scrollHeight,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    });
  }

  updateScrollBottomButton();

  if (bumpPill) {
    const btn = document.getElementById("thread-scroll-bottom-btn");
    if (btn && !btn.classList.contains("hidden")) {
      btn.classList.remove("is-bump");
      void btn.offsetWidth;
      btn.classList.add("is-bump");
    }
  }
}

export function initThreadSort() {
  const seg = document.getElementById("thread-order-seg");
  if (!seg) return;
  seg.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.threadOrder = btn.getAttribute("data-order") === "desc" ? "desc" : "asc";
      seg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
      actions.render();
    });
  });
}
