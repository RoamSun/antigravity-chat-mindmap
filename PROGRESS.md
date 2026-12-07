# Chat MindMap 多会话开发进度与交接文档

本文件用于记录关键架构决策、当前代码产出和分步执行状态，便于在不同对话会话中按步骤接续开发与验收。
完整需求与设计见 [`REQUIREMENTS.md`](./REQUIREMENTS.md)。

---

## 1. 环境与关键技术决策

- **工作区目录**：项目根目录
- **插件部署目录**：`~/.gemini/config/plugins/chat-mindmap/`（通过 `scripts/deploy.mjs` 一键同步）
- **运行环境**：Windows + Node.js v26.13.1 + npm 11.20.0
- **后端打包方案**：`server/src/index.ts` 使用 `esbuild` 打包为单文件 CommonJS（`server/dist/index.cjs`），部署时无需复制 `node_modules`。
- **前端打包方案**：`web/` 使用 Vite + `vite-plugin-singlefile` 打包为单文件 `web/dist/index.html`，满足 Antigravity 默认 CSP 要求。
- **插件规则路径**：遵循 Antigravity 插件规范，规则文件位于 `plugin/rules/AGENTS.md`（无 frontmatter 纯 Markdown），而非 `rules/mindmap.md`。
- **本地对话日志格式（已实测确认）**：
  - 路径：`~/.gemini/antigravity/brain/<conversation_id>/.system_generated/logs/transcript_full.jsonl`（回退 `transcript.jsonl`）
  - JSONL 字段：`type: "USER_INPUT"` 开启新一轮（`content` 包裹在 `<USER_REQUEST>...</USER_REQUEST>` 中），后续 `type: "PLANNER_RESPONSE"` 包含模型回复文本。
- **前期预留与数据安全**：已在 `REQUIREMENTS.md` 与 `types.ts` 中预留 `schemaVersion`、`editedBy`/`locked`（防 AI 覆盖用户手改）、`fileRefs`、`sourceConversationId`、`order`、`relations`、`workspacePath`、`parentConversationId`、`tags`，并在 Step 2 规划了 `rebuild_mindmap` 前自动快照备份机制（`${PLUGIN_DATA}/history/<id>/`）。
- **MCP App 关键注意**：
  - 在前端必须先注册 `app.ontoolinput` / `app.ontoolresult` / `app.onhostcontextchanged`，再调用 `await app.connect()`。
  - 所有需要 `message` 或 `updateModelContext` 能力的按钮需先检查 `app.getHostCapabilities()`。
  - 部署到 `~/.gemini/config/plugins/chat-mindmap/` 属于工作区外写入，执行 `node scripts/deploy.mjs` 时可能需要跳过沙箱权限。

---

## 2. 当前已有文件清单（已完成产出）

> 依赖包 `server/node_modules` 和 `web/node_modules` **均已安装完成**；`server/dist/index.cjs` 与 `web/dist/index.html` **已构建完成**，并已通过 `node scripts/deploy.mjs` **部署**到 `~/.gemini/config/plugins/chat-mindmap/`。

