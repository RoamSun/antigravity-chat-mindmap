# Antigravity 对话思维导图插件（Chat MindMap）需求与设计文档

> **规范对齐说明**（基于 Antigravity 插件与 MCP App 官方规范核对）：
> 1. **规则文件路径**：Antigravity 插件内自动生效的规则文件需命名为 `plugin/rules/AGENTS.md`（无 frontmatter 纯 Markdown），替代原文档中的 `rules/mindmap.md`。
> 2. **当前开发工作区**：源码位于项目根目录；构建后的插件部署目标保持为 `~/.gemini/config/plugins/chat-mindmap/`。

---

## 1. 项目背景与核心目标

### 1.1 背景痛点
在与 AI 进行长上下文对话时，线性聊天流天然不适合回顾、跳读和梳理思路。当对话轮次变多、话题多次切换或回溯时，用户很难快速掌握全局脉络，也难以定位和复用之前的讨论内容。

### 1.2 产品目标
为 **Antigravity** 开发一款原生侧边栏插件（基于 MCP App `aux_pane` 入口），在对话过程中自动将线性聊天内容提炼为**可交互的语义思维导图**，帮助用户：
- **一眼看清全局**：按主题/阶段结构化展示整段对话的脉络；
- **就地回看原文**：点击节点即可查看该轮的摘要与完整问答，无需在长聊天框中反复翻找；
- **高效复用上下文**：支持一键“引用到下一条消息”或“从该节点分叉新对话”，彻底摆脱单线长上下文的束缚；
- **沉淀知识资产**：支持手动微调、状态标注、搜索过滤，以及导出为 Markdown / SVG / PNG。

---

## 2. 产品形态与平台边界

- **运行形态**：Antigravity 插件，安装目录为 `~/.gemini/config/plugins/chat-mindmap/`（源码保存在当前工作区，构建后同步至插件目录）。
- **入口方式**：通过 MCP App 的 `com.google.antigravity/ui` 声明 `aux_pane` 入口，用户点击侧边栏 `+` 按钮即可展开抽屉式面板；AI 调用更新工具时自动刷新已打开的面板。
- **平台能力边界与应对**：
  - Antigravity 侧边栏插件运行在隔离的 `ui://` iframe 中，目前**不提供**直接控制主聊天流滚动到历史消息的 API；
  - 应对方案：点击节点后通过面板内详情抽屉直接查看完整原文，并提供**「引用续聊」**（`app.updateModelContext`）与**「分叉新对话」**（`app.sendMessage` 配合 `target: "new"`）。
  - 侧边栏 iframe 关闭或重载后浏览器本地存储（`localStorage` / `IndexedDB`）会丢失，因此**所有状态必须通过 `app-only` MCP 工具即时落盘到服务端 `${PLUGIN_DATA}`**。
  - 默认 CSP 禁止外部脚本和网络请求，前端必须打包为**单个自包含 HTML 文件**（Vite + `vite-plugin-singlefile`）。

---

## 3. 核心功能需求

### 3.1 导图组织与双视图切换
- **语义主题树**：
  - 根节点为本次对话的总主题；
  - 一级分支为核心子话题或阶段；
  - 二级及以下节点为具体问答、子方案或结论；
  - 当用户在后续轮次回头追问旧话题时，新节点自动归类到对应旧分支下，而非机械按时间堆砌。
- **双视图一键切换**（适配 350px–550px 窄侧边栏）：
  - **导图画布视图（默认）**：基于 SVG 的横向思维导图，支持鼠标滚轮缩放、画布拖拽、节点折叠/展开、一键居中适配（Fit to View）；
  - **垂直大纲视图**：紧凑的可折叠树状列表，适合窄屏快速浏览与检索；
  - **增量更新反馈**：对比前后版本，对本次新增/修改的节点提供脉冲边框或 `NEW` 徽标高亮，并支持可选「自动居中到最新节点」。
- **历史导图快速切换器**：顶部标题旁提供下拉列表（基于 `listMaps()`），在用户仅浏览历史旧对话而未发新消息时，可一键切换查看对应会话的导图。

