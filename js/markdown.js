// Zero-dependency XSS-safe Markdown renderer with bounded LRU-style cache.
import { esc } from "./utils.js";

const mdCache = new Map();

export function sanitizeMdUrl(rawUrl) {
  const u = String(rawUrl || "").trim();
  if (!u) return "";
  if (/^(?:https?:\/\/|mailto:|\/|#)/i.test(u)) return u;
  return "";
}

export function stripMarkdownPreview(text) {
  return String(text ?? "")
    .replace(/```[\s\S]*?```/g, " [代码块] ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatPlainInline(text) {
  let s = esc(text);
  // 文件路径 / 脚本名微徽章（先于 HTML 标签注入执行，避免破坏标签自身）
  s = s.replace(
    /([A-Za-z0-9_\-.]+(?:\/[A-Za-z0-9_\-.]+)+|[A-Za-z0-9_\-]+\.(?:py|md|sh|json|toml|yaml|yml|js|ts|css|html|txt))/g,
    (m, _g, offset, full) => {
      const before = offset > 0 ? full[offset - 1] : "";
      if (before === "\uE001" || full.slice(Math.max(0, offset - 1), offset) === "/") return m;
      return `<span class="code-badge">${m}</span>`;
    }
  );
  s = s.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[\s(>\[（【「])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?=$|[\s).,;:!?\]）】」。，；：！？])/g, "$1<em>$2</em>");
  return s;
}

export function renderInlineMd(raw) {
  let text = String(raw ?? "").replace(/[\uE000\uE001]/g, "");
  const tokens = [];
  const putToken = (html) => {
    const idx = tokens.length;
    tokens.push(html);
    return `\uE000${idx}\uE001`;
  };

  // 1. 先提取行内代码，避免内部路径/下划线/星号被二次解析
  text = text.replace(/(``+)(.+?)\1|`([^`\n]+)`/g, (_m, ticks, dbl, sgl) => {
    const code = ticks ? dbl.trim() : sgl;
    return putToken(`<code class="code-badge">${esc(code)}</code>`);
  });

  // 2. 提取 Markdown 链接 [label](url)
  text = text.replace(/\[([^\]\n]+)\]\(([^)\s]+(?:\([^)\s]*\)[^)\s]*)*)\)/g, (_m, label, url) => {
    const safe = sanitizeMdUrl(url);
    if (!safe) return esc(label);
    return putToken(
      `<a class="md-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${formatPlainInline(label)}</a>`
    );
  });

  // 3. 提取裸 URL（去掉末尾常见中文/英文标点）
  text = text.replace(/https?:\/\/[^\s<>"'`\uE000]+/g, (url) => {
    const clean = url.replace(/[.,;:!?)\]}>，。；：！？）】》]+$/, "");
    const trail = url.slice(clean.length);
    const safe = sanitizeMdUrl(clean);
    if (!safe) return url;
    return putToken(
      `<a class="md-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(clean)}</a>`
    ) + trail;
  });

  const formatted = formatPlainInline(text);
  return formatted.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] || "");
}