| 模块 | 文件路径 | 当前状态 | 说明 |
| --- | --- | --- | --- |
| 文档 | `REQUIREMENTS.md` | ✅ 已完成 | 完整需求与设计文档（含规范对齐说明） |
| 文档 | `PROGRESS.md` | ✅ 已完成 | 本交接与进度追踪文档 |
| 根配置 | `package.json` | ✅ 已完成 | 定义 `build` / `build:web` / `build:server` / `dev:web` / `deploy` 脚本 |
| 部署脚本 | `scripts/deploy.mjs` | ✅ 已完成 | 将 `plugin/`、`server/dist/index.cjs`、`web/dist/index.html` 同步到插件目录 |
| 插件清单 | `plugin/plugin.json` | ✅ 已完成 | 插件名 `chat-mindmap`，含 `logo` 与 `suggestedPrompts` |
| 插件清单 | `plugin/mcp_config.json` | ✅ 已完成 | 启动 `node ${PLUGIN_ROOT}/server/dist/index.cjs --data-dir=${PLUGIN_DATA} --html-path=${PLUGIN_ROOT}/web/dist/index.html` |
| 插件资源 | `plugin/assets/logo.svg` | ✅ 已完成 | 128×128 矢量图标 |
| 规则文件 | `plugin/rules/AGENTS.md` | ✅ Step 4 已完成 | AI 自动增量更新、防膨胀与重整约束规则（无 frontmatter 纯 Markdown） |
| 服务端 | `server/package.json`, `tsconfig.json` | ✅ 已完成 | 依赖已安装（`@modelcontextprotocol/sdk`, `zod`, `esbuild`） |
| 服务端 | `server/src/types.ts` | ✅ Step 4 已更新 | 核心数据 Schema、操作类型与 `TranscriptMeta` 定义 |
| 服务端 | `server/src/store.ts` | ✅ 已完成 | `${PLUGIN_DATA}/maps/*.json` 原子读写、增量 `applyOperations`、`rebuildMap`、`recordFork` |
| 服务端 | `server/src/transcript.ts` | ✅ Step 4 已更新 | 解析 `transcript_full.jsonl` / `transcript.jsonl`、自动发现最新对话 ID 与 `getTranscriptMeta` 轮次统计 |
| 服务端 | `server/src/index.ts` | ✅ Step 4 已更新 | 已注册 `ui://chat-mindmap/app.html` 及全部 7 个 MCP Tools，返回携带 `transcriptMeta` |
| 前端配置 | `web/package.json`, `tsconfig.json`, `vite.config.ts`, `index.html` | ✅ 已完成 | 依赖已安装（React 19, `d3-hierarchy`, `lucide-react`, `@modelcontextprotocol/ext-apps`, `vite-plugin-singlefile`） |
| 前端基础 | `web/src/types.ts` | ✅ Step 4 已更新 | 前端类型、`TranscriptMeta` 与节点状态配色元数据 |
| 前端基础 | `web/src/mockData.ts` | ✅ 已完成 | `vite dev` 本地独立预览用的 Mock 导图与轮次数据 |
| 前端基础 | `web/src/utils/tree.ts` | ✅ 已完成 | 树索引、祖先路径、防循环检测、搜索与过滤集合计算、子树删除 |
| 前端基础 | `web/src/utils/export.ts` | ✅ 已完成 | Markdown / SVG / PNG（2x 高清）导出工具 |
| 前端样式 | `web/src/styles.css` | ✅ Step 4 已更新 | 适配 350–550px 侧边栏、深浅主题、二次确认警示态与回溯补图空状态卡片 |
| 前端入口 | `web/src/main.tsx`, `web/src/App.tsx` | ✅ Step 5 已完成 | 已集成双视图切换、历史导图切换器、「同步/重整」指令按钮、历史回溯引导、搜索过滤与手动编辑持久化闭环 |
| 前端组件 | `web/src/components/*.tsx` | ✅ Step 5 已完成 | 已创建 `Toolbar.tsx`、`MindMapCanvas.tsx`、`OutlineView.tsx`、`DetailDrawer.tsx`、`MarkdownText.tsx` |

---

## 3. 分步执行计划与检查清单

### Step 1：最小可运行插件骨架（状态：✅ 已完成并验收通过）
- **已完成**：
  1. 已创建 `web/src/main.tsx` 和最小可运行的 `web/src/App.tsx`（先注册 `ontoolinput` / `ontoolresult` / `onhostcontextchanged` 再 `connect()`，接入 `applyDocumentTheme` / `applyHostStyleVariables`，展示连接状态、主题变量、宿主能力与导图 JSON 摘要，并支持 `app_get_map` 手动刷新与本地 `vite dev` 预览回退）。
  2. 已执行 `npm run build`，验证 `web/dist/index.html`（692.82 kB 单文件）与 `server/dist/index.cjs`（756.5 kB 单文件）编译零报错。
  3. 已执行 `node scripts/deploy.mjs` 部署至 `~/.gemini/config/plugins/chat-mindmap/`。
- **验收标准**：
  - Antigravity 识别 `chat-mindmap` 插件；
  - 从侧边栏 `+` 菜单能打开「思维导图」面板；
  - 切换深色/浅色主题时，面板背景与文字颜色实时跟随。

### Step 2：数据持久化 + 本地对话日志解析（状态：✅ 已完成并烟雾测试通过）
- **已完成**：
  1. 增强 `server/src/store.ts`：
     - 默认写入 `schemaVersion: 1`，并在 `normalizeDocument` 中完整保留 `workspacePath`、`parentConversationId`、`tags`、`relations` 及节点扩展字段；
     - 在 `rebuildMap` 与包含 `delete` 的 `applyOperations` 前自动保存快照至 `${PLUGIN_DATA}/history/<conversation_id>/`（自动清理仅保留最近 5 份）；
     - 补齐 `locked === true` 与 `editedBy === 'user'` 的防 AI 覆盖保护（保护用户手改标题/星标/分叉记录，被 `rebuild` 遗漏的锁定节点自动重新挂载）。
  2. 对齐 `server/src/index.ts`：`mindMapNodeSchema` 与 `app_save_map` 透传全部预留扩展字段。
  3. 完善 `server/src/transcript.ts`：核对真实 `transcript_full.jsonl` / `transcript.jsonl` 格式（`USER_INPUT` 的 `<USER_REQUEST>` 与 `PLANNER_RESPONSE` 的 `content`），补充纯图片轮次的 `[上传图片]` 占位。
  4. 运行独立烟雾测试全部通过：验证 `add`/`update`/`move`（防循环检测）/`delete`、快照上限 5 份、`locked`/`editedBy` 保护、`rebuildMap` 保留分叉记录，以及本会话真实 `transcript`（12 轮）的精准解析。
  5. 已重新执行 `npm run build`（`server/dist/index.cjs` 762.8 kB）并部署至 `~/.gemini/config/plugins/chat-mindmap/`。
