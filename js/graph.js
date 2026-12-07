// Ego-centric agent collaboration topology graph, guide card, layout, and pan/zoom/drag gestures.
import { actions } from "./actions.js";
import { els, state, writeFlag } from "./state.js";
import {
  agentIconHtml,
  agentIconSlug,
  agentShortName,
  concordLogoSvg,
  esc,
  isOnline,
} from "./utils.js";

const GRAPH_WINDOW_MS = { "1h": 3.6e6, "24h": 8.64e7, "7d": 6.048e8, all: null };
const GRAPH_MAX_PER_LAYER = 8;
const GRAPH_MIN_SCALE = 0.5;
const GRAPH_MAX_SCALE = 2.0;
const GRAPH_DRAG_THRESHOLD = 4;

// 节点卡片统一固定尺寸，避免长名称把卡片撑宽后互相撞车
const NODE_W = 216;
const NODE_H = 64;
const NODE_GAP_X = NODE_W + 36;
const NODE_GAP_Y = NODE_H + 28;

let graphLayout = null;
let graphInteraction = null;
let pendingFit = false;

function graphWindowMs() {
  return GRAPH_WINDOW_MS[state.graphWindow] ?? null;
}

function egoNeighbors(messages, center, windowMs) {
  const now = Date.now();
  const neighbors = new Map();
  for (const m of messages) {
    if (!m.created_at) continue;
    if (windowMs != null) {
      const ts = new Date(m.created_at).getTime();
      if (Number.isNaN(ts) || now - ts > windowMs) continue;
    }
    const s = m.sender_agent_id;
    const r = m.recipient_agent_id;
    if (s === center && r && r !== center) {
      const ts = new Date(m.created_at).getTime();
      neighbors.set(r, Math.max(neighbors.get(r) ?? 0, ts));
    } else if (r === center && s && s !== center) {
      const ts = new Date(m.created_at).getTime();
      neighbors.set(s, Math.max(neighbors.get(s) ?? 0, ts));
    }
  }
  return neighbors;
}