function isFenceStart(line) {
  return /^\s*(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/.exec(line);
}

function isTableSepLine(line) {
  return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*(?::?-{2,}:?\s*\|?)?\s*$/.test(line);
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isMdBlockBoundary(lines, i) {
  const line = lines[i];
  if (!line.trim()) return true;
  if (isFenceStart(line)) return true;
  if (/^\s*#{1,4}\s+\S/.test(line)) return true;
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) return true;
  if (i + 1 < lines.length && line.includes("|") && isTableSepLine(lines[i + 1])) return true;
  return false;
}

function renderMdList(lines, startIdx) {
  const items = [];
  const baseMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[startIdx]);
  const baseIndent = baseMatch[1].length;
  const ordered = /^\d/.test(baseMatch[2]);
  let i = startIdx;

  while (i < lines.length) {
    const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
    if (!m) break;
    const indent = m[1].length;
    const itemOrdered = /^\d/.test(m[2]);
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      if (items.length > 0) {
        const sub = renderMdList(lines, i);
        items[items.length - 1].subHtml += sub.html;
        i = sub.nextIdx;
        continue;
      }
      break;
    }
    if (itemOrdered !== ordered) break;

    let body = m[3];
    i += 1;
    // 收集同一列表项的缩进续行（非新块/子列表）
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) break;
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(next)) break;
      if (isMdBlockBoundary(lines, i)) break;
      if (/^\s{2,}\S/.test(next)) {
        body += "\n" + next.trim();
        i += 1;
      } else {
        break;
      }
    }

    const taskMatch = /^\[([ xX])\]\s+([\s\S]*)$/.exec(body);
    let itemHtml;
    if (taskMatch) {
      const checked = taskMatch[1].toLowerCase() === "x";
      const inner = taskMatch[2].split("\n").map(renderInlineMd).join("<br />");
      itemHtml = `<li class="md-task-item"><span class="md-task-box ${checked ? "is-checked" : ""}" aria-hidden="true">${checked ? "✓" : ""}</span><span>${inner}</span>`;
    } else {
      itemHtml = `<li>${body.split("\n").map(renderInlineMd).join("<br />")}`;
    }
    items.push({ html: itemHtml, subHtml: "" });
  }

  const tag = ordered ? "ol" : "ul";
  const listHtml = `<${tag} class="md-list">${items.map((it) => `${it.html}${it.subHtml}</li>`).join("")}</${tag}>`;
  return { html: listHtml, nextIdx: i };
}

function renderMdBlocks(lines) {
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. 围栏代码块
    const fence = isFenceStart(line);
    if (fence) {
      const fenceChar = fence[1][0];
      const fenceLen = fence[1].length;
      const lang = fence[2] || "";
      const closeRe = new RegExp(`^\\s*${fenceChar === "`" ? "`" : "~"}{${fenceLen},}\\s*$`);
      const codeLines = [];
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(
        `<pre class="md-pre">${lang ? `<span class="md-pre-lang">${esc(lang)}</span>` : ""}<code>${esc(
          codeLines.join("\n")
        )}</code></pre>`
      );
      continue;
    }

    // 2. 标题 #..####
    const heading = /^\s*(#{1,4})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level} class="md-h md-h${level}">${renderInlineMd(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // 3. 分割线
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr class="md-hr" />');
      i += 1;
      continue;
    }

    // 4. 引用块
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote class="md-quote">${renderMdBlocks(quoteLines)}</blockquote>`);
      continue;
    }

    // 5. GFM 表格
    if (i + 1 < lines.length && line.includes("|") && isTableSepLine(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map((c) => {
        if (c.startsWith(":") && c.endsWith(":")) return "center";
        if (c.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isFenceStart(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const ths = headers
        .map((h, idx) => `<th style="text-align:${aligns[idx] || "left"}">${renderInlineMd(h)}</th>`)
        .join("");
      const trs = rows
        .map(
          (r) =>
            "<tr>" +
            headers
              .map((_, idx) => `<td style="text-align:${aligns[idx] || "left"}">${renderInlineMd(r[idx] || "")}</td>`)
              .join("") +
            "</tr>"
        )
        .join("");
      out.push(
        `<div class="md-table-wrap"><table class="md-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`
      );
      continue;
    }

    // 6. 有序 / 无序列表（支持缩进嵌套与任务复选框）
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const listRes = renderMdList(lines, i);
      out.push(listRes.html);
      i = listRes.nextIdx;
      continue;
    }

    // 7. 普通段落
    const pLines = [];
    while (i < lines.length && !isMdBlockBoundary(lines, i)) {
      pLines.push(lines[i]);
      i += 1;
    }
    if (pLines.length) {
      out.push(`<p>${pLines.map(renderInlineMd).join("<br />")}</p>`);
    } else {
      out.push(`<p>${renderInlineMd(lines[i])}</p>`);
      i += 1;
    }
  }

  return out.join("");
}

export function renderMarkdown(text) {
  const raw = String(text ?? "");
  if (!raw.trim()) return '<span class="hint">无</span>';
  const cached = mdCache.get(raw);
  if (cached !== undefined) return cached;
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const html = renderMdBlocks(lines) || '<span class="hint">无</span>';
  if (mdCache.size >= 400) mdCache.clear();
  mdCache.set(raw, html);
  return html;
}

// 变更摘要与正文统一复用 Markdown 渲染
export function renderParagraphs(text) {
  return renderMarkdown(text);
}