- **验收标准**：
  - `update_mindmap` 写入的多层节点正确落盘到 `${PLUGIN_DATA}/maps/*.json` 且侧边栏实时收到推送；
  - `app_get_turn_detail` 准确返回当前对话真实轮次的完整问答原文。

### Step 3：双视图渲染 + 核心交互闭环（状态：✅ 已完成并验收通过）
- **已完成**：
  1. 创建 `web/src/components/MindMapCanvas.tsx`：基于 `d3-hierarchy` 与原生 SVG 实现横向思维导图，支持滚轮缩放、拖拽平移、节点折叠/展开（显示隐藏子数）、一键居中适配（Fit to View）、状态色条、星标/分叉角标、新增/变更节点脉冲高亮与 `NEW` 徽标、以及自动居中聚焦到最新节点。
  2. 创建 `web/src/components/OutlineView.tsx`：适配 350–550px 窄侧边栏的紧凑垂直折叠大纲视图（含层级缩进、状态色点、两行摘要、星标、分叉数与 `NEW` 徽标）。
  3. 创建 `web/src/components/DetailDrawer.tsx` 与 `web/src/components/MarkdownText.tsx`：底部详情抽屉（支持顶部把手上下拖拽调整高度、高度展开/收起、可点击路径面包屑、摘要、延迟调用 `app_get_turn_detail` 渲染真实问答原文并接入零依赖 Markdown 排版渲染、受能力门控的「引用续聊」`app.updateModelContext` 与「分叉新对话」`app.sendMessage(target: "new")` + `app_record_fork`）。
  4. 升级 `web/src/App.tsx` 与 `web/src/styles.css`：集成双视图切换、无边框自定义主题历史导图浮层切换器（替代原生 `<select>`）、增量版本差异对比、自动跟随开关、问答原文缓存与 Toast 提示；验收期间修复了画布节点 `setPointerCapture` 点击拦截并完成构建（`web/dist/index.html` 736.88 kB）与热部署。
- **验收标准**：
  - 导图画布与大纲视图流畅切换，增量更新节点有直观视觉反馈，顶部可快速切换历史会话导图；
  - 点击节点在底部抽屉看到真实问答原文；
  - 「引用续聊」在输入框挂起上下文胶囊；
  - 「分叉新对话」在当前项目拉起新对话，且原节点显示分叉标记。

### Step 4：AI 自动更新规则联动（状态：✅ 已完成并部署）
- **已完成**：
  1. 创建 `plugin/rules/AGENTS.md`（纯 Markdown 无 frontmatter）：明确 `conversationId` 显式绑定、收尾阶段单次增量触发、短确认跳过、不打断多步工具链、旧话题归类、`12 字标题 / 50 字摘要 / 3–4 层 / 同级 ≤6 节点` 防膨胀、严禁塞入大段原文（仅传 `turnRefs`）以及保护用户修改节点与静默回复约定。
  2. 服务端轻量增强：在 `server/src/transcript.ts` 新增 `getTranscriptMeta()` 仅统计 `USER_INPUT` 轮次数；在 `server/src/index.ts` 的 `open_mindmap`、`update_mindmap`、`rebuild_mindmap`、`app_get_map` 返回的 `structuredContent` 中附带 `transcriptMeta`。
  3. 前端联动（`web/src/App.tsx`、`web/src/styles.css`、`web/src/types.ts`）：
     - 顶部工具栏「跟随」「刷新」精简为纯图标按钮，右侧并排提供「同步」（AI 增量补漏）与「重整」（带 4 秒超时与外部点击/Esc 取消的「确认重整?」二次轻确认），受 `hostCapabilities.message` 门控并带进行中防连点状态；
     - 当导图仅含根节点且检测到 `transcriptMeta.totalTurns > 0` 时，展示「检测到历史对话记录（N 轮）」空状态引导卡片与「一键回溯补图」按钮（支持「暂不」收起）；全新空白对话则展示轻量提示条。
  4. 执行全量构建与只读烟雾验证，并部署至 `~/.gemini/config/plugins/chat-mindmap/`。
