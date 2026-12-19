import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { atomicWriteBuffer, MindMapStore } from './store.js';
import { findLatestConversationId, getTranscriptMeta, getTurnDetails } from './transcript.js';
import type { MindMapDocument, MindMapOperation } from './types.js';

const APP_URI = 'ui://chat-mindmap/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function parseArg(prefix: string): string | undefined {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

const dataDir =
  parseArg('--data-dir=') ||
  process.env.CHAT_MINDMAP_DATA_DIR ||
  path.join(os.homedir(), '.gemini', 'config', 'plugins', 'chat-mindmap', 'data');

const htmlPath =
  process.env.CHAT_MINDMAP_HTML ||
  parseArg('--html-path=') ||
  path.resolve(__dirname, '../../web/dist/index.html');

const explicitExportDir =
  parseArg('--export-dir=') || process.env.CHAT_MINDMAP_EXPORT_DIR;

function resolveExportDir(): string {
  const candidates: string[] = [];
  if (explicitExportDir) {
    candidates.push(explicitExportDir);
  } else {
    candidates.push(path.join(os.homedir(), 'Downloads', 'chat-mindmap'));
  }
  candidates.push(path.join(dataDir, 'exports'));

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      // 若指定磁盘或目录不可写，继续回退下一个候选目录
    }
  }
  throw new Error('无法创建导出目录');
}

function sanitizeExportTitle(title?: string): string {
  const cleaned = (title || '')
    .replace(/[\\/:*?"<>|\r\n]/g, '_')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 50);
  return cleaned || 'mindmap';
}

function formatTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

const store = new MindMapStore(dataDir);

type MapResolveSource = 'explicit' | 'fallback' | 'manual';

interface RequestMetaExtra {
  _meta?: Record<string, unknown>;
}

function extractMetaConversationId(extra?: RequestMetaExtra): string | undefined {
  const meta = extra?._meta;
  if (!meta) return undefined;
  const candidates = [
    meta.conversationId,
    meta['com.google.antigravity/conversationId'],
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim();
    }
  }
  return undefined;
}

function extractMetaWorkspacePath(extra?: RequestMetaExtra): string | undefined {
  const meta = extra?._meta;
  if (!meta) return undefined;
  const candidates = [
    meta.workspacePath,
    meta['com.google.antigravity/workspacePath'],
    meta.workspaceRoot,
    meta.cwd,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim();
    }
  }
  return undefined;
}

function resolveConversation(
  requestedId?: string,
  extra?: RequestMetaExtra,
  explicitSource: MapResolveSource = 'explicit',
): { convId: string; resolvedBy: MapResolveSource } {
  if (requestedId && requestedId.trim()) {
    return { convId: requestedId.trim(), resolvedBy: explicitSource };
  }
  const metaId = extractMetaConversationId(extra);
  if (metaId) {
    return { convId: metaId, resolvedBy: 'explicit' };
  }
  const lastActive = store.getLastActiveConversationId();
  if (lastActive) return { convId: lastActive, resolvedBy: 'fallback' };
  const latestFromBrain = findLatestConversationId();
  if (latestFromBrain) return { convId: latestFromBrain, resolvedBy: 'fallback' };
  return { convId: 'default', resolvedBy: 'fallback' };
}