### 3.2 节点状态标记
每个节点支持以下状态类型，并通过不同颜色/小图标直观区分：
- `question`：提问 / 探索中
- `conclusion`：已定结论 / 方案拍板
- `issue`：待解决 / 踩坑 / 风险点
- `starred`（布尔属性，可与上述状态叠加）：用户或 AI 标记的重点/星标节点

### 3.3 点击节点的三合一分层交互
- **单击节点**：在侧边栏底部滑出（或展开）**节点详情抽屉**，展示：
  - 节点标题、状态标签、一句话摘要；
  - 关联轮次的**完整用户提问与 AI 回复原文**（由 Server 按需从本地 `transcript_full.jsonl` / `transcript.jsonl` 延迟加载，不占用导图 JSON 体积）。
- **详情区顶部快捷操作**：
  - **「引用续聊」**：调用 `app.updateModelContext()` 将该节点的路径摘要 + 原文片段挂载为上下文胶囊，附着到用户下一条输入消息中；
  - **「分叉新对话」**：自动打包“从根节点到当前节点的路径摘要 + 当前节点原文”，允许用户输入一句可选的新问题，调用 `app.sendMessage()`（`_meta: {"com.google.antigravity/message": {"target": "new"}}`）在当前项目下开启新对话，并在原节点上记录新对话标记。

### 3.4 智能增量更新与手动兜底
- **混合自动更新（零额外 API Key）**：
  - 插件内置 `plugin/rules/AGENTS.md`，引导当前对话的 AI 在产生实质性进展、新话题或关键结论时，顺手调用 `update_mindmap` 做极轻量的增量更新（仅传新增/变更节点，跳过“好的/继续/收到”等无实质内容的确认）。
- **手动兜底与历史补图**：
  - 面板顶部提供 **「一键同步 / 重整」** 按钮：点击后向当前对话发送整理指令，让 AI 补漏或对整棵树做一次全局语义归类；
  - **历史长对话一键补图**：当导图仅含根节点且检测到本地 `transcript` 已有历史轮次时，展示空状态引导按钮，一键触发 AI 回溯整段历史生成初始导图。

### 3.5 搜索、过滤与手动编辑
- **搜索与过滤**：
  - 顶部搜索框支持按标题、摘要关键词实时过滤并高亮匹配节点；
  - 支持一键筛选「只看星标」或按节点状态（提问 / 结论 / 待解决）过滤。
- **手动微调（即时落盘）**：
  - 双击或点击编辑按钮修改节点标题、摘要、状态与星标；
  - 支持删除多余节点；
  - 支持拖拽节点更换父节点（调整归属层级）；
  - 所有编辑操作立即调用 `app_save_map` 持久化到服务端。

### 3.6 持久化与导出
- **按对话 ID 隔离持久化**：导图数据保存在 `${PLUGIN_DATA}/maps/<conversation_id>.json`，切回历史对话时自动恢复对应导图。
- **一键导出**：
  - 导出为 **Markdown 大纲**（缩进列表 + 状态/星标标记 + 摘要）；
  - 导出为 **SVG 矢量图** 或 **PNG 图片**，便于保存到外部笔记软件。

---

## 4. 系统架构与接口设计

### 4.1 技术栈
- **MCP Server**：TypeScript (Node.js >= 20) + `@modelcontextprotocol/sdk` + `zod` + `esbuild`（打包为单文件 `server/dist/index.cjs`，部署时无需拷贝 `node_modules`）。
- **MCP App 前端**：React 19 + TypeScript + Vite + `vite-plugin-singlefile` + `@modelcontextprotocol/ext-apps` + `lucide-react`。
- **导图渲染**：D3 Hierarchy (`d3-hierarchy`) 计算树布局 + 原生 SVG 渲染。

### 4.2 核心数据 Schema

