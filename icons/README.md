# Agent 图标

看板用 `@lobehub/icons`（[lobe-icons](https://github.com/lobehub/lobe-icons)，MIT，2.7k stars）的静态 SVG 作为五个 Agent 端的品牌图标。

## 当前在用

`lobe/` 下每个品牌保留三份：`{id}.svg`（单色，`fill="currentColor"`）、`{id}-color.svg`（官方配色）、`{id}-text.svg`（图标 + 文字）。

| 文件 | 端 | agent_id 前缀 |
| --- | --- | --- |
| `lobe/codex.svg` | Codex | `codex:` |
| `lobe/deepseek.svg` | DSH | `deepseek:` |
| `lobe/antigravity.svg` | Antigravity | `antigravity:` |
| `lobe/codebuddy.svg` | CodeBuddy | `codebuddy:` |
| `lobe/qoder.svg` | Qoder | `qoder:` |

页面实际引用的是**单色变体**，通过 CSS `mask-image` 上色：

```css
.agent-icon {
  background-color: currentColor;          /* 颜色来自父级文字色 */
  mask-image: url(/icons/lobe/codex.svg);  /* SVG 只当形状 */
  mask-size: contain;
}
```

这样图标自动跟随 pill 的 `--codex` / `--agy` 等主题色、任务表的 `--muted`、以及将来深色主题的前景色，**一份文件覆盖所有配色场景**，不需要为每个主题导一套图。

## 接入位置

| 位置 | 尺寸 | 实现 |
| --- | --- | --- |
| 左侧 Agent 卡片 | 16px | `agentIconHtml(id, "agent-icon-lg")` |
| 消息线程的收发方 pill | 14px | `agentIconHtml(id)` |
| 任务表「负责人」列 | 14px | `agentIconHtml(owner)`，颜色 `--muted` |
| 拓扑图节点 | 12px | SVG `<image href="/icons/lobe/{slug}.svg">`（SVG 内不能用 mask） |

未知前缀返回空串，不渲染图标，保持原来的纯文字外观。

## 服务端

`server.py` 新增 `/icons/**` 路由，`_serve_icon()` 用 `resolve()` + `icons_root not in file_path.parents` 拦目录穿越，只返回 `image/svg+xml`、`image/png`、`image/webp`、`image/x-icon` 四类 MIME。

## 为什么是 SVG + mask，不是 PNG

| 方案 | 五个图标总量（gzip） | 换主题色 | 高分屏 |
| --- | --- | --- | --- |
| lobe SVG（当前） | ≈ 5.7 KB | 改一行 CSS | 任意缩放 |
| 256px PNG | ≈ 82 KB | 需要重新导图 | 缩放会糊 |

在 14–16px 的实际显示尺寸下，SVG 由浏览器按设备像素比光栅化，比预先缩好的 PNG 更锐利。

## 历史素材（未删除，前端不再引用）

早期从各官网直接抓的位图/矢量，保留作对照或兜底：

- `codex.png`、`dsh.png`、`codebuddy.png`、`qoder.png` — 256×256 PNG
- `agy.svg` / `agy-nobg.svg` — Antigravity 官方 favicon 去深色模式 `<style>` 版（白底 / 透明底）
- `preview.png` — 这批旧素材的对照预览
- `raw/` — 六个未经处理的官方源文件

## 更新图标

```bash
cd icons/lobe
base="https://raw.githubusercontent.com/lobehub/lobe-icons/refs/heads/master/packages/static-svg/icons"
for id in codex deepseek antigravity codebuddy qoder; do
  for suf in "" "-color" "-text"; do
    curl -sL -o "${id}${suf}.svg" "$base/${id}${suf}.svg"
  done
done
```

全部可用 id 见 [lobehub.com/icons](https://lobehub.com/icons)，或 `toc` 元数据。