function computeEgoGraph(messages, center) {
  const windowMs = graphWindowMs();
  const now = Date.now();
  const inWindow = (m) => {
    if (!m.created_at) return false;
    if (windowMs != null) {
      const ts = new Date(m.created_at).getTime();
      if (Number.isNaN(ts) || now - ts > windowMs) return false;
    }
    return true;
  };
  const msgs = (messages || []).filter(inWindow);

  const n1 = egoNeighbors(msgs, center, windowMs);
  const hop1All = [...n1.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const hop1 = hop1All.slice(0, GRAPH_MAX_PER_LAYER);
  const truncated = Math.max(0, hop1All.length - hop1.length);

  const nodes = [center, ...hop1];
  const hop2 = [];
  if (state.graphHop >= 2) {
    const seen = new Set([center, ...hop1]);
    const cand = [];
    for (const h of hop1) {
      for (const [id, ts] of egoNeighbors(msgs, h, windowMs)) {
        if (seen.has(id)) continue;
        cand.push([id, ts]);
      }
    }
    cand.sort((a, b) => b[1] - a[1]);
    for (const [id] of cand.slice(0, GRAPH_MAX_PER_LAYER)) {
      seen.add(id);
      hop2.push(id);
      nodes.push(id);
    }
  }

  const edges = new Map();
  for (const m of msgs) {
    const a = m.sender_agent_id;
    const b = m.recipient_agent_id;
    if (!a || !b || a === b) continue;
    if (!nodes.includes(a) || !nodes.includes(b)) continue;
    const [p1, p2] = [a, b].sort();
    const key = `${p1}⇄${p2}`;
    const ts = new Date(m.created_at).getTime();
    const e = edges.get(key) || { pair: key, a: p1, b: p2, count: 0, lastTs: 0 };
    e.count += 1;
    e.lastTs = Math.max(e.lastTs, ts);
    edges.set(key, e);
  }

  return { nodes, hop1, hop2, edges: [...edges.values()], truncated, windowMs };
}

function renderGraphGuide(agents, messages) {
  const recent = new Map();
  for (const m of messages) {
    for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
      if (!id) continue;
      const ts = new Date(m.created_at || 0).getTime() || 0;
      recent.set(id, Math.max(recent.get(id) ?? 0, ts));
    }
  }
  const top = [...recent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));

  const chipsHtml = top
    .map(([id]) => {
      const info = agentMap.get(id);
      const online = info ? isOnline(info) : false;
      return `<button type="button" class="graph-guide-chip" data-agent="${esc(id)}">
        ${agentIconHtml(id)}
        <span class="dot ${online ? "is-online" : ""}"></span>
        <span>${esc(agentShortName(id))}</span>
      </button>`;
    })
    .join("");

  els.interactionGraph.dataset.lastGraphHtml = "";

  // 复用已有 .graph-guide 及其 SVG 实例，避免心跳/刷新重建 DOM 打断循环动画
  let guide = els.interactionGraph.querySelector(".graph-guide");
  if (!guide) {
    els.interactionGraph.innerHTML = `
      <div class="graph-guide ${state.live ? "" : "is-paused"}">
        <div class="graph-guide-emblem" aria-hidden="true">
          ${concordLogoSvg("c-guide", "mode-relay")}
        </div>
        <div class="graph-guide-text">
          <div class="graph-guide-title">尚未选择 Agent</div>
          <div class="graph-guide-hint">请在左侧选择一个 Agent，查看以它为中心的局部协作拓扑</div>
        </div>
        <div class="graph-guide-chips"></div>
      </div>
    `;
    guide = els.interactionGraph.querySelector(".graph-guide");
    const chipsWrap = guide.querySelector(".graph-guide-chips");
    chipsWrap.addEventListener("click", (e) => {
      const btn = e.target.closest(".graph-guide-chip");
      if (!btn) return;
      state.selectedAgent = btn.getAttribute("data-agent");
      state.selectedPair = null;
      actions.render();
    });
  } else {
    guide.classList.toggle("is-paused", !state.live);
  }

  const chipsWrap = guide.querySelector(".graph-guide-chips");
  if (chipsWrap) {
    chipsWrap.classList.toggle("hidden", !top.length);
    if (chipsWrap.dataset.lastHtml !== chipsHtml) {
      chipsWrap.dataset.lastHtml = chipsHtml;
      chipsWrap.innerHTML = chipsHtml;
    }
  }
}

// 焦点节点：禁止清除 Agent 筛选
function toggleNodeSelection(id) {
  const center = state.selectedAgent;
  if (!center) return;
  if (id === center) {
    if (state.selectedPair) {
      state.selectedPair = null;
      actions.render();
    } else {
      fitGraphToView();
    }
    return;
  }
  state.selectedAgent = id;
  state.selectedPair = null;
  actions.render();
}

function togglePair(pair) {
  if (!pair) return;
  state.selectedPair = state.selectedPair === pair ? null : pair;
  actions.render();
}

// 虚拟画布布局（不含用户拖拽偏移）
function layoutGraph(ego, center) {
  const pos = new Map();
  const pad = 40;

  if (ego.hop1.length === 1 && ego.hop2.length === 0) {
    const width = 720;
    const height = 240;
    const cx = width / 2;
    const cy = height / 2;
    pos.set(center, { x: cx - 190, y: cy, hop: 0 });
    pos.set(ego.hop1[0], { x: cx + 190, y: cy, hop: 1 });
    return { width, height, pos };
  }

  const grow1 = Math.max(0, ego.hop1.length - 4);
  const rx1 = 310 + grow1 * 46;
  const ry1 = 115 + grow1 * 34;
  const grow2 = Math.max(0, ego.hop2.length - 4);
  const rx2 = 540 + grow2 * 46;
  const ry2 = 185 + grow2 * 34;

  pos.set(center, { x: 0, y: 0, hop: 0 });
  const ring = (ids, rx, ry, hop, phase) => {
    const n = ids.length;
    ids.forEach((id, i) => {
      const angle = (2 * Math.PI * i) / n - Math.PI / 2 + phase;
      pos.set(id, { x: rx * Math.cos(angle), y: ry * Math.sin(angle), hop });
    });
  };
  ring(ego.hop1, rx1, ry1, 1, 0);
  if (ego.hop2.length) ring(ego.hop2, rx2, ry2, 2, Math.PI / Math.max(1, ego.hop2.length));

  const ids = [...pos.keys()];
  for (let pass = 0; pass < 16; pass++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos.get(ids[i]);
        const b = pos.get(ids[j]);
        const dx = Math.abs(a.x - b.x);
        const dy = Math.abs(a.y - b.y);
        if (dx >= NODE_GAP_X || dy >= NODE_GAP_Y) continue;
        const need = NODE_GAP_Y - dy;
        const dir = b.y >= a.y ? 1 : -1;
        a.y -= (dir * need) / 2;
        b.y += (dir * need) / 2;
        moved = true;
      }
    }
    if (!moved) break;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pos.values()) {
    minX = Math.min(minX, p.x - NODE_W / 2);
    maxX = Math.max(maxX, p.x + NODE_W / 2);
    minY = Math.min(minY, p.y - NODE_H / 2);
    maxY = Math.max(maxY, p.y + NODE_H / 2);
  }
  const width = Math.round(maxX - minX + pad * 2);
  const height = Math.round(maxY - minY + pad * 2);
  const ox = pad - minX;
  const oy = pad - minY;
  for (const p of pos.values()) {
    p.x += ox;
    p.y += oy;
  }
  return { width, height, pos };
}