function readAppHtml(): string {
  if (fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>Chat MindMap</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;">
  <h3>Chat MindMap 前端尚未构建</h3>
  <p>未找到打包文件：<code>${htmlPath}</code></p>
  <p>请在项目根目录运行 <code>npm run deploy</code>。</p>
</body>
</html>`;
}

function summarizeDoc(doc: MindMapDocument): string {
  return `思维导图「${doc.title}」已同步（对话 ID: ${doc.conversationId}，共 ${doc.nodes.length} 个节点，版本 v${doc.version}）。`;
}

const server = new McpServer({
  name: 'chat-mindmap',
  version: '1.0.0',
});

// Register UI Resource
server.registerResource(
  'chat-mindmap-ui',
  APP_URI,
  {
    title: 'Chat MindMap UI',
    description: 'Interactive semantic mind map side-pane app',
    mimeType: APP_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: readAppHtml(),
      },
    ],
  }),
);

const AUX_PANE_META = {
  ui: {
    resourceUri: APP_URI,
  },
  'com.google.antigravity/ui': {
    entrypoints: [{ type: 'aux_pane', title: '思维导图' }],
  },
};

const APP_ONLY_META = {
  ui: {
    visibility: ['app'],
  },
};

const nodeStatusSchema = z.enum(['question', 'conclusion', 'issue']);

const forkRecordSchema = z.object({
  conversationId: z.string(),
  title: z.string(),
  createdAt: z.string(),
});

const nodeRelationSchema = z.object({
  fromId: z.string(),
  toId: z.string(),
  label: z.string().optional(),
});

const mindMapNodeSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  label: z.string(),
  summary: z.string().optional(),
  status: nodeStatusSchema.default('question'),
  starred: z.boolean().optional(),
  order: z.number().optional(),
  editedBy: z.enum(['ai', 'user']).optional(),
  locked: z.boolean().optional(),
  turnRefs: z.array(z.number().int().positive()).optional(),
  fileRefs: z.array(z.string()).optional(),
  sourceConversationId: z.string().optional(),
  forkedConversations: z.array(forkRecordSchema).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});

const operationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add'),
    id: z.string(),
    parentId: z.string().nullable().optional(),
    label: z.string(),
    summary: z.string().optional(),
    status: nodeStatusSchema.optional(),
    starred: z.boolean().optional(),
    turnRefs: z.array(z.number().int().positive()).optional(),
  }),
  z.object({
    op: z.literal('update'),
    id: z.string(),
    label: z.string().optional(),
    summary: z.string().optional(),
    status: nodeStatusSchema.optional(),
    starred: z.boolean().optional(),
    turnRefs: z.array(z.number().int().positive()).optional(),
  }),
  z.object({
    op: z.literal('move'),
    id: z.string(),
    newParentId: z.string(),
  }),
  z.object({
    op: z.literal('delete'),
    id: z.string(),
  }),
]);

// 1. open_mindmap (model & app, aux_pane entrypoint)
server.registerTool(
  'open_mindmap',
  {
    title: '思维导图',
    description:
      '打开或刷新对话思维导图侧边栏面板，返回当前对话的思维导图数据。所有参数均可省略。',
    inputSchema: {
      conversationId: z.string().optional().describe('可选，指定对话 ID'),
      title: z.string().optional().describe('可选，初始化导图标题'),
      workspacePath: z.string().optional().describe('可选，当前所属工作空间路径'),
      parentConversationId: z.string().optional().describe('可选，分叉来源会话 ID'),
      tags: z.array(z.string()).optional().describe('可选，会话主题标签'),
    },
    _meta: AUX_PANE_META,
  },
  async ({ conversationId, title, workspacePath, parentConversationId, tags }, extra) => {
    const { convId, resolvedBy } = resolveConversation(conversationId, extra, 'explicit');
    const doc = store.getOrCreateMap(convId, title, {
      workspacePath: workspacePath ?? extractMetaWorkspacePath(extra),
      parentConversationId,
      tags,
    });
    return {
      content: [{ type: 'text', text: summarizeDoc(doc) }],
      structuredContent: {
        document: doc,
        maps: store.listMaps(),
        transcriptMeta: getTranscriptMeta(convId),
        resolvedBy,
        historyState: store.getHistoryState(convId),
      },
    };
  },
);

// 2. update_mindmap (model-only background tool; side pane polls via app_poll_sync)
server.registerTool(
  'update_mindmap',
  {
    title: '增量更新思维导图',
    description:
      '对当前对话的思维导图执行增量操作（add/update/move/delete），自动持久化并刷新侧边栏面板。',
    inputSchema: {
      conversationId: z.string().optional().describe('当前对话 ID（可从上下文获取）'),
      title: z.string().optional().describe('可选，更新导图根主题标题'),
      workspacePath: z.string().optional().describe('可选，当前所属工作空间路径'),
      parentConversationId: z.string().optional().describe('可选，分叉来源会话 ID'),
      tags: z.array(z.string()).optional().describe('可选，会话主题标签'),
      operations: z
        .array(operationSchema)
        .min(1)
        .describe('增量操作数组：支持 add / update / move / delete'),
    },
  },
  async ({ conversationId, title, workspacePath, parentConversationId, tags, operations }, extra) => {
    const { convId, resolvedBy } = resolveConversation(conversationId, extra, 'explicit');
    const doc = store.applyOperations(convId, operations as MindMapOperation[], title, {
      workspacePath: workspacePath ?? extractMetaWorkspacePath(extra),
      parentConversationId,
      tags,
    });
    return {
      content: [{ type: 'text', text: summarizeDoc(doc) }],
      structuredContent: {
        document: doc,
        maps: store.listMaps(),
        transcriptMeta: getTranscriptMeta(convId),
        resolvedBy,
        historyState: store.getHistoryState(convId),
      },
    };
  },
);

// 3. rebuild_mindmap (model-only background tool; side pane polls via app_poll_sync)
server.registerTool(
  'rebuild_mindmap',
  {
    title: '全量重整思维导图',
    description: '对整段对话重新归纳并替换整棵思维导图树，自动保留已有节点的分叉记录。',
    inputSchema: {
      conversationId: z.string().optional().describe('当前对话 ID'),
      title: z.string().describe('本次对话的总主题标题（建议 <= 12 字）'),
      workspacePath: z.string().optional().describe('可选，当前所属工作空间路径'),
      parentConversationId: z.string().optional().describe('可选，分叉来源会话 ID'),
      tags: z.array(z.string()).optional().describe('可选，会话主题标签'),
      nodes: z
        .array(
          z.object({
            id: z.string(),
            parentId: z.string().nullable(),
            label: z.string(),
            summary: z.string().optional(),
            status: nodeStatusSchema.optional(),
            starred: z.boolean().optional(),
            turnRefs: z.array(z.number().int().positive()).optional(),
          }),
        )
        .min(1)
        .describe('完整节点列表，必须包含 id 为 "root" 且 parentId 为 null 的根节点'),
    },
  },
  async ({ conversationId, title, workspacePath, parentConversationId, tags, nodes }, extra) => {
    const { convId, resolvedBy } = resolveConversation(conversationId, extra, 'explicit');
    const doc = store.rebuildMap(convId, title, nodes, {
      workspacePath: workspacePath ?? extractMetaWorkspacePath(extra),
      parentConversationId,
      tags,
    });
    return {
      content: [{ type: 'text', text: `已全量重整${summarizeDoc(doc)}` }],
      structuredContent: {
        document: doc,
        maps: store.listMaps(),
        transcriptMeta: getTranscriptMeta(convId),
        resolvedBy,
        historyState: store.getHistoryState(convId),
      },
    };
  },
);

// 4. app_get_map (app-only)
server.registerTool(
  'app_get_map',
  {
    title: 'Get MindMap Document',
    description: 'Fetch the mind map document for a conversation (app-only).',
    inputSchema: {
      conversationId: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ conversationId }, extra) => {
    const { convId, resolvedBy } = resolveConversation(conversationId, extra, 'manual');
    const doc = store.getOrCreateMap(convId);
    return {
      content: [{ type: 'text', text: summarizeDoc(doc) }],
      structuredContent: {
        document: doc,
        maps: store.listMaps(),
        transcriptMeta: getTranscriptMeta(convId),
        resolvedBy,
        historyState: store.getHistoryState(convId),
      },
    };
  },
);

// 4b. app_poll_sync (app-only lightweight background sync check)
server.registerTool(
  'app_poll_sync',
  {
    title: 'Poll MindMap Sync State',
    description: 'Lightweight sync check for background AI updates without re-fetching unchanged data (app-only).',
    inputSchema: {
      conversationId: z.string().optional(),
      knownVersion: z.number().int().optional(),
      knownUpdatedAt: z.string().optional(),
      knownLastActiveKey: z.string().optional(),
      knownMapsSignature: z.string().optional(),
      autoFollow: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({
    conversationId,
    knownVersion,
    knownUpdatedAt,
    knownLastActiveKey,
    knownMapsSignature,
    autoFollow,
  }) => {
    const maps = store.listMaps();
    const mapsSignature = maps
      .map((m) => `${m.conversationId}:${m.updatedAt}:${m.nodeCount}`)
      .join('|');
    const lastActiveId = store.getLastActiveConversationId();
    const lastActiveEntry =
      (lastActiveId ? maps.find((m) => m.conversationId === lastActiveId) : undefined) ?? maps[0];
    const lastActiveKey = lastActiveEntry
      ? `${lastActiveEntry.conversationId}:${lastActiveEntry.updatedAt}:${lastActiveEntry.nodeCount}`
      : '';

    const switchedToActive = Boolean(
      autoFollow &&
        knownLastActiveKey &&
        lastActiveKey &&
        lastActiveKey !== knownLastActiveKey &&
        lastActiveEntry &&
        lastActiveEntry.conversationId !== conversationId,
    );

    const targetConvId = switchedToActive
      ? lastActiveEntry!.conversationId
      : conversationId || lastActiveEntry?.conversationId;

    const doc = targetConvId ? store.getMap(targetConvId) : null;
    const docChanged = Boolean(
      doc &&
        (switchedToActive ||
          doc.conversationId !== conversationId ||
          doc.version !== knownVersion ||
          doc.updatedAt !== knownUpdatedAt),
    );
    const mapsChanged = Boolean(knownMapsSignature && mapsSignature !== knownMapsSignature);

    if (!docChanged && !mapsChanged) {
      return {
        content: [{ type: 'text', text: 'unchanged' }],
        structuredContent: {
          changed: false,
          lastActiveKey,
          mapsSignature,
        },
      };
    }

    return {
      content: [{ type: 'text', text: doc ? summarizeDoc(doc) : 'maps-updated' }],
      structuredContent: {
        changed: true,
        lastActiveKey,
        mapsSignature,
        maps,
        ...(docChanged && doc
          ? {
              document: doc,
              transcriptMeta: getTranscriptMeta(doc.conversationId),
              historyState: store.getHistoryState(doc.conversationId),
              ...(switchedToActive ? { resolvedBy: 'explicit' as const } : {}),
            }
          : {}),
      },
    };
  },
);

// 5. app_save_map (app-only)
server.registerTool(
  'app_save_map',
  {
    title: 'Save MindMap Document',
    description: 'Persist user edits to the mind map immediately (app-only).',
    inputSchema: {
      baseVersion: z.number().int().optional(),
      deletedNodeIds: z.array(z.string()).optional(),
      document: z.object({
        schemaVersion: z.number().int().optional(),
        conversationId: z.string(),
        title: z.string(),
        workspacePath: z.string().optional(),
        parentConversationId: z.string().optional(),
        tags: z.array(z.string()).optional(),
        version: z.number().int().optional(),
        updatedAt: z.string().optional(),
        nodes: z.array(mindMapNodeSchema),
        relations: z.array(nodeRelationSchema).optional(),
      }),
    },
    _meta: APP_ONLY_META,
  },
  async ({ baseVersion, deletedNodeIds, document }) => {
    const now = new Date().toISOString();
    const docToSave: MindMapDocument = {
      schemaVersion: document.schemaVersion,
      conversationId: document.conversationId,
      title: document.title,
      workspacePath: document.workspacePath,
      parentConversationId: document.parentConversationId,
      tags: document.tags,
      version: document.version ?? 1,
      updatedAt: document.updatedAt ?? now,
      nodes: document.nodes.map((n) => ({
        ...n,
        status: n.status ?? 'question',
        createdAt: n.createdAt ?? now,
        updatedAt: n.updatedAt ?? now,
      })),
      relations: document.relations,
    };
    const saved = store.saveMap(docToSave, {
      baseVersion,
      deletedNodeIds,
    });
    return {
      content: [{ type: 'text', text: summarizeDoc(saved) }],
      structuredContent: {
        document: saved,
        maps: store.listMaps(),
        historyState: store.getHistoryState(saved.conversationId),
      },
    };
  },
);

// 6. app_get_turn_detail (app-only)
server.registerTool(
  'app_get_turn_detail',
  {
    title: 'Get Turn Transcript Detail',
    description: 'Read local transcript.jsonl to fetch full Q&A turns for a node (app-only).',
    inputSchema: {
      conversationId: z.string().optional(),
      turnRefs: z.array(z.number().int().positive()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ conversationId, turnRefs }, extra) => {
    const { convId } = resolveConversation(conversationId, extra);
    const result = getTurnDetails(convId, turnRefs);
    return {
      content: [
        {
          type: 'text',
          text: `Loaded ${result.turns.length} turn(s) out of ${result.totalTurns} for ${convId}.`,
        },
      ],
      structuredContent: {
        conversationId: convId,
        ...result,
      },
    };
  },
);

// 7. app_record_fork (app-only)
server.registerTool(
  'app_record_fork',
  {
    title: 'Record Forked Conversation',
    description: 'Attach a forked conversation record to a mind map node (app-only).',
    inputSchema: {
      conversationId: z.string(),
      nodeId: z.string(),
      fork: forkRecordSchema,
    },
    _meta: APP_ONLY_META,
  },
  async ({ conversationId, nodeId, fork }) => {
    const saved = store.recordFork(conversationId, nodeId, fork);
    if (!saved) {
      return {
        isError: true,
        content: [{ type: 'text', text: `MindMap not found for ${conversationId}` }],
      };
    }
    return {
      content: [{ type: 'text', text: `Recorded fork ${fork.conversationId} on node ${nodeId}.` }],
      structuredContent: {
        document: saved,
        maps: store.listMaps(),
        historyState: store.getHistoryState(saved.conversationId),
      },
    };
  },
);

// 8. app_export_file (app-only)
server.registerTool(
  'app_export_file',
  {
    title: 'Export MindMap File',
    description: 'Write exported Markdown, SVG, or PNG file directly to disk (app-only).',
    inputSchema: {
      title: z.string().optional(),
      format: z.enum(['md', 'svg', 'png']),
      content: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ title, format, content }) => {
    const exportDir = resolveExportDir();
    const safeTitle = sanitizeExportTitle(title);
    const fileName = `${safeTitle}_${formatTimestamp()}.${format}`;
    const filePath = path.join(exportDir, fileName);

    let bytes = 0;
    if (format === 'png') {
      const cleaned = content.replace(/^data:image\/png;base64,/i, '');
      const buf = Buffer.from(cleaned, 'base64');
      bytes = buf.byteLength;
      atomicWriteBuffer(filePath, buf);
    } else {
      const buf = Buffer.from(content, 'utf8');
      bytes = buf.byteLength;
      atomicWriteBuffer(filePath, buf);
    }

    return {
      content: [{ type: 'text', text: `已导出文件至：${filePath}` }],
      structuredContent: {
        filePath,
        fileName,
        format,
        bytes,
      },
    };
  },
);

// 9. app_history_navigate (app-only)
server.registerTool(
  'app_history_navigate',
  {
    title: 'Undo or Redo MindMap Change',
    description: 'Navigate backward (undo) or forward (redo) in the mind map edit history (app-only).',
    inputSchema: {
      conversationId: z.string().optional(),
      action: z.enum(['undo', 'redo']),
    },
    _meta: APP_ONLY_META,
  },
  async ({ conversationId, action }, extra) => {
    const { convId } = resolveConversation(conversationId, extra, 'manual');
    const result = action === 'undo' ? store.undo(convId) : store.redo(convId);
    const actionLabel = action === 'undo' ? '返回前一步' : '返回后一步';
    return {
      content: [
        {
          type: 'text',
          text: result.changed
            ? `${actionLabel}成功，${summarizeDoc(result.document)}`
            : `暂无可${actionLabel}的历史记录。`,
        },
      ],
      structuredContent: {
        document: result.document,
        maps: store.listMaps(),
        transcriptMeta: getTranscriptMeta(convId),
        historyState: result.historyState,
        changed: result.changed,
      },
    };
  },
);

// 10. app_get_workspace_map (app-only)
server.registerTool(
  'app_get_workspace_map',
  {
    title: 'Get Workspace Aggregated MindMap',
    description:
      'Aggregate all conversation mind maps in a workspace into a unified tree without extra tokens (app-only).',
    inputSchema: {
      workspacePath: z.string().optional(),
      allWorkspaces: z.boolean().optional(),
      includedConversationIds: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      includeUncategorized: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (
    { workspacePath, allWorkspaces, includedConversationIds, tags, includeUncategorized },
    extra,
  ) => {
    const isAll = Boolean(allWorkspaces) || workspacePath === '__ALL__';
    const result = store.buildWorkspaceMap({
      workspacePath: isAll ? undefined : workspacePath ?? extractMetaWorkspacePath(extra),
      allWorkspaces: isAll,
      includedConversationIds,
      tags,
      includeUncategorized,
    });
    return {
      content: [
        {
          type: 'text',
          text: `工作空间「${result.workspaceLabel}」已聚合 ${result.includedSessions}/${result.totalSessions} 个会话。`,
        },
      ],
      structuredContent: {
        ...result,
        maps: store.listMaps(),
      },
    };
  },
);

// 11. app_assign_workspace (app-only)
server.registerTool(
  'app_assign_workspace',
  {
    title: 'Assign Conversations to Workspace',
    description: 'Assign uncategorized or selected conversations to a workspacePath (app-only).',
    inputSchema: {
      conversationIds: z.array(z.string()).min(1),
      workspacePath: z.string().min(1),
    },
    _meta: APP_ONLY_META,
  },
  async ({ conversationIds, workspacePath }) => {
    const updatedCount = store.assignWorkspace(conversationIds, workspacePath);
    return {
      content: [
        {
          type: 'text',
          text: `已将 ${updatedCount} 个会话归类到工作空间：${workspacePath}`,
        },
      ],
      structuredContent: {
        updatedCount,
        workspacePath,
        maps: store.listMaps(),
      },
    };
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('chat-mindmap MCP server fatal error:', err);
  process.exit(1);
});
