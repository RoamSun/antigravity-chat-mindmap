<p align="center">
  <img src="plugin/assets/logo.svg" width="56" alt="Chat MindMap logo" />
</p>

<h1 align="center">Chat MindMap for Antigravity</h1>

<p align="center">
  Interactive semantic mind map side-pane plugin for Antigravity conversations (MCP App).
</p>

<p align="center">
  <a href="#english">English</a> | <a href="#简体中文">简体中文</a>
</p>

---

## English

**Chat MindMap** is a native side-pane (`aux_pane`) plugin for **Antigravity** built on MCP Apps. It turns long, linear AI conversations into an interactive semantic mind map so you can grasp the big picture, jump back to exact turn transcripts, reuse context across chats, and export structured takeaways.

### Screenshots

| Mind Map Canvas (Workspace View) | Outline View | Detail Drawer & Turn Transcript |
| :---: | :---: | :---: |
| <img src="docs/images/canvas-view.jpg" width="260" alt="Mind Map Canvas View" /> | <img src="docs/images/outline-view.jpg" width="260" alt="Outline View" /> | <img src="docs/images/detail-drawer.jpg" width="260" alt="Detail Drawer and Turn Transcript" /> |

### Features

- **Dual Views**: Switch seamlessly between an interactive SVG **Mind Map Canvas** (powered by `d3-hierarchy`) and a compact **Outline View** designed for narrow side panes.
- **Background AI Maintenance & Real-Time Sync**: AI agents incrementally maintain the map in the background (`update_mindmap` / `rebuild_mindmap`) while the side pane stays updated via lightweight polling (`app_poll_sync`).
- **On-Demand Turn Transcript Viewer**: Click any node to open the detail drawer and lazily load the full original Q&A turns (`app_get_turn_detail`) with built-in Markdown rendering.
- **Context Citation & Conversation Forking**: Cite any node directly into your next message ("Cite to continue") or fork a new conversation from a node while tracking fork markers on the tree.
- **Workspace Cross-Session Aggregation**: Switch between single-session and workspace views to aggregate multiple conversations into one overview tree with session and tag filters.
- **Search, Edit & Persistent History**: Keyword search, status/star filters, inline node editing, drag-to-reparent (with cycle detection), user-edit/lock protection against AI overwrites, and persistent 25-step Undo/Redo.
- **Multi-Format Export**: Export to **Markdown (`.md`)**, **SVG (`.svg`)**, and **2x PNG (`.png`)** with live CSS theme variable resolution.
- **Theme Synchronization**: Automatically follows Antigravity light and dark themes.

### Requirements

- **Node.js** `>= 20`
- **Antigravity**

### Installation & Deployment

```bash
git clone https://github.com/RoamSun/antigravity-chat-mindmap.git
cd antigravity-chat-mindmap
npm run install:all
npm run deploy
```

`npm run deploy` builds both the single-file web bundle (`web/dist/index.html`) and the server bundle (`server/dist/index.cjs`), then syncs the plugin files into `~/.gemini/config/plugins/chat-mindmap/`.

After deploying, enable or refresh the `chat-mindmap` plugin in Antigravity and open the **MindMap** panel from the side pane.

### Interactions & Shortcuts