function effectivePos(id) {
  if (!graphLayout) return null;
  const base = graphLayout.pos.get(id);
  if (!base) return null;
  const off = state.graphNodeOffsets[id];
  return off ? { x: base.x + off.dx, y: base.y + off.dy, hop: base.hop } : base;
}

function cubicMid(x0, y0, x1, y1, x2, y2, x3, y3) {
  return { x: (x0 + 3 * x1 + 3 * x2 + x3) / 8, y: (y0 + 3 * y1 + 3 * y2 + y3) / 8 };
}

function edgeGeometry(p1, p2) {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;

  if (Math.abs(dx) < NODE_W * 0.5) {
    const down = dy >= 0;
    const x1 = p1.x;
    const y1 = p1.y + (down ? NODE_H / 2 : -NODE_H / 2);
    const x2 = p2.x;
    const y2 = p2.y + (down ? -NODE_H / 2 : NODE_H / 2);
    const bend = Math.max(48, Math.abs(y2 - y1) * 0.42);
    const s = down ? 1 : -1;
    return {
      d:
        "M " + x1.toFixed(1) + " " + y1.toFixed(1) +
        " C " + x1.toFixed(1) + " " + (y1 + s * bend).toFixed(1) +
        ", " + x2.toFixed(1) + " " + (y2 - s * bend).toFixed(1) +
        ", " + x2.toFixed(1) + " " + y2.toFixed(1),
      mid: cubicMid(x1, y1, x1, y1 + s * bend, x2, y2 - s * bend, x2, y2),
    };
  }

  const rightward = dx >= 0;
  const x1 = p1.x + (rightward ? NODE_W / 2 : -NODE_W / 2);
  const y1 = p1.y;
  const x2 = p2.x + (rightward ? -NODE_W / 2 : NODE_W / 2);
  const y2 = p2.y;
  const bend = Math.max(48, Math.abs(x2 - x1) * 0.42);
  const s = rightward ? 1 : -1;
  return {
    d:
      "M " + x1.toFixed(1) + " " + y1.toFixed(1) +
      " C " + (x1 + s * bend).toFixed(1) + " " + y1.toFixed(1) +
      ", " + (x2 - s * bend).toFixed(1) + " " + y2.toFixed(1) +
      ", " + x2.toFixed(1) + " " + y2.toFixed(1),
    mid: cubicMid(x1, y1, x1 + s * bend, y1, x2 - s * bend, y2, x2, y2),
  };
}

function applyGraphTransform() {
  const vp = els.interactionGraph.querySelector("#graph-viewport");
  if (!vp) return;
  const t = state.graphTransform;
  vp.setAttribute(
    "transform",
    "translate(" + t.x.toFixed(1) + ", " + t.y.toFixed(1) + ") scale(" + t.scale.toFixed(3) + ")"
  );
}