- **验收标准**：
  - 多轮对话中 AI 静默增量维护导图，短确认不产生垃圾节点；
  - 回溯旧话题能自动归类到旧分支；
  - 点击「重整」二次确认后整棵树结构更清晰；
  - 历史长对话空白导图可看到「一键回溯补图」引导并一键生成初始导图。

### Step 5：搜索过滤、手动编辑与导出（状态：✅ 已完成并部署）
- **已完成**：
  1. 新建 `web/src/components/Toolbar.tsx`：集成视图切换、同步/重整、历史导图切换器、关键词搜索框、可展开状态/星标筛选栏（含命中计数与一键清空）、新增子节点入口及导出菜单（`.md` / 复制 Markdown / `.svg` / `.png` 2x 高清）。
  2. 增强 `web/src/components/MindMapCanvas.tsx` 与 `web/src/components/OutlineView.tsx`：接入 `computeFilterSets` 过滤高亮与关键词标亮、双击编辑入口、锁定角标显示，以及双视图拖拽节点更换父节点（防循环检测）。
  3. 增强 `web/src/components/DetailDrawer.tsx`：补齐内联编辑面板（标题、摘要、状态、所属父节点、锁定防覆盖开关）、一键星标切换、新增子节点与非根节点删除子树二次确认，所有手动编辑均标记 `editedBy: 'user'` 并即时调用 `app_save_map` 持久化。
  4. 完善 `web/src/utils/export.ts`：导出 SVG/PNG 时递归解析 `var(--mm-*)` CSS 变量并内联字体，确保脱离页面后仍精准还原当前主题；大纲视图导出图片时自动切换画布渲染后导出，并新增复制 Markdown 到剪贴板能力。
- **验收标准**：
  - 搜索高亮与状态/星标过滤准确；
  - 手动编辑（含拖拽换父节点、删除子树）后关闭并重开侧边栏，所有修改完整保留；
  - 导出的 `.md`、`.svg`、`.png` 文件内容完整、配色与排版清晰可正常打开。

### Step 6（扩展阶段）：工作空间级跨会话导图（状态：规划中）
- **设计原则**：不阻塞 Step 1–5 主流程；数据结构已预留 `workspacePath`、`parentConversationId`、`tags`。
- **待做内容**：
  1. 在 `store.ts` 与前端工具栏中支持 `workspacePath` 归类，增加「当前会话 / 工作空间」双视角切换与会话勾选/标签过滤。
  2. 支持在工作空间总图中跨会话搜索、筛选星标/待解决，以及按节点来源 `conversationId` 延迟加载对应历史会话原文。
  3. 按需扩展：`global` 全屏大画布入口、AI 语义融合总图（`merge_workspace_mindmap`）、工作区 Markdown 摘要同步、多选节点上下文拼装器、按状态分组的复盘清单导出（Decision / TODO Log）以及节点快捷 AI 指令菜单。
- **验收标准**：
  - 同一工作空间下的多个会话导图可一键汇总展示，也可切回单会话视图；
  - 在工作空间视图中点击不同会话的节点均可正确加载各自原文。

---

## 4. 新会话接续提示词模板

下次开新会话时，只需复制下面对应步骤的提示词即可无缝继续：

- **执行 Step 1**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md，只执行 Step 1（完成前端最小占位页、构建并部署到 Antigravity 插件目录），完成后告诉我验收步骤。`
- **执行 Step 2**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md，执行 Step 2（验证并完善 server 的持久化与 transcript.jsonl 解析逻辑），并更新 PROGRESS.md。`
- **执行 Step 3**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md，执行 Step 3（开发 MindMapCanvas、OutlineView、DetailDrawer 及引用/分叉交互），构建部署并更新 PROGRESS.md。`
- **执行 Step 4**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md，执行 Step 4（编写 plugin/rules/AGENTS.md 与一键同步/重整按钮），构建部署并更新 PROGRESS.md。`
- **执行 Step 5**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md，执行 Step 5（完善搜索过滤、手动编辑与拖拽换父节点、Markdown/SVG/PNG 导出），构建部署并更新 PROGRESS.md。`
- **执行 Step 6（扩展）**：`请阅读 PROGRESS.md 和 REQUIREMENTS.md 第 7 节，实现 Step 6（工作空间级跨会话导图聚合与双视角切换），构建部署并更新 PROGRESS.md。`
