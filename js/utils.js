// Formatting, escaping, Concord SVG logo, and Agent identity/icon helpers.
import { state } from "./state.js";

// ---- Concord 品牌动态 Logo（唯一 mask ID，避免多实例冲突） ----
export function concordLogoSvg(prefix, extraClass = "") {
  const cls = `concord-logo${extraClass ? ` ${extraClass}` : ""}`;
  return (
    `<svg class="${cls}" viewBox="0 0 256 256" aria-hidden="true">` +
    "<defs>" +
    `<mask id="${prefix}-m0"><rect width="256" height="256" fill="#ffffff"/>` +
    '<path d="M 202.68 93.50 C 226.54 105.56 223.00 142.93 195.02 174.32 C 167.05 205.71 126.66 217.62 107.68 200.09 C 97.01 190.24 112.30 174.41 122.96 184.26 C 132.66 192.83 158.07 181.83 177.92 160.47 C 197.78 139.12 203.53 116.58 190.38 111.74 C 177.42 105.18 189.72 86.95 202.68 93.50 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="126.50" cy="76.50" r="23.00" fill="#000000"/></mask>' +
    `<mask id="${prefix}-m1"><rect width="256" height="256" fill="#ffffff"/>` +
    '<path d="M 111.54 215.12 C 89.17 229.75 58.57 208.00 45.37 168.08 C 32.18 128.16 42.05 87.22 66.73 79.55 C 80.59 75.24 86.66 96.39 72.79 100.70 C 60.52 104.81 57.34 132.33 65.91 160.20 C 74.48 188.07 91.12 204.32 101.90 195.35 C 114.05 187.40 123.69 207.18 111.54 215.12 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="164.35" cy="157.65" r="23.00" fill="#000000"/></mask>' +
    `<mask id="${prefix}-m2"><rect width="256" height="256" fill="#ffffff"/>` +
    '<path d="M 51.78 75.38 C 51.13 63.73 57.41 53.56 69.32 46.98 C 81.24 40.40 97.87 37.90 115.80 40.01 C 130.22 41.70 129.84 63.70 115.42 62.01 C 103.12 60.00 91.95 60.43 84.19 63.20 C 76.43 65.97 72.69 70.88 73.73 76.92 C 74.53 91.41 52.59 89.88 51.78 75.38 Z" fill="#000000" stroke="#000000" stroke-width="11" stroke-linejoin="round" stroke-linecap="round"/>' +
    '<circle cx="75.15" cy="149.85" r="23.00" fill="#000000"/></mask>' +
    "</defs>" +
    '<g class="concord-ring">' +
    `<g class="c-arm c-arm-0"><path d="M 51.78 75.38 C 50.30 48.69 84.43 33.07 125.60 41.60 C 166.77 50.13 197.29 79.15 191.59 104.36 C 188.39 118.52 167.05 113.20 170.25 99.04 C 172.82 86.35 150.58 69.84 122.16 63.33 C 93.74 56.82 71.34 63.10 73.73 76.92 C 74.53 91.41 52.59 89.88 51.78 75.38 Z" class="concord-fill" mask="url(#${prefix}-m0)"/></g>` +
    '<circle class="c-dot c-dot-0 concord-fill" cx="126.50" cy="76.50" r="17.5"/>' +
    `<g class="c-arm c-arm-1"><path d="M 202.68 93.50 C 226.54 105.56 223.00 142.93 195.02 174.32 C 167.05 205.71 126.66 217.62 107.68 200.09 C 97.01 190.24 112.30 174.41 122.96 184.26 C 132.66 192.83 158.07 181.83 177.92 160.47 C 197.78 139.12 203.53 116.58 190.38 111.74 C 177.42 105.18 189.72 86.95 202.68 93.50 Z" class="concord-fill" mask="url(#${prefix}-m1)"/></g>` +
    '<circle class="c-dot c-dot-1 concord-fill" cx="164.35" cy="157.65" r="17.5"/>' +
    `<g class="c-arm c-arm-2"><path d="M 111.54 215.12 C 89.17 229.75 58.57 208.00 45.37 168.08 C 32.18 128.16 42.05 87.22 66.73 79.55 C 80.59 75.24 86.66 96.39 72.79 100.70 C 60.52 104.81 57.34 132.33 65.91 160.20 C 74.48 188.07 91.12 204.32 101.90 195.35 C 114.05 187.40 123.69 207.18 111.54 215.12 Z" class="concord-fill" mask="url(#${prefix}-m2)"/></g>` +
    '<circle class="c-dot c-dot-2 concord-fill" cx="75.15" cy="149.85" r="17.5"/>' +
    "</g></svg>"
  );
}

