# Concord Brand Icon & Motion Kit

## 目录说明

- `svg/favicon.svg`：自适应深浅色浏览器标签页图标（浅色 `#0F172A` / 深色 `#FFFFFF`）
- `svg/concord-obsidian.svg`：曜石黑主图标（`#0F172A`）
- `svg/concord-black.svg` / `concord-white.svg`：纯黑与纯白反白版
- `svg/concord-square.svg` / `concord-app-icon.svg`：社交头像与圆角应用图标
- `motion/concord-logo-intro.svg`：独立动态 SVG — 汇聚入场（Huddle Intro）
- `motion/concord-logo-relay.svg`：独立动态 SVG — 接力协同（Agent Relay）
- `motion/concord-logo-loading.svg`：独立动态 SVG — 共识加载（Consensus Spinner）
- `motion/concord-motion.css`：零依赖纯 CSS 动效样式表（含顶栏悬停 `120°` 微旋转）
- `demo/concord-logo-motion.html`：浏览器打开即可预览所有动效与深浅色效果

## 快速接入（`index.html`）

```html
<!-- 1. 浏览器标签页图标 -->
<link rel="icon" type="image/svg+xml" href="/svg/favicon.svg">

<!-- 2. 引入动效样式（可选） -->
<link rel="stylesheet" href="/motion/concord-motion.css">
```

- 顶栏 Logo 直接引用 `/svg/favicon.svg` 或内联 SVG 搭配 `.concord-hover-spin`；
- Loading / 同步态可直接用 `<img src="/motion/concord-logo-loading.svg" width="28" height="28">` 或 `<img src="/motion/concord-logo-relay.svg" width="28" height="28">`。