| Action | Shortcut / Gesture |
| --- | --- |
| Pan canvas | Two-finger trackpad scroll, drag blank canvas, `Space` + drag, or middle-mouse drag |
| Zoom canvas | Pinch gesture or `Ctrl` / `Cmd` + mouse wheel |
| Inline edit | Double-click any node |
| Reparent node | Drag a node onto another node |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Y` (or `Ctrl+Shift+Z`) |

### Configuration (Optional)

| Variable / CLI Flag | Description |
| --- | --- |
| `CHAT_MINDMAP_EXPORT_DIR` / `--export-dir=...` | Custom directory for exported `.md` / `.svg` / `.png` files (defaults to `~/Downloads/chat-mindmap/`, falling back to `${PLUGIN_DATA}/exports`). |
| `CHAT_MINDMAP_DATA_DIR` / `--data-dir=...` | Custom persistence directory for maps, snapshots, and undo/redo timelines. |

### Development & Testing

```bash
npm run typecheck   # Type-check server and web packages
npm test            # Run automated core regression tests
npm run build       # Build web and server bundles
npm run dev:web     # Start Vite dev server for UI preview
npm run deploy      # Build and deploy to Antigravity plugins directory
```

### Project Structure

```text
.
├── plugin/                 # Antigravity plugin manifest, MCP config, assets & rules
├── server/                 # MCP server (persistence, transcript parsing, sync & export)
├── web/                    # React + Vite single-file MCP App UI (canvas, outline, drawer)
├── scripts/deploy.mjs      # Sync built bundles and plugin assets to local plugin directory
├── tests/core.test.mjs     # Zero-dependency Node regression tests
├── REQUIREMENTS.md         # Product requirements and design spec
└── PROGRESS.md             # Milestone progress and architecture notes
```

### License

Released under the [MIT License](./LICENSE).

---

## 简体中文

**Chat MindMap** 是一款面向 **Antigravity** 的原生侧边栏（`aux_pane`）思维导图插件，基于 MCP Apps 构建。它能够将冗长的线性 AI 对话自动梳理为可交互的语义思维导图，帮助你一眼看清全局脉络、就地回看完整对话原文、跨对话复用上下文并导出结构化沉淀。

### 界面预览

| 思维导图画布（工作区视角） | 大纲视图 | 详情抽屉与原文回溯 |
| :---: | :---: | :---: |
| <img src="docs/images/canvas-view.jpg" width="260" alt="思维导图画布视图" /> | <img src="docs/images/outline-view.jpg" width="260" alt="大纲视图" /> | <img src="docs/images/detail-drawer.jpg" width="260" alt="详情抽屉与原文回溯" /> |

### 核心功能

- **画布 / 大纲双视图**：在基于 `d3-hierarchy` 的交互式 SVG **思维导图画布** 与适配窄侧边栏的紧凑 **大纲视图** 之间流畅切换。
- **AI 后台自动维护与实时同步**：AI 在后台静默增量维护导图（`update_mindmap` / `rebuild_mindmap`），侧边栏通过轻量轮询（`app_poll_sync`）自动保持同步。
- **原文懒加载回溯**：点击任意节点展开底部详情抽屉，按需读取真实完整问答轮次（`app_get_turn_detail`），内置 Markdown 排版渲染。
- **引用续聊与分叉新对话**：支持将节点上下文一键“引用续聊”到输入框，或从任意节点“分叉新对话”并在原节点保留分叉标记。
- **工作区跨会话聚合**：支持在“单会话 / 工作区”双视角间切换，按工作区汇总多段会话导图，并提供会话与标签筛选。
- **搜索、手动编辑与持久化撤销重做**：支持关键词搜索、状态/星标筛选、节点内联编辑、拖拽更换父级（防循环检测）、手改/锁定防 AI 覆盖保护，以及持久化 25 步 Undo/Redo。
- **多格式导出**：支持导出为 **Markdown（`.md`）**、**SVG（`.svg`）** 与 **2x PNG（`.png`）**，导出图片自动解析当前主题配色。
- **主题自动跟随**：实时适配 Antigravity 深色 / 浅色主题。

### 环境要求

- **Node.js** `>= 20`
- **Antigravity**

### 快速安装与部署

```bash
git clone https://github.com/RoamSun/antigravity-chat-mindmap.git
cd antigravity-chat-mindmap
npm run install:all
npm run deploy
```

`npm run deploy` 会分别构建单文件前端（`web/dist/index.html`）与后端（`server/dist/index.cjs`），并将插件文件同步至 `~/.gemini/config/plugins/chat-mindmap/`。

部署完成后，在 Antigravity 中启用或刷新 `chat-mindmap` 插件，即可从侧边栏打开「思维导图」面板。

### 常用交互与快捷键

| 操作 | 快捷键 / 手势 |
| --- | --- |
| 平移画布 | 双指滑动触控板、拖动空白画布、`Space` + 拖动，或鼠标中键拖动 |
| 缩放画布 | 触控板捏合，或 `Ctrl` / `Cmd` + 滚轮 |
| 内联编辑节点 | 双击节点 |
| 更换父节点 | 拖动节点到目标父节点上 |
| 撤销 / 重做 | `Ctrl+Z` / `Ctrl+Y`（或 `Ctrl+Shift+Z`） |

### 可选配置

| 环境变量 / 启动参数 | 说明 |
| --- | --- |
| `CHAT_MINDMAP_EXPORT_DIR` / `--export-dir=...` | 自定义 `.md` / `.svg` / `.png` 导出目录（默认写入 `~/Downloads/chat-mindmap/`，不可写时自动回退至 `${PLUGIN_DATA}/exports`）。 |
| `CHAT_MINDMAP_DATA_DIR` / `--data-dir=...` | 自定义导图、快照与撤销/重做历史栈的持久化目录。 |

### 开发与测试

```bash
npm run typecheck   # 执行前后端 TypeScript 类型检查
npm test            # 运行核心回归测试
npm run build       # 构建前后端单文件产物
npm run dev:web     # 启动前端 Vite 开发预览服务
npm run deploy      # 构建并同步部署到本机 Antigravity 插件目录
```

### 目录结构

```text
.
├── plugin/                 # Antigravity 插件清单、MCP 配置、图标与自动维护规则
├── server/                 # MCP 服务端（持久化、日志解析、同步轮询与文件导出）
├── web/                    # React + Vite 单文件 MCP App 前端（画布、大纲、详情抽屉）
├── scripts/deploy.mjs      # 同步构建产物与插件配置至本机插件目录
├── tests/core.test.mjs     # 零依赖 Node 回归测试
├── REQUIREMENTS.md         # 需求与设计文档
└── PROGRESS.md             # 分步开发进度与架构记录
```

### 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