```ts
export type NodeStatus = 'question' | 'conclusion' | 'issue';

export interface NodeRelation {
  fromId: string;
  toId: string;
  label?: string;             // 预留：跨分支横向关联说明（如“依赖”“冲突”“同根因”）
}

export interface MindMapNode {
  id: string;                 // 唯一节点 ID，根节点固定为 "root"
  parentId: string | null;    // 父节点 ID，根节点为 null
  label: string;              // 精简标题（建议 ≤ 12 字）
  summary?: string;           // 一句话要点摘要（建议 ≤ 50 字）
  status: NodeStatus;         // 节点状态
  starred?: boolean;          // 是否星标
  order?: number;             // 预留：同级兄弟节点稳定排序权重
  editedBy?: 'ai' | 'user';   // 预留：最后编辑来源（用于防 AI 覆盖用户手动修改）
  locked?: boolean;           // 预留：用户锁定标记（AI 增量/重整时不覆盖）
  turnRefs?: number[];        // 关联的对话轮次索引（1-based，用于按需读取 transcript）
  fileRefs?: string[];        // 预留：关联的工作区代码文件路径（可配合 toggle-aux-pane 跳转）
  sourceConversationId?: string; // 预留：跨会话融合时记录节点原始来源会话 ID
  forkedConversations?: {     // 从该节点分叉出去的子对话记录
    conversationId: string;
    title: string;
    createdAt: string;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface MindMapDocument {
  schemaVersion: number;      // 数据结构版本号（初始为 1，用于未来无感迁移）
  conversationId: string;
  title: string;
  workspacePath?: string;     // 预留：所属工作空间路径（用于 Step 6 工作空间聚合）
  parentConversationId?: string; // 预留：若由分叉产生，记录来源会话 ID
  tags?: string[];            // 预留：会话标签（用于 Step 6 专题合集筛选）
  version: number;            // 内容编辑版本号（每次保存自增）
  updatedAt: string;
  nodes: MindMapNode[];
  relations?: NodeRelation[]; // 预留：跨分支横向关联（未来可渲染为虚线连接）
}
```

### 4.2.1 前期预留与数据安全机制
为避免后续扩展或长期使用后出现旧数据不兼容、误覆盖等问题，底层存储与 Schema 在前期即约定以下 5 项机制：
1. **数据结构版本（`schemaVersion`）**：与内容编辑计数 `version` 分离，便于未来升级 Schema 时自动迁移旧 JSON。
2. **防 AI 覆盖保护（`editedBy` / `locked`）**：用户手动编辑节点后标记 `editedBy: 'user'`，AI 执行增量更新或全量重整时默认保护用户修改过的标题、星标与分叉记录（被锁定节点不被覆盖）。
3. **破坏性操作自动快照**：执行 `rebuild_mindmap` 或删除子树前，服务端自动在 `${PLUGIN_DATA}/history/<conversation_id>/` 保留最近 3–5 份历史快照，为后续一键「撤销重整」留底。
4. **代码文件与多会话溯源（`fileRefs` / `sourceConversationId`）**：预留工作区文件路径引用（后续可调用 Antigravity `com.google.antigravity/toggle-aux-pane` 直接在侧边栏打开对应源码）及跨会话溯源 ID。
5. **排序与横向关联（`order` / `relations`）**：支持未来兄弟节点拖拽调序与跨分支虚线关联，无需推翻树结构。

### 4.3 MCP Tools 与 UI Resource 设计

| 名称 | 可见性 (`visibility`) | 入口 (`entrypoints`) | 说明 |
| --- | --- | --- | --- |
| `ui://chat-mindmap/app.html` | Resource (`text/html;profile=mcp-app`) | - | 打包后的单文件前端页面 |
| `open_mindmap` | `model` & `app` | `aux_pane` (title: `思维导图`) | 无参可调用；打开/刷新侧边栏，返回当前对话的导图 JSON |
| `update_mindmap` | `model` | `aux_pane` | AI 增量更新导图（`add` / `update` / `move` / `delete`），完成后自动刷新侧边栏 |
| `rebuild_mindmap` | `model` | `aux_pane` | AI 全量重整整棵导图树 |
| `app_get_map` | `app` | - | 前端主动拉取指定或最近活跃对话的导图 JSON |
| `app_save_map` | `app` | - | 前端手动编辑后立即落盘 |
| `app_get_turn_detail` | `app` | - | 根据 `conversationId` 和 `turnRefs` 读取本地 `transcript_full.jsonl` / `transcript.jsonl` 返回问答原文 |
| `app_record_fork` | `app` | - | 分叉新对话成功后，将返回的 `conversationId` 写入对应节点 |

---

