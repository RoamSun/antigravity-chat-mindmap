import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Check, Copy, FolderOpen, History, Sparkles, X } from 'lucide-react';
import MindMapCanvas from './components/MindMapCanvas';
import OutlineView from './components/OutlineView';
import DetailDrawer, {
  type HostCapabilitiesState,
  type NodeEditPatch,
  type TurnFetchResult,
} from './components/DetailDrawer';
import Toolbar, { type AiActionType } from './components/Toolbar';
import type {
  HistoryState,
  MapResolveSource,
  MapSummary,
  MindMapDocument,
  MindMapNode,
  StatusFilter,
  TranscriptMeta,
  ViewMode,
} from './types';
import { MOCK_DOCUMENT, MOCK_TURNS } from './mockData';
import {
  buildNodeMap,
  computeFilterSets,
  deleteSubtree,
  getAncestorPath,
  isDescendant,
} from './utils/tree';
import {
  buildMarkdownOutline,
  buildPngBase64,
  buildSvgContent,
  copyMarkdownToClipboard,
  copyTextToClipboard,
  exportMarkdown,
  exportPng,
  exportSvg,
} from './utils/export';

type ConnectionState = 'connecting' | 'connected' | 'standalone';

interface ExportFileResult {
  filePath: string;
  fileName: string;
  format: 'md' | 'svg' | 'png';
}

interface ToolPayload {
  document?: MindMapDocument;
  maps?: MapSummary[];
  transcriptMeta?: TranscriptMeta;
  resolvedBy?: MapResolveSource;
  historyState?: HistoryState;
  changed?: boolean;
}

const EMPTY_HISTORY_STATE: HistoryState = {
  canUndo: false,
  canRedo: false,
  undoCount: 0,
  redoCount: 0,
};

function extractPayload(result: unknown): ToolPayload | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { structuredContent?: unknown };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as ToolPayload;
  }
  return null;
}

function extractForkConversationId(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const meta = (result as { _meta?: Record<string, unknown> })._meta;
  const agyMsg = meta?.['com.google.antigravity/message'];
  if (agyMsg && typeof agyMsg === 'object') {
    const cid = (agyMsg as { conversationId?: unknown }).conversationId;
    if (typeof cid === 'string' && cid.trim()) {
      return cid.trim();
    }
  }
  return undefined;
}

function hasNodeChanged(prev: MindMapNode, next: MindMapNode): boolean {
  return (
    prev.label !== next.label ||
    (prev.summary ?? '') !== (next.summary ?? '') ||
    prev.status !== next.status ||
    Boolean(prev.starred) !== Boolean(next.starred) ||
    Boolean(prev.locked) !== Boolean(next.locked) ||
    prev.parentId !== next.parentId
  );
}

