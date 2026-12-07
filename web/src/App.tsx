import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  Check,
  ChevronDown,
  Crosshair,
  GitBranch,
  History,
  Layers,
  ListTree,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import MindMapCanvas from './components/MindMapCanvas';
import OutlineView from './components/OutlineView';
import DetailDrawer, {
  type HostCapabilitiesState,
  type TurnFetchResult,
} from './components/DetailDrawer';
import type {
  MapResolveSource,
  MapSummary,
  MindMapDocument,
  MindMapNode,
  TranscriptMeta,
  ViewMode,
} from './types';
import { MOCK_DOCUMENT, MOCK_TURNS } from './mockData';
import { buildNodeMap, getAncestorPath } from './utils/tree';

type ConnectionState = 'connecting' | 'connected' | 'standalone';
type AiActionType = 'sync' | 'rebuild' | 'backfill';

interface ToolPayload {
  document?: MindMapDocument;
  maps?: MapSummary[];
  transcriptMeta?: TranscriptMeta;
  resolvedBy?: MapResolveSource;
}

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

function formatMapTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}/${dd}`;
}

function hasNodeChanged(prev: MindMapNode, next: MindMapNode): boolean {
  return (
    prev.label !== next.label ||
    (prev.summary ?? '') !== (next.summary ?? '') ||
    prev.status !== next.status ||
    Boolean(prev.starred) !== Boolean(next.starred) ||
    prev.parentId !== next.parentId
  );
}

export default function App() {
  const appRef = useRef<McpApp | null>(null);
  const prevDocRef = useRef<MindMapDocument | null>(null);
  const turnCacheRef = useRef<Map<string, TurnFetchResult>>(new Map());
  const highlightTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const rebuildConfirmTimerRef = useRef<number | null>(null);
  const aiPendingTimerRef = useRef<number | null>(null);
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
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [autoFollow, setAutoFollow] = useState<boolean>(true);
  const autoFollowRef = useRef<boolean>(true);
  autoFollowRef.current = autoFollow;

  const [newNodeIds, setNewNodeIds] = useState<Set<string>>(() => new Set());
  const [updatedNodeIds, setUpdatedNodeIds] = useState<Set<string>>(() => new Set());
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [focusTrigger, setFocusTrigger] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(false);
  const [aiActionPending, setAiActionPending] = useState<AiActionType | null>(null);
  aiActionPendingRef.current = aiActionPending;
  const [confirmRebuild, setConfirmRebuild] = useState<boolean>(false);
  const [dismissedGuideConvId, setDismissedGuideConvId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState<boolean>(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const rebuildBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!switcherOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSwitcherOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [switcherOpen]);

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

  const isMapEmpty = Boolean(doc && doc.nodes.length <= 1);
  const canSendAiMessage = connState === 'standalone' || capabilities.message;
  const aiBusy = Boolean(aiActionPending);

  return (
    <div className="app-shell">
      {toast && <div className="toast">{toast}</div>}

      {/* 顶部工具栏 */}
      <div className="toolbar">
        <div className="toolbar-row" style={{ justifyContent: 'space-between' }}>
          <div className="segmented" role="tablist" aria-label="视图切换">
            <button
              type="button"
              className={viewMode === 'canvas' ? 'active' : ''}
              onClick={() => setViewMode('canvas')}
            >
              <GitBranch size={13} />
              <span>导图</span>
            </button>
            <button
              type="button"
              className={viewMode === 'outline' ? 'active' : ''}
              onClick={() => setViewMode('outline')}
            >
              <ListTree size={13} />
              <span>大纲</span>
            </button>
          </div>

          <div className="toolbar-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={handleSyncClick}
              disabled={aiBusy || !canSendAiMessage}
              title={
                canSendAiMessage
                  ? '一键同步：让 AI 增量补齐当前对话遗漏节点'
                  : '当前宿主不支持向对话发送消息'
              }
            >
              <Sparkles size={12} className={aiActionPending === 'sync' ? 'spin' : undefined} />
              <span>{aiActionPending === 'sync' ? '同步中' : '同步'}</span>
            </button>

            <button
              ref={rebuildBtnRef}
              type="button"
              className={`icon-btn${confirmRebuild ? ' confirm-warning' : ''}`}
              onClick={handleRebuildClick}
              disabled={aiBusy || !canSendAiMessage}
              title={
                !canSendAiMessage
                  ? '当前宿主不支持向对话发送消息'
                  : confirmRebuild
                    ? '再次点击确认执行全量重整（服务端会自动保留历史快照）'
                    : '全量重整：让 AI 重新归纳整棵思维导图结构'
              }
            >
              <Layers size={12} className={aiActionPending === 'rebuild' ? 'spin' : undefined} />
              <span>
                {aiActionPending === 'rebuild'
                  ? '重整中'
                  : confirmRebuild
                    ? '确认重整?'
                    : '重整'}
              </span>
            </button>

            <button
              type="button"
              className={`icon-btn icon-only${autoFollow ? ' active' : ''}`}
              onClick={() => setAutoFollow((v) => !v)}
              aria-label={autoFollow ? '关闭增量更新自动居中' : '开启增量更新自动居中'}
              title={
                autoFollow
                  ? '增量更新自动居中已开启（点击关闭）'
                  : '增量更新自动居中已关闭（点击开启）'
              }
            >
              <Crosshair size={13} />
            </button>

            {capabilities.serverTools && (
              <button
                type="button"
                className="icon-btn icon-only"
                onClick={() => loadMapById(doc?.conversationId)}
                disabled={loading}
                aria-label="从服务端刷新导图"
                title="从服务端重新拉取最新导图"
              >
                <RefreshCw size={13} className={loading ? 'spin' : undefined} />
              </button>
            )}
          </div>
        </div>

        <div className="map-switcher-wrap" ref={switcherRef}>
          <button
            type="button"
            className={`map-switcher-trigger${switcherOpen ? ' open' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={switcherOpen}
            aria-label="切换历史对话导图"
            disabled={!doc || (connState !== 'standalone' && !capabilities.serverTools)}
            onClick={() => setSwitcherOpen((v) => !v)}
          >
            <span className="map-switcher-title">
              {doc ? doc.title : '等待加载导图...'}
            </span>
            {doc && (
              <span className="map-switcher-meta">
                {doc.nodes.length} 节点 · v{doc.version}
              </span>
            )}
            <ChevronDown
              size={14}
              className={`map-switcher-chevron${switcherOpen ? ' open' : ''}`}
            />
          </button>

          {switcherOpen && (
            <div className="map-switcher-menu" role="listbox" aria-label="历史导图列表">
              <div className="map-switcher-header">
                历史导图（{mapOptions.length}）
              </div>
              <div className="map-switcher-list">
                {mapOptions.map((item) => {
                  const isActive = item.conversationId === doc?.conversationId;
                  const timeStr = formatMapTime(item.updatedAt);
                  return (
                    <button
                      key={item.conversationId}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`map-switcher-item${isActive ? ' active' : ''}`}
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (!isActive) {
                          loadMapById(item.conversationId);
                        }
                      }}
                    >
                      <div className="map-switcher-item-main">
                        <span className="map-switcher-item-title">{item.title}</span>
                        <span className="map-switcher-item-sub">
                          {item.nodeCount} 节点{timeStr ? ` · ${timeStr}` : ''}
                        </span>
                      </div>
                      {isActive && (
                        <Check
                          size={14}
                          style={{ color: 'var(--mm-accent)', flexShrink: 0 }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
              {mapOptions.length <= 1 && (
                <div className="map-switcher-foot">
                  在其他对话打开导图后可在此快速切换
                </div>
              )}
              <div className="map-switcher-actions">
                <button
                  type="button"
                  className="map-switcher-action-btn"
                  disabled={aiBusy || !canSendAiMessage}
                  onClick={() => {
                    setSwitcherOpen(false);
                    handleBackfillClick();
                  }}
                >
                  <History size={13} className={aiActionPending === 'backfill' ? 'spin' : undefined} />
                  <span>
                    {aiActionPending === 'backfill' ? '正在回溯补图...' : '为左侧当前对话回溯补图'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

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
          onClose={() => setSelectedNodeId(null)}
          onSelectNode={handleSelectNode}
          onFetchTurnDetails={handleFetchTurnDetails}
          onCiteContext={handleCiteContext}
          onForkConversation={handleForkConversation}
          onOpenLink={handleOpenLink}
        />
      )}
    </div>
  );
}