function paintGraphPositions() {
  if (!graphLayout) return;
  els.interactionGraph.querySelectorAll(".graph-node").forEach((el) => {
    const p = effectivePos(el.getAttribute("data-agent"));
    if (!p) return;
    el.setAttribute(
      "transform",
      "translate(" + (p.x - NODE_W / 2).toFixed(1) + ", " + (p.y - NODE_H / 2).toFixed(1) + ")"
    );
  });
  els.interactionGraph.querySelectorAll(".graph-edge").forEach((el) => {
    const p1 = effectivePos(el.getAttribute("data-a"));
    const p2 = effectivePos(el.getAttribute("data-b"));
    if (!p1 || !p2) return;
    const geo = edgeGeometry(p1, p2);
    const path = el.querySelector(".graph-edge-path");
    if (path) path.setAttribute("d", geo.d);
    const cnt = el.querySelector(".graph-edge-count");
    if (cnt) cnt.setAttribute("transform", "translate(" + geo.mid.x.toFixed(1) + ", " + geo.mid.y.toFixed(1) + ")");
  });
}

function clampScale(s) {
  return Math.max(GRAPH_MIN_SCALE, Math.min(GRAPH_MAX_SCALE, s));
}

function zoomAt(mx, my, factor) {
  const t = state.graphTransform;
  const ns = clampScale(t.scale * factor);
  const ux = (mx - t.x) / t.scale;
  const uy = (my - t.y) / t.scale;
  t.x = mx - ux * ns;
  t.y = my - uy * ns;
  t.scale = ns;
  applyGraphTransform();
}

export function fitGraphToView() {
  if (!graphLayout) return false;
  const wrap = els.interactionGraph;
  const cw = wrap.clientWidth;
  const ch = wrap.clientHeight;
  if (!cw || !ch) return false;
  const scale = clampScale(
    Math.min(1, (cw / graphLayout.width) * 0.9, (ch / graphLayout.height) * 0.88)
  );
  state.graphTransform = {
    scale,
    x: (cw - graphLayout.width * scale) / 2,
    y: (ch - graphLayout.height * scale) / 2,
  };
  applyGraphTransform();
  return true;
}

function renderGraphSummary(agents, messages) {
  const el = document.getElementById("graph-summary");
  if (!el) return;
  let nextHtml;
  if (state.selectedAgent) {
    nextHtml = "<span>当前：<strong>" + esc(agentShortName(state.selectedAgent)) + "</strong></span>";
  } else {
    const recent = new Map();
    for (const m of messages) {
      for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
        if (!id) continue;
        const ts = new Date(m.created_at || 0).getTime() || 0;
        recent.set(id, Math.max(recent.get(id) ?? 0, ts));
      }
    }
    const top = [...recent.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    nextHtml = !top.length
      ? "<span>未选择 Agent</span>"
      : top
          .map((entry) => {
            const id = entry[0];
            return (
              '<button type="button" class="graph-summary-chip" data-agent="' + esc(id) + '">' +
              agentIconHtml(id) +
              "<span>" + esc(agentShortName(id)) + "</span></button>"
            );
          })
          .join("");
  }
  if (el.dataset.lastHtml !== nextHtml) {
    el.dataset.lastHtml = nextHtml;
    el.innerHTML = nextHtml;
  }
}

function applyGraphCollapsed() {
  const panel = document.getElementById("topology-panel");
  const btn = document.getElementById("toggle-graph-btn");
  if (!panel || !btn) return;
  panel.classList.toggle("is-collapsed", state.graphCollapsed);
  btn.textContent = state.graphCollapsed ? "展开拓扑" : "收起拓扑";
  btn.setAttribute("aria-expanded", state.graphCollapsed ? "false" : "true");
}