## 5. AI 自动更新规则约束（`plugin/rules/AGENTS.md`）

1. **何时更新**：仅在产生实质性问答、新子话题、关键结论或排错节点时，在回复收尾阶段调用一次 `update_mindmap`；用户仅回复“好的 / 收到 / 继续”等短确认时**跳过更新**。
2. **不打断工具链**：执行多步代码修改、命令运行或排查任务时，不要在中间过程频繁更新导图，等阶段性结果出来后合并为一次增量更新。
3. **防膨胀约束**：
   - 节点 `label` 严格控制在 **12 个汉字以内**；
   - `summary` 控制在 **50 字以内**；
   - 树深度建议保持在 **3–4 层**；同一父节点下超过 6 个直接子节点时，自动抽象一层二级主题进行归纳。
4. **禁止塞入大段原文**：只传 `turnRefs`（轮次索引）和精简摘要，绝不把大段对话原文写入工具参数。

---

## 6. 分阶段开发里程碑

- **Step 1**：最小可运行插件骨架（`plugin.json`、`mcp_config.json`、最小 MCP Server、主题同步前端占位页、`deploy.mjs`）
- **Step 2**：数据持久化 + 本地对话日志解析（`store.ts`、`transcript.ts`、增量/全量工具、原文按需读取验证）
- **Step 3**：双视图渲染 + 核心交互闭环（`MindMapCanvas.tsx`、`OutlineView.tsx`、`DetailDrawer.tsx`、引用续聊与分叉新对话）
- **Step 4**：AI 自动更新规则联动（`plugin/rules/AGENTS.md`、一键同步 / 全量重整）
- **Step 5**：搜索过滤、手动编辑与导出（关键词高亮、状态/星标筛选、内联编辑/删除/拖拽换父节点、Markdown/SVG/PNG 导出）
- **Step 6（扩展阶段）**：工作空间级跨会话导图聚合（双视角切换、会话勾选过滤、可选 `global` 全屏入口、AI 语义融合总图与工作区 Markdown 同步）

---

## 7. 后续扩展规划（Step 6：工作空间级跨会话导图）

为保持核心 MVP（Step 1–5）轻快可控，跨会话与工作空间聚合能力作为独立扩展阶段实现；数据结构已在 `MindMapDocument` 中提前预留 `workspacePath`、`parentConversationId` 与 `tags` 字段，后续扩展无需重构：

1. **双视角切换（当前会话 ↔ 整个工作空间）**：
   - 面板顶部提供模式切换，切到工作空间视图时，Server 按 `workspacePath` 自动拼接同工作区下的多份会话导图为总树（零额外 Token 消耗）；
   - 支持跨会话全局搜索、筛选星标与待解决（`issue`）节点，点击任意节点仍可按其来源 `conversationId + turnRefs` 查看原会话完整问答。
2. **会话筛选与分叉关系可视化**：
   - 支持在工作空间视图中勾选/排除指定会话或按 `tags` 过滤，避免杂项会话造成噪音；
   - 基于 `parentConversationId` 与 `forkedConversations` 展示会话间的分叉演进脉络。
3. **可选 `global` 全屏大画布入口**：
   - 除侧边栏 `aux_pane` 外，可注册 Antigravity `global` 全屏入口，在大画布中浏览工作空间总图。
4. **进阶能力（按需选用）**：
   - **AI 语义融合总图**：打破会话边界，由 AI 将多会话中的核心结论与待解决问题按业务主题归并到独立的工作空间总图；
   - **工作区 Markdown 同步**：可选将工作空间导图摘要同步至项目内文件（如 `.mindmap/summary.md`），便于版本管理与新会话快速继承上下文；
   - **多选节点上下文拼装器**：支持 `Ctrl/Shift` 多选跨分支节点，一键「打包已选节点引用续聊」或「基于已选节点分叉新对话」；
   - **一键导出复盘清单（Decision / TODO Log）**：按 `conclusion`（已定结论）、`issue`（待解决风险/TODO）、`question`（待探索）分组导出结构化复盘 Markdown；
   - **节点快捷指令菜单**：在节点右键或详情抽屉提供「深入展开此节点」「解决此 Issue」「一键转为已定结论」等反向驱动 AI 的快捷动作。
