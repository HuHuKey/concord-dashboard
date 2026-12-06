// Agent interaction chat-style thread and message sort controls.
import { actions } from "./actions.js";
import { renderInteractionGraph } from "./graph.js";
import { renderMarkdown, stripMarkdownPreview } from "./markdown.js";
import { els, matchesFilter, state } from "./state.js";
import { agentAvatarClass, agentIconHtml, esc, fmtDateTime, fmtTime } from "./utils.js";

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
    <article class="chat-msg ${isSelf ? "is-self" : ""}">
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

function bindMessageEvents() {
  if (els.messagesList.dataset.messagesBound === "1") return;
  els.messagesList.dataset.messagesBound = "1";

  els.messagesList.addEventListener("click", (e) => {
    const expandBtn = e.target.closest("[data-expand]");
    if (expandBtn) {
      const id = expandBtn.getAttribute("data-expand");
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
}

export function renderMessages(messages, agents) {
  bindMessageEvents();
  renderInteractionGraph(messages, agents);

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
    return state.threadOrder === "desc" ? tb - ta : ta - tb;
  });

  els.tabMessagesCount.textContent = String(filtered.length);
  els.clearPairBtn.classList.toggle("hidden", !state.selectedPair);
  els.threadSubtitle.textContent = state.selectedPair
    ? `正在查看 ${state.selectedPair.split("⇄").join(" ⇄ ")} 的 1v1 对话`
    : state.selectedAgent
    ? `正在查看与 ${state.selectedAgent} 相关的消息`
    : "按时间正序 · 自动关联回复引用";

  if (!ordered.length) {
    const emptyMsgHtml = '<div class="empty">暂无符合条件的消息记录</div>';
    if (els.messagesList.dataset.lastHtml !== emptyMsgHtml) {
      els.messagesList.dataset.lastHtml = emptyMsgHtml;
      els.messagesList.innerHTML = emptyMsgHtml;
    }
    return;
  }

  const selfId = state.selectedAgent || null;
  const dayKey = (m) => {
    const d = new Date(m.created_at || 0);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
  };

  const blocks = [];
  let prevDay = null;
  for (const m of ordered) {
    const dk = dayKey(m);
    if (dk && dk !== prevDay) {
      blocks.push(`<div class="chat-divider">${esc(fmtDateTime(m.created_at))}</div>`);
      prevDay = dk;
    }
    blocks.push(renderChatMessage(m, selfId, msgById));
  }

  const nextMsgHtml = blocks.join("");
  if (els.messagesList.dataset.lastHtml === nextMsgHtml) return;
  els.messagesList.dataset.lastHtml = nextMsgHtml;
  els.messagesList.innerHTML = nextMsgHtml;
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