export function renderInteractionGraph(messages, agents) {
  const panel = document.getElementById("topology-panel");
  if (panel) panel.classList.toggle("is-empty", !state.selectedAgent);
  applyGraphCollapsed();
  renderGraphSummary(agents, messages);

  // 手势进行中不重绘，避免轮询打断拖拽 / 平移
  if (graphInteraction) return;

  const center = state.selectedAgent;
  if (!center) {
    graphLayout = null;
    renderGraphGuide(agents, messages);
    return;
  }

  const ego = computeEgoGraph(messages, center);
  const agentMap = new Map((agents || []).map((a) => [a.agent_id, a]));

  if (ego.hop1.length === 0) {
    graphLayout = null;
    const emptyGraphHtml =
      '<div class="graph-empty">该 Agent 在当前时间窗口内暂无跨端交互，试试切换到「全部」窗口。</div>';
    if (els.interactionGraph.dataset.lastGraphHtml !== emptyGraphHtml) {
      els.interactionGraph.dataset.lastGraphHtml = emptyGraphHtml;
      els.interactionGraph.innerHTML = emptyGraphHtml;
    }
    return;
  }

  graphLayout = layoutGraph(ego, center);

  const fitKey = center + "|" + state.graphWindow + "|" + state.graphHop;
  if (state.graphFitKey !== fitKey) {
    state.graphFitKey = fitKey;
    state.graphNodeOffsets = {};
    state.graphTransform = { x: 0, y: 0, scale: 1 };
    pendingFit = true;
  }

  const t = state.graphTransform;

  const windowMs = graphWindowMs();
  const nowTs = Date.now();
  const nodeMsgCount = new Map();
  for (const m of messages) {
    if (!m.created_at) continue;
    if (windowMs != null) {
      const ts = new Date(m.created_at).getTime();
      if (Number.isNaN(ts) || nowTs - ts > windowMs) continue;
    }
    for (const id of [m.sender_agent_id, m.recipient_agent_id]) {
      if (id) nodeMsgCount.set(id, (nodeMsgCount.get(id) || 0) + 1);
    }
  }

  const edgeSvg = ego.edges
    .map((e) => {
      const p1 = effectivePos(e.a);
      const p2 = effectivePos(e.b);
      if (!p1 || !p2) return "";
      const geo = edgeGeometry(p1, p2);
      const isSelfPair = state.selectedPair === e.pair;
      const dimmed = state.selectedPair && !isSelfPair ? 0.3 : 1;
      const txt = e.count + " 条";
      const pillW = Math.max(42, txt.length * 7.5 + 20);
      return (
        '<g class="graph-edge' + (isSelfPair ? " selected" : "") + '"' +
        ' data-pair="' + esc(e.pair) + '" data-a="' + esc(e.a) + '" data-b="' + esc(e.b) + '"' +
        ' style="opacity:' + dimmed + '">' +
        '<path class="graph-edge-path" d="' + geo.d + '" fill="none"' +
        ' stroke-width="' + (isSelfPair ? 2 : 1.75) + '"' +
        ' marker-end="url(#' + (isSelfPair ? "graph-arrow-active" : "graph-arrow") + ')" />' +
        '<g class="graph-edge-count" transform="translate(' + geo.mid.x.toFixed(1) + ", " + geo.mid.y.toFixed(1) + ')">' +
        '<rect class="graph-edge-pill" x="' + (-pillW / 2).toFixed(1) + '" y="-11" width="' + pillW.toFixed(1) +
        '" height="22" rx="11" />' +
        '<text class="graph-edge-pill-text" x="0" y="4" text-anchor="middle"' +
        ' font-family="var(--font-sans)" font-size="11" font-weight="600">' + esc(txt) + "</text>" +
        "</g></g>"
      );
    })
    .join("");

  const nodeSvg = ego.nodes
    .map((id) => {
      const p = effectivePos(id);
      if (!p) return "";
      const info = agentMap.get(id);
      const live = info ? isOnline(info) : false;
      const isCenter = id === center;
      const fullName = agentShortName(id);
      const label = fullName.length > 16 ? fullName.slice(0, 15) + "…" : fullName;
      const iconSlug = agentIconSlug(id);
      const colon = id.indexOf(":");
      const platform = colon >= 0 ? id.slice(0, colon) : "";
      const msgCount = nodeMsgCount.get(id) || 0;
      const sub = (platform ? platform + " · " : "") + msgCount + " 条消息";
      const cls = [
        "graph-node",
        isCenter ? "is-center" : "",
        p.hop === 2 ? "is-hop2" : "",
        state.selectedPair && !isCenter ? "is-dim" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return (
        '<g class="' + cls + '" data-agent="' + esc(id) + '"' +
        ' transform="translate(' + (p.x - NODE_W / 2).toFixed(1) + ", " + (p.y - NODE_H / 2).toFixed(1) + ')">' +
        "<title>" + esc(id) + "</title>" +
        (isCenter
          ? '<rect class="graph-node-glow" x="-4" y="-4" width="224" height="72" rx="15" fill="none" stroke-width="4" />'
          : "") +
        '<rect class="graph-node-card" width="216" height="64" rx="12"' +
        ' stroke-width="' + (isCenter ? 1.5 : 1) + '" filter="url(#node-shadow)" />' +
        '<rect class="graph-node-icon-bg" x="14" y="15" width="34" height="34" rx="9" />' +
        (iconSlug
          ? '<image href="/icons/lobe/' + iconSlug + '-color.svg?v=4" x="21" y="22" width="20" height="20" />'
          : "") +
        '<circle class="graph-node-dot ' + (live ? "is-online" : "") + '" cx="46" cy="47" r="4.5" stroke-width="2" />' +
        '<text class="graph-node-title" x="58" y="29" font-family="var(--font-sans)" font-size="13" font-weight="600">' +
        esc(label) + "</text>" +
        '<text class="graph-node-sub" x="58" y="47" font-family="var(--font-sans)" font-size="11">' + esc(sub) + "</text>" +
        '<circle class="graph-handle" cx="0" cy="32" r="4" stroke-width="1.5" />' +
        '<circle class="graph-handle" cx="216" cy="32" r="4" stroke-width="1.5" />' +
        "</g>"
      );
    })
    .join("");

  const nextGraphHtml =
    '<svg class="graph-svg" width="100%" height="100%" role="img" aria-label="以 ' +
    esc(agentShortName(center)) + ' 为中心的协作拓扑">' +
    "<defs>" +
    '<filter id="node-shadow" x="-20%" y="-20%" width="140%" height="150%">' +
    '<feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#000000" flood-opacity="0.08" />' +
    "</filter>" +
    '<marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
    ' orient="auto-start-reverse">' +
    '<path class="graph-arrow-path" d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke-width="1.6"' +
    ' stroke-linecap="round" stroke-linejoin="round" /></marker>' +
    '<marker id="graph-arrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7"' +
    ' orient="auto-start-reverse">' +
    '<path class="graph-arrow-active-path" d="M 1 1.5 L 9 5 L 1 8.5" fill="none" stroke-width="1.8"' +
    ' stroke-linecap="round" stroke-linejoin="round" /></marker>' +
    "</defs>" +
    '<g id="graph-viewport" transform="translate(' + t.x.toFixed(1) + ", " + t.y.toFixed(1) +
    ") scale(" + t.scale.toFixed(3) + ')">' +
    edgeSvg + nodeSvg +
    "</g></svg>" +
    (ego.truncated
      ? '<div class="graph-truncated">同层邻居 ' + ego.truncated +
        " 个已按最近交互时间截断，仅展示 Top " + GRAPH_MAX_PER_LAYER + "</div>"
      : "") +
    '<div class="graph-zoom" role="group" aria-label="画布缩放">' +
    '<button type="button" data-zoom="in" title="放大">+</button>' +
    '<button type="button" data-zoom="out" title="缩小">−</button>' +
    '<button type="button" data-zoom="reset" title="复位">复位</button>' +
    "</div>";

  if (els.interactionGraph.dataset.lastGraphHtml !== nextGraphHtml) {
    els.interactionGraph.dataset.lastGraphHtml = nextGraphHtml;
    els.interactionGraph.innerHTML = nextGraphHtml;
  }

  if (pendingFit && fitGraphToView()) pendingFit = false;
}

export function initGraphCanvas() {
  const wrap = els.interactionGraph;
  if (!wrap || wrap.dataset.canvasBound === "1") return;
  wrap.dataset.canvasBound = "1";

  wrap.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest(".graph-zoom")) return;
    if (!wrap.querySelector("#graph-viewport")) return;

    const nodeEl = e.target.closest(".graph-node");
    const edgeEl = e.target.closest(".graph-edge");
    if (nodeEl) {
      const id = nodeEl.getAttribute("data-agent");
      const off = state.graphNodeOffsets[id] || { dx: 0, dy: 0 };
      graphInteraction = {
        mode: "node",
        id,
        startX: e.clientX,
        startY: e.clientY,
        baseDx: off.dx,
        baseDy: off.dy,
        moved: false,
        pointerId: e.pointerId,
      };
    } else if (edgeEl) {
      graphInteraction = {
        mode: "edge",
        pair: edgeEl.getAttribute("data-pair"),
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        pointerId: e.pointerId,
      };
    } else {
      const tr = state.graphTransform;
      graphInteraction = {
        mode: "pan",
        startX: e.clientX,
        startY: e.clientY,
        baseX: tr.x,
        baseY: tr.y,
        moved: false,
        pointerId: e.pointerId,
      };
      wrap.classList.add("is-panning");
    }
    try {
      wrap.setPointerCapture(e.pointerId);
    } catch (_) {
      /* 某些环境不支持指针捕获 */
    }
  });

  wrap.addEventListener("pointermove", (e) => {
    const g = graphInteraction;
    if (!g || g.pointerId !== e.pointerId) return;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.moved && Math.hypot(dx, dy) <= GRAPH_DRAG_THRESHOLD) return;
    g.moved = true;

    if (g.mode === "pan") {
      state.graphTransform.x = g.baseX + dx;
      state.graphTransform.y = g.baseY + dy;
      applyGraphTransform();
    } else if (g.mode === "node") {
      const s = state.graphTransform.scale || 1;
      state.graphNodeOffsets[g.id] = { dx: g.baseDx + dx / s, dy: g.baseDy + dy / s };
      paintGraphPositions();
    }
  });

  const cleanup = (e) => {
    graphInteraction = null;
    wrap.classList.remove("is-panning");
    try {
      wrap.releasePointerCapture(e.pointerId);
    } catch (_) {
      /* ignore */
    }
  };

  wrap.addEventListener("pointerup", (e) => {
    const g = graphInteraction;
    if (!g) return;
    cleanup(e);
    if (g.moved) return;
    if (g.mode === "node") toggleNodeSelection(g.id);
    else if (g.mode === "edge") togglePair(g.pair);
  });
  wrap.addEventListener("pointercancel", cleanup);

  wrap.addEventListener(
    "wheel",
    (e) => {
      if (!wrap.querySelector("#graph-viewport")) return;
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, e.deltaY < 0 ? 1.1 : 1 / 1.1);
    },
    { passive: false }
  );

  wrap.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-zoom]");
    if (!btn) return;
    const kind = btn.getAttribute("data-zoom");
    if (kind === "reset") {
      state.graphNodeOffsets = {};
      state.graphTransform = { x: 0, y: 0, scale: 1 };
      pendingFit = false;
      fitGraphToView();
      paintGraphPositions();
    } else {
      zoomAt((wrap.clientWidth || 0) / 2, (wrap.clientHeight || 0) / 2, kind === "in" ? 1.2 : 1 / 1.2);
    }
  });
}

export function initGraphCollapse() {
  const btn = document.getElementById("toggle-graph-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    state.graphCollapsed = !state.graphCollapsed;
    writeFlag("concord.graphCollapsed", state.graphCollapsed);
    if (!state.graphCollapsed) pendingFit = true;
    applyGraphCollapsed();
    actions.render();
  });
  applyGraphCollapsed();
}

export function initGraphSummary() {
  const el = document.getElementById("graph-summary");
  if (!el) return;
  el.addEventListener("click", (e) => {
    const chip = e.target.closest(".graph-summary-chip");
    if (!chip) return;
    state.selectedAgent = chip.getAttribute("data-agent");
    state.selectedPair = null;
    actions.render();
  });
}

export function initGraphControls() {
  const winSeg = document.getElementById("graph-window-seg");
  const hopSeg = document.getElementById("graph-hop-seg");
  if (!winSeg || !hopSeg) return;

  winSeg.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.graphWindow = btn.getAttribute("data-window");
      winSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
      actions.render();
    });
  });

  hopSeg.querySelectorAll("button").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.graphHop = Number(btn.getAttribute("data-hop")) || 1;
      hopSeg.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === btn));
      actions.render();
    });
  });
}
