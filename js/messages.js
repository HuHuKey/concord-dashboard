// Agent interaction chat-style thread: bottom-anchored latest messages, upward lazy loading, and sort controls.
import { actions } from "./actions.js";
import { renderInteractionGraph } from "./graph.js";
import { renderMarkdown, stripMarkdownPreview } from "./markdown.js";
import { els, matchesFilter, state } from "./state.js";
import { agentAvatarClass, agentIconHtml, esc, fmtDateTime, fmtTime } from "./utils.js";

const INITIAL_VISIBLE = 25;
const LOAD_STEP = 25;
const TOP_LOAD_THRESHOLD_PX = 80;
const BOTTOM_STICKY_THRESHOLD_PX = 72;
const JUMP_BTN_THRESHOLD_PX = 140;

let activeThreadKey = null;
let visibleCount = INITIAL_VISIBLE;
let pendingScrollToBottom = false;
let pendingScrollMode = null; // "bottom" | "keep-bottom-anchor" | "preserve-top" | null
let prevScrollHeight = 0;
let prevScrollTop = 0;
let unreadBelowCount = 0;
let lastKnownTotal = 0;
let lastNewestId = null;
let loadingMoreGuard = false;
let lastOrderedCount = 0;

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

  const time = fmtTime(m.created_at);
  const via = m.delivered_via ? ` · via ${esc(m.delivered_via)}` : "";
  const stateGlyph = chatStateGlyph(m);

  return `
    <article class="chat-msg ${isSelf ? "is-self" : ""}" data-msg-id="${esc(m.message_id)}">
      <span class="chat-avatar ${agentAvatarClass(m.sender_agent_id)}">
        ${agentIconHtml(m.sender_agent_id)}
      </span>
      <div class="chat-bubble">
        <div class="chat-bubble-head">
          <span class="chat-sender">${agentIconHtml(m.sender_agent_id)}${esc(m.sender_agent_id)}</span>
          <span class="chat-recipient mono">→ ${esc(m.recipient_agent_id)}</span>
          ${
            m.task_id
              ? `<button type="button" class="chat-task-link" data-jump-task="${esc(m.task_id)}" title="跳转任务">⎇ ${esc(m.task_id)}</button>`
              : ""
          }
        </div>
        ${
          parent
            ? (() => {
                const q = stripMarkdownPreview(parent.content || "");
                return `<div class="chat-quote">${esc(q.slice(0, 140))}${q.length > 140 ? "…" : ""}</div>`;
              })()
            : ""
        }
        <div class="chat-content md-body ${isLong && !expanded ? "collapsed" : ""}">${renderMarkdown(raw)}</div>
        ${
          isLong
            ? `<button type="button" class="expand-btn" data-expand="${esc(m.message_id)}">${
                expanded ? "收起全文" : "展开全文"
              }</button>`
            : ""
        }
        <div class="chat-meta">
          <span>${esc(time)}</span>${via}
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
      wrap.scrollTo({ top: wrap.scrollHeight, behavior: "smooth" });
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
    const hasNewIncoming = newestId !== lastNewestId || deltaCount > 0;
    lastKnownTotal = ordered.length;
    lastNewestId = newestId;

    if (hasNewIncoming && pendingScrollMode === null) {
      if (state.threadOrder === "asc") {
        if (wasNearBottom) {
          pendingScrollMode = "bottom";
          pendingScrollToBottom = true;
        } else {
          // 用户正在上翻看历史：同步扩大窗口，避免底部新消息挤掉顶部已加载记录
          visibleCount += deltaCount;
          unreadBelowCount += Math.max(1, deltaCount);
          pendingScrollMode = "preserve-top";
        }
      }
    }
  }

  if (!ordered.length) {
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
  const dayKey = (m) => {
    const d = new Date(m.created_at || 0);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
  };

  const blocks = [];
  if (state.threadOrder === "asc") {
    blocks.push(loadBarHtml);
    blocks.push('<div class="thread-spacer" aria-hidden="true"></div>');
  }

  let prevDay = null;
  for (const m of slice) {
    const dk = dayKey(m);
    if (dk && dk !== prevDay) {
      blocks.push(`<div class="chat-divider">${esc(fmtDateTime(m.created_at))}</div>`);
      prevDay = dk;
    }
    blocks.push(renderChatMessage(m, selfId, msgById));
  }

  if (state.threadOrder === "desc") {
    blocks.push(loadBarHtml);
  }

  const nextMsgHtml = blocks.join("");
  const htmlChanged = wrap.dataset.lastHtml !== nextMsgHtml;
  if (htmlChanged) {
    wrap.dataset.lastHtml = nextMsgHtml;
    wrap.innerHTML = nextMsgHtml;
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

  updateScrollBottomButton();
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