export default function App() {
  const appRef = useRef<McpApp | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const prevDocRef = useRef<MindMapDocument | null>(null);
  const turnCacheRef = useRef<Map<string, TurnFetchResult>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const rebuildConfirmTimerRef = useRef<number | null>(null);
  const aiPendingTimerRef = useRef<number | null>(null);
  const exportNoticeTimerRef = useRef<number | null>(null);
  const aiActionPendingRef = useRef<AiActionType | null>(null);

  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [capabilities, setCapabilities] = useState<HostCapabilitiesState>({
    serverTools: false,
    message: false,
    updateModelContext: false,
    openLinks: false,
  });

  const [doc, setDoc] = useState<MindMapDocument | null>(null);
  const [maps, setMaps] = useState<MapSummary[]>([]);
  const [transcriptMeta, setTranscriptMeta] = useState<TranscriptMeta | null>(null);
  const [resolvedBy, setResolvedBy] = useState<MapResolveSource | null>(null);
  const [dismissedFallbackBanner, setDismissedFallbackBanner] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ViewMode>('canvas');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [autoEditToken, setAutoEditToken] = useState<number>(0);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [autoFollow, setAutoFollow] = useState<boolean>(true);
  const autoFollowRef = useRef<boolean>(true);
  autoFollowRef.current = autoFollow;

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [onlyStarred, setOnlyStarred] = useState<boolean>(false);
  const [pendingImageExport, setPendingImageExport] = useState<'svg' | 'png' | null>(null);

  const [newNodeIds, setNewNodeIds] = useState<Set<string>>(() => new Set());
  const [updatedNodeIds, setUpdatedNodeIds] = useState<Set<string>>(() => new Set());
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [focusTrigger, setFocusTrigger] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(false);
  const [aiActionPending, setAiActionPending] = useState<AiActionType | null>(null);
  aiActionPendingRef.current = aiActionPending;
  const [confirmRebuild, setConfirmRebuild] = useState<boolean>(false);
  const [dismissedGuideConvId, setDismissedGuideConvId] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<ExportFileResult | null>(null);
  const [historyState, setHistoryState] = useState<HistoryState>(EMPTY_HISTORY_STATE);
  const [historyBusy, setHistoryBusy] = useState<boolean>(false);
  const standaloneHistoryRef = useRef<{ past: MindMapDocument[]; future: MindMapDocument[] }>({
    past: [],
    future: [],
  });
  const [toast, setToast] = useState<string | null>(null);
  const rebuildBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!confirmRebuild) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (rebuildBtnRef.current && !rebuildBtnRef.current.contains(e.target as Node)) {
        setConfirmRebuild(false);
        if (rebuildConfirmTimerRef.current !== null) {
          window.clearTimeout(rebuildConfirmTimerRef.current);
          rebuildConfirmTimerRef.current = null;
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setConfirmRebuild(false);
        if (rebuildConfirmTimerRef.current !== null) {
          window.clearTimeout(rebuildConfirmTimerRef.current);
          rebuildConfirmTimerRef.current = null;
        }
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [confirmRebuild]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const applyIncomingDocument = useCallback((incoming: MindMapDocument) => {
    const prev = prevDocRef.current;
    prevDocRef.current = incoming;
    setDoc(incoming);

    // 新会话或非增量版本不触发脉冲差异对比
    if (!prev || prev.conversationId !== incoming.conversationId) {
      setNewNodeIds(new Set());
      setUpdatedNodeIds(new Set());
      setSelectedNodeId(null);
      setCollapsedIds(new Set());
      setConfirmRebuild(false);
      setSearchQuery('');
      setStatusFilter('all');
      setOnlyStarred(false);
      return;
    }

    if (prev.version === incoming.version) {
      return;
    }

    const prevMap = buildNodeMap(prev.nodes);
    const added = new Set<string>();
    const changed = new Set<string>();
    let latestTarget: string | null = null;

    for (const n of incoming.nodes) {
      const old = prevMap.get(n.id);
      if (!old) {
        added.add(n.id);
        latestTarget = n.id;
      } else if (hasNodeChanged(old, n)) {
        changed.add(n.id);
        if (!latestTarget) {
          latestTarget = n.id;
        }
      }
    }

    if (added.size > 0 || changed.size > 0) {
      setNewNodeIds(added);
      setUpdatedNodeIds(changed);

      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setNewNodeIds(new Set());
        setUpdatedNodeIds(new Set());
        highlightTimerRef.current = null;
      }, 12000);

      if (latestTarget) {
        // 确保目标节点的祖先节点处于展开状态
        const ancestors = getAncestorPath(incoming.nodes, latestTarget);
        setCollapsedIds((prevCollapsed) => {
          let dirty = false;
          const next = new Set(prevCollapsed);
          for (const anc of ancestors) {
            if (anc.id !== latestTarget && next.delete(anc.id)) {
              dirty = true;
            }
          }
          return dirty ? next : prevCollapsed;
        });

        if (autoFollowRef.current) {
          setFocusNodeId(latestTarget);
          setFocusTrigger((c) => c + 1);
        }
      }
    }
  }, []);

  const applyHostContext = useCallback((ctx: ReturnType<McpApp['getHostContext']>) => {
    if (!ctx) return;
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const mcpApp = new McpApp({ name: 'chat-mindmap', version: '1.0.0' }, {});
    appRef.current = mcpApp;

    // 必须先注册所有事件处理器，再调用 connect()，防止漏掉宿主初始推送
    mcpApp.ontoolinput = () => {
      // 工具开始执行时预留钩子
    };

    mcpApp.ontoolresult = (result) => {
      if (disposed) return;
      const payload = extractPayload(result);
      if (payload?.transcriptMeta) {
        setTranscriptMeta(payload.transcriptMeta);
      }
      if (payload?.historyState) {
        setHistoryState(payload.historyState);
      }
      if (payload?.resolvedBy) {
        setResolvedBy(payload.resolvedBy);
        if (payload.resolvedBy === 'explicit') {
          setDismissedFallbackBanner(false);
        }
      }
      if (payload?.document) {
        applyIncomingDocument(payload.document);
        if (aiActionPendingRef.current) {
          setAiActionPending(null);
          if (aiPendingTimerRef.current !== null) {
            window.clearTimeout(aiPendingTimerRef.current);
            aiPendingTimerRef.current = null;
          }
          showToast('思维导图已同步更新');
        }
      }
      if (payload?.maps) {
        setMaps(payload.maps);
      }
    };

    mcpApp.onhostcontextchanged = (ctx) => {
      if (disposed) return;
      applyHostContext(ctx);
    };

    const isEmbedded = window.self !== window.top;
    if (!isEmbedded) {
      // 本地 `npm run dev:web` 独立浏览器预览模式
      setConnState('standalone');
      applyIncomingDocument(MOCK_DOCUMENT);
      setMaps([
        {
          conversationId: MOCK_DOCUMENT.conversationId,
          title: MOCK_DOCUMENT.title,
          updatedAt: MOCK_DOCUMENT.updatedAt,
          nodeCount: MOCK_DOCUMENT.nodes.length,
        },
      ]);
      setTranscriptMeta({
        transcriptFound: true,
        totalTurns: Object.keys(MOCK_TURNS).length,
      });
      return () => {
        disposed = true;
      };
    }

    (async () => {
      try {
        await mcpApp.connect();
        if (disposed) return;

        applyHostContext(mcpApp.getHostContext());

        const caps = mcpApp.getHostCapabilities();
        setCapabilities({
          serverTools: Boolean(caps?.serverTools),
          message: Boolean(caps?.message),
          updateModelContext: Boolean(caps?.updateModelContext),
          openLinks: Boolean(caps?.openLinks),
        });
        setConnState('connected');
      } catch (err) {
        if (disposed) return;
        setConnState('standalone');
        showToast(`宿主连接失败，已切至本地预览：${err instanceof Error ? err.message : String(err)}`);
        applyIncomingDocument(MOCK_DOCUMENT);
      }
    })();

    return () => {
      disposed = true;
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (rebuildConfirmTimerRef.current !== null) window.clearTimeout(rebuildConfirmTimerRef.current);
      if (aiPendingTimerRef.current !== null) window.clearTimeout(aiPendingTimerRef.current);
      if (exportNoticeTimerRef.current !== null) window.clearTimeout(exportNoticeTimerRef.current);
    };
  }, [applyHostContext, applyIncomingDocument, showToast]);

  const loadMapById = useCallback(
    async (targetConversationId?: string) => {
      const mcpApp = appRef.current;
      if (!mcpApp || !capabilities.serverTools) return;
      setLoading(true);
      try {
        const result = await mcpApp.callServerTool({
          name: 'app_get_map',
          arguments: targetConversationId ? { conversationId: targetConversationId } : {},
        });
        const payload = extractPayload(result);
        if (payload?.transcriptMeta) {
          setTranscriptMeta(payload.transcriptMeta);
        }
        if (payload?.historyState) {
          setHistoryState(payload.historyState);
        }
        if (payload?.resolvedBy) {
          setResolvedBy(payload.resolvedBy);
          if (payload.resolvedBy === 'explicit') {
            setDismissedFallbackBanner(false);
          }
        }
        if (payload?.document) {
          applyIncomingDocument(payload.document);
        }
        if (payload?.maps) {
          setMaps(payload.maps);
        }
      } catch (err) {
        showToast(`同步导图失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoading(false);
      }
    },
    [capabilities.serverTools, applyIncomingDocument, showToast],
  );

  const dispatchAiPrompt = useCallback(
    async (action: AiActionType, promptText: string, toastText: string) => {
      if (rebuildConfirmTimerRef.current !== null) {
        window.clearTimeout(rebuildConfirmTimerRef.current);
        rebuildConfirmTimerRef.current = null;
      }
      setConfirmRebuild(false);

      if (connState === 'standalone') {
        showToast(`本地预览：${toastText}`);
        return;
      }
      if (!appRef.current || !capabilities.message) {
        showToast('当前宿主不支持向对话发送消息');
        return;
      }
      if (aiActionPendingRef.current) {
        return;
      }

      setAiActionPending(action);
      if (aiPendingTimerRef.current !== null) {
        window.clearTimeout(aiPendingTimerRef.current);
      }
      aiPendingTimerRef.current = window.setTimeout(() => {
        setAiActionPending(null);
        aiPendingTimerRef.current = null;
      }, 45000);

      try {
        const sendRes = await appRef.current.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: promptText }],
        } as Parameters<McpApp['sendMessage']>[0]);

        if (sendRes?.isError) {
          setAiActionPending(null);
          if (aiPendingTimerRef.current !== null) {
            window.clearTimeout(aiPendingTimerRef.current);
            aiPendingTimerRef.current = null;
          }
          showToast('指令发送被宿主拒绝');
          return;
        }
        showToast(toastText);
      } catch (err) {
        setAiActionPending(null);
        if (aiPendingTimerRef.current !== null) {
          window.clearTimeout(aiPendingTimerRef.current);
          aiPendingTimerRef.current = null;
        }
        showToast(`发送指令失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [connState, capabilities.message, showToast],
  );

  const handleSyncClick = useCallback(() => {
    const prompt =
      '请结合你当前所在对话的上下文，检查尚未写入思维导图的新话题、关键结论、待解决问题或遗漏轮次，严格使用你当前对话自身的 Conversation ID（从系统上下文获取，不要使用侧边栏可能展示的其他历史会话 ID）调用 update_mindmap 执行增量补充与状态更新（标题 ≤12 字、摘要 ≤50 字、准确填写 turnRefs，不要覆盖我手动修改或锁定的节点）。';
    void dispatchAiPrompt('sync', prompt, '已向当前对话发送增量同步指令');
  }, [dispatchAiPrompt]);

  const handleRebuildClick = useCallback(() => {
    if (aiActionPendingRef.current) return;
    if (!confirmRebuild) {
      setConfirmRebuild(true);
      if (rebuildConfirmTimerRef.current !== null) {
        window.clearTimeout(rebuildConfirmTimerRef.current);
      }
      rebuildConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmRebuild(false);
        rebuildConfirmTimerRef.current = null;
      }, 4000);
      return;
    }

    const prompt =
      '请梳理你当前所在对话的全部核心脉络，按语义主题重新归纳为 3–4 层清晰结构（同级超过 6 个子节点请抽象分组），严格使用你当前对话自身的 Conversation ID（从系统上下文获取，不要使用侧边栏可能展示的其他历史会话 ID）调用 rebuild_mindmap 执行全量重整。要求标题 ≤12 字、摘要 ≤50 字、准确填写 turnRefs，并尽量保留原有关键节点 ID 以维护分叉记录与用户手改内容。';
    void dispatchAiPrompt('rebuild', prompt, '已发送全量重整指令，等待 AI 重新梳理');
  }, [confirmRebuild, dispatchAiPrompt]);

  const handleBackfillClick = useCallback(() => {
    const isCurrentEmptyWithTurns =
      Boolean(doc && doc.nodes.length <= 1) &&
      resolvedBy !== 'fallback' &&
      Boolean(transcriptMeta && transcriptMeta.totalTurns > 0);
    const turnsPrefix = isCurrentEmptyWithTurns
      ? `当前对话已有 ${transcriptMeta?.totalTurns ?? 0} 轮历史记录但思维导图尚未生成，`
      : '';
    const prompt = `${turnsPrefix}请回溯你当前所在对话的全部历史消息（如有需要可结合本会话的 transcript 日志），按语义主题归纳为 3–4 层清晰结构，严格使用你当前对话自身的 Conversation ID（从系统上下文获取，不要沿用侧边栏当前展示的历史会话 ID）调用 rebuild_mindmap 一次性生成本对话的思维导图（标题 ≤12 字、摘要 ≤50 字、为每个节点标注准确的 1-based turnRefs）。`;
    void dispatchAiPrompt('backfill', prompt, '已发送历史回溯补图指令');
  }, [doc, resolvedBy, transcriptMeta, dispatchAiPrompt]);

  const persistDocument = useCallback(
    async (nextDoc: MindMapDocument, successToast?: string) => {
      const prevSnapshot = prevDocRef.current;
      prevDocRef.current = nextDoc;
      setDoc(nextDoc);

      if (connState === 'standalone' || !appRef.current || !capabilities.serverTools) {
        if (prevSnapshot) {
          const st = standaloneHistoryRef.current;
          st.past.push(prevSnapshot);
          if (st.past.length > 25) {
            st.past = st.past.slice(-25);
          }
          st.future = [];
          setHistoryState({
            canUndo: st.past.length > 0,
            canRedo: false,
            undoCount: st.past.length,
            redoCount: 0,
          });
        }
        if (successToast) showToast(successToast);
        return;
      }

      try {
        const res = await appRef.current.callServerTool({
          name: 'app_save_map',
          arguments: { document: nextDoc },
        });
        const payload = extractPayload(res);
        if (payload?.document) {
          prevDocRef.current = payload.document;
          setDoc(payload.document);
        }
        if (payload?.maps) {
          setMaps(payload.maps);
        }
        if (payload?.historyState) {
          setHistoryState(payload.historyState);
        }
        if (successToast) {
          showToast(successToast);
        }
      } catch (err) {
        if (prevSnapshot) {
          prevDocRef.current = prevSnapshot;
          setDoc(prevSnapshot);
        }
        showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [connState, capabilities.serverTools, showToast],
  );

  const handleUpdateNode = useCallback(
    async (nodeId: string, patch: NodeEditPatch) => {
      if (!doc) return;
      if (patch.parentId && nodeId !== 'root') {
        if (patch.parentId === nodeId || isDescendant(doc.nodes, patch.parentId, nodeId)) {
          showToast('不能将节点移动到自身或子节点下');
          return;
        }
      }
      const now = new Date().toISOString();
      const updatedNodes = doc.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        return {
          ...n,
          label: patch.label !== undefined ? patch.label.trim() || n.label : n.label,
          summary: patch.summary !== undefined ? patch.summary : n.summary,
          status: patch.status !== undefined ? patch.status : n.status,
          parentId:
            n.id === 'root'
              ? null
              : patch.parentId !== undefined
                ? patch.parentId
                : n.parentId,
          starred: patch.starred !== undefined ? patch.starred : n.starred,
          locked: patch.locked !== undefined ? patch.locked : n.locked,
          editedBy: 'user' as const,
          updatedAt: now,
        };
      });
      const rootNode = updatedNodes.find((n) => n.id === 'root');
      const nextDoc: MindMapDocument = {
        ...doc,
        title: rootNode ? rootNode.label : doc.title,
        version: doc.version + 1,
        updatedAt: now,
        nodes: updatedNodes,
      };
      await persistDocument(nextDoc, '已保存节点修改');
    },
    [doc, persistDocument, showToast],
  );

  const handleAddNode = useCallback(
    async (explicitParentId?: string) => {
      if (!doc) return;
      const parentId =
        explicitParentId ??
        (selectedNodeId && doc.nodes.some((n) => n.id === selectedNodeId)
          ? selectedNodeId
          : 'root');
      const now = new Date().toISOString();
      const newId = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
      const newNode: MindMapNode = {
        id: newId,
        parentId,
        label: '新主题节点',
        summary: '',
        status: 'question',
        starred: false,
        editedBy: 'user',
        turnRefs: [],
        createdAt: now,
        updatedAt: now,
      };
      const nextDoc: MindMapDocument = {
        ...doc,
        version: doc.version + 1,
        updatedAt: now,
        nodes: [...doc.nodes, newNode],
      };

      // 确保新增节点的父级处于展开状态
      setCollapsedIds((prev) => {
        if (!prev.has(parentId)) return prev;
        const next = new Set(prev);
        next.delete(parentId);
        return next;
      });
      setSelectedNodeId(newId);
      setAutoEditToken((t) => t + 1);
      await persistDocument(nextDoc, '已新增子节点');
    },
    [doc, selectedNodeId, persistDocument],
  );

  const handleDeleteNode = useCallback(
    async (nodeId: string) => {
      if (!doc || nodeId === 'root') return;
      const target = doc.nodes.find((n) => n.id === nodeId);
      const fallbackParent = target?.parentId ?? null;
      const remaining = deleteSubtree(doc.nodes, nodeId);
      const now = new Date().toISOString();
      const nextDoc: MindMapDocument = {
        ...doc,
        version: doc.version + 1,
        updatedAt: now,
        nodes: remaining,
      };
      setSelectedNodeId(fallbackParent);
      await persistDocument(nextDoc, '已删除节点及子节点');
    },
    [doc, persistDocument],
  );

  const handleReparentNode = useCallback(
    async (nodeId: string, newParentId: string) => {
      if (!doc || nodeId === 'root') return;
      const node = doc.nodes.find((n) => n.id === nodeId);
      if (!node || node.parentId === newParentId) return;
      if (nodeId === newParentId || isDescendant(doc.nodes, newParentId, nodeId)) {
        showToast('不能移动到自身或子孙节点下');
        return;
      }
      const now = new Date().toISOString();
      const updatedNodes = doc.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              parentId: newParentId,
              editedBy: 'user' as const,
              updatedAt: now,
            }
          : n,
      );
      const nextDoc: MindMapDocument = {
        ...doc,
        version: doc.version + 1,
        updatedAt: now,
        nodes: updatedNodes,
      };
      setCollapsedIds((prev) => {
        if (!prev.has(newParentId)) return prev;
        const next = new Set(prev);
        next.delete(newParentId);
        return next;
      });
      await persistDocument(nextDoc, '已调整节点归属层级');
    },
    [doc, persistDocument, showToast],
  );

  const handleEditNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
    setAutoEditToken((t) => t + 1);
  }, []);

  const handleHistoryNavigate = useCallback(
    async (action: 'undo' | 'redo') => {
      if (!doc || historyBusy) return;

      if (connState === 'standalone' || !appRef.current || !capabilities.serverTools) {
        const st = standaloneHistoryRef.current;
        const target = action === 'undo' ? st.past.pop() : st.future.pop();
        if (!target) {
          showToast(action === 'undo' ? '暂无可撤销的改动' : '暂无可重做的改动');
          return;
        }
        if (action === 'undo') {
          st.future.push(doc);
        } else {
          st.past.push(doc);
        }
        const restored = { ...target, version: Math.max(doc.version, target.version) + 1 };
        prevDocRef.current = restored;
        setDoc(restored);
        if (selectedNodeId && !restored.nodes.some((n) => n.id === selectedNodeId)) {
          setSelectedNodeId(null);
        }
        setHistoryState({
          canUndo: st.past.length > 0,
          canRedo: st.future.length > 0,
          undoCount: st.past.length,
          redoCount: st.future.length,
        });
        showToast(action === 'undo' ? '已返回前一步' : '已返回后一步');
        return;
      }

      setHistoryBusy(true);
      try {
        const res = await appRef.current.callServerTool({
          name: 'app_history_navigate',
          arguments: {
            conversationId: doc.conversationId,
            action,
          },
        });
        const payload = extractPayload(res);
        if (payload?.document) {
          prevDocRef.current = payload.document;
          setDoc(payload.document);
          if (
            selectedNodeId &&
            !payload.document.nodes.some((n) => n.id === selectedNodeId)
          ) {
            setSelectedNodeId(null);
          }
        }
        if (payload?.maps) {
          setMaps(payload.maps);
        }
        if (payload?.historyState) {
          setHistoryState(payload.historyState);
        }
        if (payload?.changed === false) {
          showToast(action === 'undo' ? '暂无可撤销的改动' : '暂无可重做的改动');
        } else {
          showToast(action === 'undo' ? '已返回前一步' : '已返回后一步');
        }
      } catch (err) {
        showToast(
          `${action === 'undo' ? '撤销' : '重做'}失败：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      } finally {
        setHistoryBusy(false);
      }
    },
    [doc, historyBusy, connState, capabilities.serverTools, selectedNodeId, showToast],
  );

  // 全局撤销/重做快捷键（在输入框内输入时不拦截）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (historyState.canUndo) {
          e.preventDefault();
          void handleHistoryNavigate('undo');
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (historyState.canRedo) {
          e.preventDefault();
          void handleHistoryNavigate('redo');
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [historyState.canUndo, historyState.canRedo, handleHistoryNavigate]);

  const handleResetFilters = useCallback(() => {
    setSearchQuery('');
    setStatusFilter('all');
    setOnlyStarred(false);
  }, []);

  const showExportNotice = useCallback((info: ExportFileResult) => {
    setExportResult(info);
    if (exportNoticeTimerRef.current !== null) {
      window.clearTimeout(exportNoticeTimerRef.current);
    }
    exportNoticeTimerRef.current = window.setTimeout(() => {
      setExportResult(null);
      exportNoticeTimerRef.current = null;
    }, 12000);
  }, []);

  const exportFileViaServer = useCallback(
    async (format: 'md' | 'svg' | 'png', content: string): Promise<boolean> => {
      if (!doc || !appRef.current) return false;
      try {
        const res = await appRef.current.callServerTool({
          name: 'app_export_file',
          arguments: {
            title: doc.title,
            format,
            content,
          },
        });
        const sc = (res as { structuredContent?: unknown })?.structuredContent as
          | Partial<ExportFileResult>
          | undefined;
        if (!sc?.filePath) {
          showToast('导出失败：服务端未返回保存路径');
          return false;
        }
        showExportNotice({
          filePath: sc.filePath,
          fileName: sc.fileName ?? '',
          format,
        });
        showToast(`已导出至 ${sc.fileName || sc.filePath}`);
        return true;
      } catch (err) {
        showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    [doc, showExportNotice, showToast],
  );

  const handleOpenExportedFile = useCallback(
    async (filePath: string) => {
      if (!appRef.current || connState === 'standalone') return;
      const normalized = filePath.replace(/\\/g, '/');
      const uri = normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
      try {
        const res = await appRef.current.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          } as unknown as Parameters<McpApp['request']>[0],
          ResultSchema,
        );
        if ((res as { isError?: boolean })?.isError) {
          showToast('宿主未能打开预览，可点击复制路径在本地打开');
        }
      } catch {
        showToast('当前视图不支持直接打开，可点击复制路径在本地打开');
      }
    },
    [connState, showToast],
  );

  const handleExportMarkdown = useCallback(async () => {
    if (!doc) return;
    if (connState !== 'standalone' && capabilities.serverTools && appRef.current) {
      const md = buildMarkdownOutline(doc);
      await exportFileViaServer('md', md);
      return;
    }
    exportMarkdown(doc);
    showToast('已导出 Markdown 文件');
  }, [doc, connState, capabilities.serverTools, exportFileViaServer, showToast]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!doc) return;
    const ok = await copyMarkdownToClipboard(doc);
    showToast(ok ? '已复制 Markdown 大纲到剪贴板' : '复制失败，请使用导出 .md 文件');
  }, [doc, showToast]);

  const handleExportSvg = useCallback(async () => {
    if (!doc) return;
    if (viewMode !== 'canvas') {
      setViewMode('canvas');
      setPendingImageExport('svg');
      return;
    }
    if (connState !== 'standalone' && capabilities.serverTools && appRef.current) {
      const svgText = buildSvgContent(svgRef.current);
      if (!svgText) {
        showToast('当前画布未就绪，导出失败');
        return;
      }
      await exportFileViaServer('svg', svgText);
      return;
    }
    const ok = exportSvg(svgRef.current, doc.title);
    showToast(ok ? '已导出 SVG 矢量图' : '当前画布未就绪，导出失败');
  }, [doc, viewMode, connState, capabilities.serverTools, exportFileViaServer, showToast]);

  const handleExportPng = useCallback(async () => {
    if (!doc) return;
    if (viewMode !== 'canvas') {
      setViewMode('canvas');
      setPendingImageExport('png');
      return;
    }
    if (connState !== 'standalone' && capabilities.serverTools && appRef.current) {
      const pngBase64 = await buildPngBase64(svgRef.current);
      if (!pngBase64) {
        showToast('导出 PNG 失败');
        return;
      }
      await exportFileViaServer('png', pngBase64);
      return;
    }
    const ok = await exportPng(svgRef.current, doc.title);
    showToast(ok ? '已导出 PNG 高清图' : '导出 PNG 失败');
  }, [doc, viewMode, connState, capabilities.serverTools, exportFileViaServer, showToast]);

  // 大纲视图触发 SVG/PNG 导出时，等待切回画布并渲染后再执行序列化
  useEffect(() => {
    if (!pendingImageExport || viewMode !== 'canvas' || !doc) return;
    let cancelled = false;
    const raf1 = requestAnimationFrame(() => {
      requestAnimationFrame(async () => {
        if (cancelled) return;
        const format = pendingImageExport;
        setPendingImageExport(null);
        if (connState !== 'standalone' && capabilities.serverTools && appRef.current) {
          if (format === 'svg') {
            const svgText = buildSvgContent(svgRef.current);
            if (!svgText) {
              showToast('当前画布未就绪，导出失败');
              return;
            }
            await exportFileViaServer('svg', svgText);
          } else {
            const pngBase64 = await buildPngBase64(svgRef.current);
            if (!pngBase64) {
              showToast('导出 PNG 失败');
              return;
            }
            await exportFileViaServer('png', pngBase64);
          }
          return;
        }
        if (format === 'svg') {
          const ok = exportSvg(svgRef.current, doc.title);
          showToast(ok ? '已导出 SVG 矢量图' : '当前画布未就绪，导出失败');
        } else {
          const ok = await exportPng(svgRef.current, doc.title);
          showToast(ok ? '已导出 PNG 高清图' : '导出 PNG 失败');
        }
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
    };
  }, [
    pendingImageExport,
    viewMode,
    doc,
    connState,
    capabilities.serverTools,
    exportFileViaServer,
    showToast,
  ]);

  const handleToggleCollapse = useCallback((nodeId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) {
        next.delete(nodeId);
      } else {
        next.add(nodeId);
      }
      return next;
    });
  }, []);

  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId);
  }, []);

  const handleFetchTurnDetails = useCallback(
    async (conversationId: string, turnRefs: number[]): Promise<TurnFetchResult> => {
      const sorted = Array.from(new Set(turnRefs)).sort((a, b) => a - b);
      const cacheKey = `${conversationId}:${sorted.join(',')}`;
      const cached = turnCacheRef.current.get(cacheKey);
      if (cached) {
        return cached;
      }

      if (connState === 'standalone' || !capabilities.serverTools || !appRef.current) {
        const turns = sorted
          .map((idx) => MOCK_TURNS[idx])
          .filter((t): t is NonNullable<typeof t> => Boolean(t));
        const mockRes: TurnFetchResult = {
          turns,
          totalTurns: Object.keys(MOCK_TURNS).length,
          transcriptFound: true,
        };
        turnCacheRef.current.set(cacheKey, mockRes);
        return mockRes;
      }

      const raw = await appRef.current.callServerTool({
        name: 'app_get_turn_detail',
        arguments: {
          conversationId,
          turnRefs: sorted,
        },
      });
      const sc = (raw as { structuredContent?: unknown })?.structuredContent as
        | Partial<TurnFetchResult>
        | undefined;
      const parsed: TurnFetchResult = {
        turns: Array.isArray(sc?.turns) ? sc.turns : [],
        totalTurns: typeof sc?.totalTurns === 'number' ? sc.totalTurns : 0,
        transcriptFound: Boolean(sc?.transcriptFound),
      };
      turnCacheRef.current.set(cacheKey, parsed);
      return parsed;
    },
    [connState, capabilities.serverTools],
  );

  const handleCiteContext = useCallback(
    async (text: string) => {
      if (connState === 'standalone' || !appRef.current || !capabilities.updateModelContext) {
        showToast('本地预览模式：已模拟挂载上下文胶囊');
        return;
      }
      try {
        await appRef.current.updateModelContext({
          content: [{ type: 'text', text }],
        });
        showToast('已挂载到下一条消息上下文');
      } catch (err) {
        showToast(`引用续聊失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [connState, capabilities.updateModelContext, showToast],
  );

  const handleForkConversation = useCallback(
    async (node: MindMapNode, promptText: string, forkTitle: string) => {
      if (!doc) return;

      if (connState === 'standalone' || !appRef.current || !capabilities.message) {
        const mockForkId = `fork-${Date.now().toString(36)}`;
        const updatedNodes = doc.nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                forkedConversations: [
                  ...(n.forkedConversations ?? []),
                  {
                    conversationId: mockForkId,
                    title: forkTitle,
                    createdAt: new Date().toISOString(),
                  },
                ],
              }
            : n,
        );
        const nextDoc = { ...doc, version: doc.version + 1, nodes: updatedNodes };
        prevDocRef.current = nextDoc;
        setDoc(nextDoc);
        showToast('本地预览：已模拟分叉新对话并记录到节点');
        return;
      }

      try {
        const sendRes = await appRef.current.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: promptText }],
          _meta: {
            'com.google.antigravity/message': {
              target: 'new',
            },
          },
        } as Parameters<McpApp['sendMessage']>[0]);

        if (sendRes?.isError) {
          showToast('分叉新对话被宿主拒绝');
          return;
        }

        const forkedConvId =
          extractForkConversationId(sendRes) ?? `fork-${Date.now().toString(36)}`;

        const recordRes = await appRef.current.callServerTool({
          name: 'app_record_fork',
          arguments: {
            conversationId: doc.conversationId,
            nodeId: node.id,
            fork: {
              conversationId: forkedConvId,
              title: forkTitle,
              createdAt: new Date().toISOString(),
            },
          },
        });

        const payload = extractPayload(recordRes);
        if (payload?.document) {
          prevDocRef.current = payload.document;
          setDoc(payload.document);
        }
        if (payload?.maps) {
          setMaps(payload.maps);
        }
        if (payload?.historyState) {
          setHistoryState(payload.historyState);
        }
        showToast('已创建分叉新对话并记录到节点');
      } catch (err) {
        showToast(`分叉失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [doc, connState, capabilities.message, showToast],
  );

  const handleOpenLink = useCallback(
    (url: string) => {
      if (connState === 'standalone') {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
      }
      if (capabilities.openLinks && appRef.current) {
        appRef.current.openLink({ url }).catch((err) => {
          showToast(`打开链接失败：${err instanceof Error ? err.message : String(err)}`);
        });
      }
    },
    [connState, capabilities.openLinks, showToast],
  );

  const selectedNode = useMemo(() => {
    if (!doc || !selectedNodeId) return null;
    return doc.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [doc, selectedNodeId]);

  const mapOptions = useMemo(() => {
    if (!doc) return maps;
    if (maps.some((m) => m.conversationId === doc.conversationId)) {
      return maps;
    }
    return [
      {
        conversationId: doc.conversationId,
        title: doc.title,
        updatedAt: doc.updatedAt,
        nodeCount: doc.nodes.length,
      },
      ...maps,
    ];
  }, [doc, maps]);

  const filterState = useMemo(
    () =>
      computeFilterSets(
        doc?.nodes ?? [],
        searchQuery,
        statusFilter,
        onlyStarred,
      ),
    [doc?.nodes, searchQuery, statusFilter, onlyStarred],
  );

  const isMapEmpty = Boolean(doc && doc.nodes.length <= 1);
  const canSendAiMessage = connState === 'standalone' || capabilities.message;
  const aiBusy = Boolean(aiActionPending);

  return (
    <div className="app-shell">
      {toast && <div className="toast">{toast}</div>}

      {/* 顶部工具栏 */}
      <Toolbar
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        autoFollow={autoFollow}
        onToggleAutoFollow={() => setAutoFollow((v) => !v)}
        loading={loading}
        onRefresh={() => void loadMapById(doc?.conversationId)}
        aiActionPending={aiActionPending}
        confirmRebuild={confirmRebuild}
        rebuildBtnRef={rebuildBtnRef}
        onSyncClick={handleSyncClick}
        onRebuildClick={handleRebuildClick}
        onBackfillClick={handleBackfillClick}
        capabilities={capabilities}
        connState={connState}
        doc={doc}
        mapOptions={mapOptions}
        onSelectMap={(cid) => void loadMapById(cid)}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        onlyStarred={onlyStarred}
        onToggleOnlyStarred={() => setOnlyStarred((v) => !v)}
        isFiltering={filterState.isFiltering}
        matchedCount={filterState.matchedIds.size}
        onResetFilters={handleResetFilters}
        onAddNode={() => void handleAddNode()}
        historyState={historyState}
        historyBusy={historyBusy}
        onUndo={() => void handleHistoryNavigate('undo')}
        onRedo={() => void handleHistoryNavigate('redo')}
        onExportMarkdown={() => void handleExportMarkdown()}
        onCopyMarkdown={() => void handleCopyMarkdown()}
        onExportSvg={() => void handleExportSvg()}
        onExportPng={() => void handleExportPng()}
      />

      {exportResult && (
        <div className="export-result-banner" role="status" aria-label="导出结果">
          <div className="export-result-main">
            <Check size={13} style={{ color: 'var(--mm-status-conclusion)', flexShrink: 0 }} />
            <span className="export-result-label">已保存：</span>
            <span className="export-result-path" title={exportResult.filePath}>
              {exportResult.filePath}
            </span>
          </div>
          <div className="fallback-banner-actions">
            <button
              type="button"
              className="export-result-btn"
              onClick={() => {
                void copyTextToClipboard(exportResult.filePath).then((ok) =>
                  showToast(ok ? '已复制导出路径' : '复制路径失败'),
                );
              }}
              title="复制完整文件路径"
            >
              <Copy size={11} />
              <span>复制</span>
            </button>
            {(exportResult.format === 'md' || exportResult.format === 'svg') &&
              connState !== 'standalone' && (
                <button
                  type="button"
                  className="export-result-btn"
                  onClick={() => void handleOpenExportedFile(exportResult.filePath)}
                  title="在侧边栏打开预览"
                >
                  <FolderOpen size={11} />
                  <span>打开</span>
                </button>
              )}
            <button
              type="button"
              className="empty-guide-close"
              onClick={() => setExportResult(null)}
              aria-label="关闭导出提示"
              title="关闭"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      {doc && !isMapEmpty && resolvedBy === 'fallback' && !dismissedFallbackBanner && (
        <div className="fallback-banner" role="region" aria-label="历史导图回溯提示">
          <div className="fallback-banner-main">
            <History size={13} style={{ color: 'var(--mm-accent)', flexShrink: 0 }} />
            <span>当前为上次浏览的历史导图，若与左侧对话不符可一键生成</span>
          </div>
          <div className="fallback-banner-actions">
            <button
              type="button"
              className="fallback-banner-btn"
              onClick={handleBackfillClick}
              disabled={aiBusy || !canSendAiMessage}
              title={
                canSendAiMessage
                  ? '让左侧当前对话的 AI 回溯整段历史并生成专属导图'
                  : '当前宿主不支持向对话发送消息'
              }
            >
              {aiActionPending === 'backfill' ? '补图中' : '回溯补图'}
            </button>
            <button
              type="button"
              className="empty-guide-close"
              onClick={() => setDismissedFallbackBanner(true)}
              aria-label="关闭提示"
              title="暂不提示"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      {/* 主视图区 */}
      <div className="main-area">
        {!doc ? (
          <div className="empty-note" style={{ marginTop: 24 }}>
            {connState === 'connecting' ? '正在连接 Antigravity 宿主...' : '等待加载当前对话思维导图...'}
          </div>
        ) : viewMode === 'canvas' ? (
          <MindMapCanvas
            svgRef={svgRef}
            conversationId={doc.conversationId}
            nodes={doc.nodes}
            selectedNodeId={selectedNodeId}
            onSelectNode={handleSelectNode}
            collapsedIds={collapsedIds}
            onToggleCollapse={handleToggleCollapse}
            newNodeIds={newNodeIds}
            updatedNodeIds={updatedNodeIds}
            focusNodeId={focusNodeId}
            focusTrigger={focusTrigger}
            isFiltering={filterState.isFiltering}
            matchedIds={filterState.matchedIds}
            visibleIds={filterState.visibleIds}
            onResetFilters={handleResetFilters}
            onEditNode={handleEditNode}
            onReparentNode={(nid, pid) => void handleReparentNode(nid, pid)}
          />
        ) : (
          <OutlineView
            nodes={doc.nodes}
            selectedNodeId={selectedNodeId}
            onSelectNode={handleSelectNode}
            collapsedIds={collapsedIds}
            onToggleCollapse={handleToggleCollapse}
            newNodeIds={newNodeIds}
            updatedNodeIds={updatedNodeIds}
            searchQuery={searchQuery}
            isFiltering={filterState.isFiltering}
            matchedIds={filterState.matchedIds}
            visibleIds={filterState.visibleIds}
            onResetFilters={handleResetFilters}
            onEditNode={handleEditNode}
            onReparentNode={(nid, pid) => void handleReparentNode(nid, pid)}
          />
        )}

        {doc && isMapEmpty && dismissedGuideConvId !== doc.conversationId && (
          transcriptMeta && transcriptMeta.totalTurns > 0 ? (
            <div className="empty-guide-card" role="region" aria-label="历史对话补图引导">
              <div className="empty-guide-header">
                <div className="empty-guide-title">
                  <History size={14} style={{ color: 'var(--mm-accent)', flexShrink: 0 }} />
                  <span>检测到历史对话记录</span>
                </div>
                <button
                  type="button"
                  className="empty-guide-close"
                  onClick={() => setDismissedGuideConvId(doc.conversationId)}
                  aria-label="收起补图引导"
                  title="暂不显示"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="empty-guide-desc">
                当前对话已有 <strong>{transcriptMeta.totalTurns}</strong> 轮记录，但思维导图尚未生成。
              </div>
              <div className="empty-guide-actions">
                <button
                  type="button"
                  className="icon-btn primary"
                  onClick={handleBackfillClick}
                  disabled={aiBusy || !canSendAiMessage}
                  title={
                    canSendAiMessage
                      ? '让 AI 回溯整段历史对话并生成初始思维导图'
                      : '当前宿主不支持向对话发送消息'
                  }
                >
                  <Sparkles size={12} className={aiActionPending === 'backfill' ? 'spin' : undefined} />
                  <span>{aiActionPending === 'backfill' ? '正在回溯补图...' : '一键回溯补图'}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setDismissedGuideConvId(doc.conversationId)}
                >
                  暂不
                </button>
              </div>
            </div>
          ) : (
            <div className="empty-fresh-banner">
              对话展开后，AI 会自动在此增量梳理核心话题与结论
            </div>
          )
        )}
      </div>

      {/* 底部节点详情抽屉 */}
      {doc && selectedNode && (
        <DetailDrawer
          node={selectedNode}
          allNodes={doc.nodes}
          conversationId={doc.conversationId}
          capabilities={capabilities}
          isStandalone={connState === 'standalone'}
          autoEditToken={autoEditToken}
          onClose={() => setSelectedNodeId(null)}
          onSelectNode={handleSelectNode}
          onFetchTurnDetails={handleFetchTurnDetails}
          onCiteContext={handleCiteContext}
          onForkConversation={handleForkConversation}
          onUpdateNode={handleUpdateNode}
          onAddChildNode={(pid) => handleAddNode(pid)}
          onDeleteNode={handleDeleteNode}
          onOpenLink={handleOpenLink}
        />
      )}
    </div>
  );
}