export function esc(val) {
  return String(val ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("zh-CN", { hour12: false });
}

export function fmtDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function pad2(n) {
  return String(n).padStart(2, "0");
}

// YYYY-MM-DD HH:mm:ss（用于 title 提示）
export function fmtFull(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  const time = pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  return date + " " + time;
}

// MM-DD HH:mm（任务表更新时间）
export function fmtShort(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

// 本地日期键，避免 toISOString 的 UTC 偏移导致跨天错位
export function localDayKey(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

export function fmtDayLabel(iso) {
  const key = localDayKey(iso);
  if (!key) return "";
  const now = new Date();
  const today = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = y.getFullYear() + "-" + pad2(y.getMonth() + 1) + "-" + pad2(y.getDate());
  if (key === today) return "今天";
  if (key === yesterday) return "昨天";
  return key.replace(/-/g, "/");
}

// 现代化相对时间；完整精确时间始终保留在 title 里
export function fmtRelativeTime(isoOrMs) {
  if (!isoOrMs) return "—";
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return String(isoOrMs);
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const sec = Math.floor(diffMs / 1000);
  if (sec < 60) return "刚刚";
  const min = Math.floor(sec / 60);
  if (min < 60) return min + " 分钟前";

  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  const key = localDayKey(d);
  const today = now.getFullYear() + "-" + pad2(now.getMonth() + 1) + "-" + pad2(now.getDate());
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterday = y.getFullYear() + "-" + pad2(y.getMonth() + 1) + "-" + pad2(y.getDate());

  if (diffMs < 86400000 && key === today) return Math.floor(min / 60) + " 小时前";
  if (key === yesterday) return "昨天 " + hh + ":" + mm;
  if (d.getFullYear() === now.getFullYear()) {
    return d.getMonth() + 1 + "月" + d.getDate() + "日 " + hh + ":" + mm;
  }
  return d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate();
}

export function fmtAge(sec) {
  if (sec == null) return "—";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h${m % 60}m`;
}

export function isOnline(agent) {
  return Boolean(agent.reachable || agent.liveness === "live");
}

export function agentClass(agentId) {
  if (!agentId) return "pill-other";
  if (agentId.startsWith("codex:")) return "pill-codex";
  if (agentId.startsWith("antigravity:")) return "pill-antigravity";
  if (agentId.startsWith("deepseek:")) return "pill-deepseek";
  if (agentId.startsWith("codebuddy:")) return "pill-codebuddy";
  if (agentId.startsWith("qoder:")) return "pill-qoder";
  return "pill-other";
}

export function agentColor(agentId) {
  if (!agentId) return "#6b7280";
  if (agentId.startsWith("codex:")) return "#0f766e";
  if (agentId.startsWith("antigravity:")) return "#4338ca";
  if (agentId.startsWith("deepseek:")) return "#9333ea";
  if (agentId.startsWith("codebuddy:")) return "#0284c7";
  if (agentId.startsWith("qoder:")) return "#c2410c";
  return "#374151";
}

export function shortAgent(agentId) {
  if (!agentId) return "—";
  return agentId.length > 26 ? `${agentId.slice(0, 24)}…` : agentId;
}

// 品牌图标（lobe-icons，MIT）。用官方 -color 变体保留品牌配色；
// 一律通过 <img> 引外部 SVG 文件，每个文件是独立文档，渐变 id 天然隔离。
const ICON_BY_PREFIX = {
  "codex:": "codex",
  "antigravity:": "antigravity",
  "deepseek:": "deepseek",
  "codebuddy:": "codebuddy",
  "qoder:": "qoder",
};

export function agentIconSlug(agentId) {
  if (!agentId) return "";
  for (const [prefix, slug] of Object.entries(ICON_BY_PREFIX)) {
    if (agentId.startsWith(prefix)) return slug;
  }
  return "";
}

export function agentIconClass(agentId) {
  const slug = agentIconSlug(agentId);
  return slug ? `icon-${slug}` : "";
}

// 彩色图标：<img src="/icons/lobe/{slug}-color.svg">
export function agentIconHtml(agentId, extraClass = "") {
  const slug = agentIconSlug(agentId);
  if (!slug) return "";
  const cls = `agent-icon${extraClass ? ` ${extraClass}` : ""}`;
  return `<img class="${cls}" src="/icons/lobe/${slug}-color.svg?v=4" alt="" aria-hidden="true" draggable="false" />`;
}

// 头像平台底色 class
export function agentAvatarClass(agentId) {
  if (!agentId) return "avatar-other";
  if (agentId.startsWith("codex:")) return "avatar-codex";
  if (agentId.startsWith("antigravity:")) return "avatar-antigravity";
  if (agentId.startsWith("deepseek:")) return "avatar-deepseek";
  if (agentId.startsWith("codebuddy:")) return "avatar-codebuddy";
  if (agentId.startsWith("qoder:")) return "avatar-qoder";
  return "avatar-other";
}

// 去掉平台前缀（头像已经表达平台），保留唯一短 ID
export function agentShortId(agentId) {
  if (!agentId) return "—";
  const idx = agentId.indexOf(":");
  return idx >= 0 ? agentId.slice(idx + 1) : agentId;
}

export function agentAliasOf(agentId) {
  if (!agentId) return "";
  const agent = (state.data?.agents || []).find((a) => a.agent_id === agentId);
  return (agent?.alias || "").trim();
}

// 优先展示职责别名，无别名时展示短 ID
export function agentShortName(agentId) {
  if (!agentId) return "—";
  return agentAliasOf(agentId) || agentShortId(agentId);
}

// 别名 + (id)，无别名时展示 id
export function agentDisplayName(agentId) {
  if (!agentId) return "—";
  const alias = agentAliasOf(agentId);
  return alias ? `${alias} (${agentId})` : agentId;
}

// /home/hqj/... → ~/...
export function tildify(path) {
  if (!path) return "";
  return String(path).replace(/^\/home\/[^/]+\//, "~/");
}

export function agentTaskLine(agent) {
  const summary = (agent.summary || "").trim();
  if (summary) return { text: summary, idle: false };
  const dir = tildify(agent.cwd || "");
  return { text: dir ? `空闲中 · ${dir}` : "空闲中", idle: true };
}

export function agentBranch(agent) {
  return agent.branch || agent.worktree || "";
}

export function badgeClass(status) {
  const known = new Set([
    "active", "in_progress", "complete", "completed", "handoff",
    "review_ready", "sent", "delivered", "read", "replied",
    "failed", "declined", "error",
  ]);
  return known.has(status) ? `badge-${status}` : "badge-default";
}

export function createElementFromHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild;
}
