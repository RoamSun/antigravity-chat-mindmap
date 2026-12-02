import type { MindMapDocument, TurnDetail } from './types';

const now = new Date().toISOString();

export const MOCK_DOCUMENT: MindMapDocument = {
  conversationId: 'demo-preview',
  title: 'Chat MindMap 插件设计',
  version: 3,
  updatedAt: now,
  nodes: [
    {
      id: 'root',
      parentId: null,
      label: 'Chat MindMap 插件设计',
      summary: '基于 Antigravity MCP App 的侧边栏语义思维导图插件方案。',
      status: 'conclusion',
      starred: true,
      turnRefs: [1],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'arch',
      parentId: 'root',
      label: '架构与平台边界',
      summary: 'MCP Server + 单文件 React 前端，利用 app-only 工具落盘。',
      status: 'conclusion',
      starred: false,
      turnRefs: [1],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'csp',
      parentId: 'arch',
      label: '隔离 iframe 与 CSP',
      summary: '默认禁止外部脚本，必须用 vite-plugin-singlefile 打包。',
      status: 'conclusion',
      starred: false,
      turnRefs: [1],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'persist',
      parentId: 'arch',
      label: '服务端持久化',
      summary: '状态实时写入 ${PLUGIN_DATA}/maps/<id>.json，避免重载丢失。',
      status: 'conclusion',
      starred: true,
      turnRefs: [2],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ux',
      parentId: 'root',
      label: '核心交互设计',
      summary: '双视图切换、详情抽屉、引用续聊与分叉新对话。',
      status: 'question',
      starred: false,
      turnRefs: [2],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'cite',
      parentId: 'ux',
      label: '引用续聊',
      summary: '通过 updateModelContext 挂载路径摘要与原文片段。',
      status: 'conclusion',
      starred: false,
      turnRefs: [2],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'fork',
      parentId: 'ux',
      label: '分叉新对话',
      summary: '通过 sendMessage(target: new) 拉起子对话并在原节点记录标记。',
      status: 'issue',
      starred: true,
      turnRefs: [3],
      createdAt: now,
      updatedAt: now,
    },
  ],
};

export const MOCK_TURNS: Record<number, TurnDetail> = {
  1: {
    turnIndex: 1,
    userMessage: '我想为 Antigravity 开发一款侧边栏思维导图插件，帮我梳理一下架构和平台限制。',
    assistantMessage:
      'Antigravity 侧边栏插件通过 MCP App 的 aux_pane 入口挂载，运行在隔离的 ui:// iframe 中。前端需打包为单文件 HTML，状态通过 app-only 工具落盘到 ${PLUGIN_DATA}。',
    createdAt: now,
  },
  2: {
    turnIndex: 2,
    userMessage: '点击节点后如何回看原文并复用上下文？',
    assistantMessage:
      '点击节点在底部展开详情抽屉，延迟读取本地 transcript.jsonl 展示完整问答；顶部提供「引用续聊」和「分叉新对话」快捷按钮。',
    createdAt: now,
  },
  3: {
    turnIndex: 3,
    userMessage: '分叉新对话时需要注意什么？',
    assistantMessage:
      '需先检查 hostCapabilities.message，调用 app.sendMessage 时携带 _meta: {"com.google.antigravity/message": {"target": "new"}}，并将返回的 conversationId 写入原节点。',
    createdAt: now,
  },
};
