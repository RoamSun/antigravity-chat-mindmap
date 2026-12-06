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
  ListTree,
  RefreshCw,
} from 'lucide-react';
import MindMapCanvas from './components/MindMapCanvas';
import OutlineView from './components/OutlineView';
import DetailDrawer, {
  type HostCapabilitiesState,
  type TurnFetchResult,
} from './components/DetailDrawer';
import type { MapSummary, MindMapDocument, MindMapNode, ViewMode } from './types';
import { MOCK_DOCUMENT, MOCK_TURNS } from './mockData';
import { buildNodeMap, getAncestorPath } from './utils/tree';

type ConnectionState = 'connecting' | 'connected' | 'standalone';

interface ToolPayload {
  document?: MindMapDocument;
  maps?: MapSummary[];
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

  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [capabilities, setCapabilities] = useState<HostCapabilitiesState>({
    serverTools: false,
    message: false,
    updateModelContext: false,
    openLinks: false,
  });

  const [doc, setDoc] = useState<MindMapDocument | null>(null);
  const [maps, setMaps] = useState<MapSummary[]>([]);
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
  const [toast, setToast] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState<boolean>(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);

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
      if (payload?.document) {
        applyIncomingDocument(payload.document);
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

          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <button
              type="button"
              className={`icon-btn${autoFollow ? ' active' : ''}`}
              onClick={() => setAutoFollow((v) => !v)}
              title={
                autoFollow
                  ? '增量更新自动居中已开启（点击关闭）'
                  : '增量更新自动居中已关闭（点击开启）'
              }
            >
              <Crosshair size={12} />
              <span>跟随</span>
            </button>

            {capabilities.serverTools && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => loadMapById(doc?.conversationId)}
                disabled={loading}
                title="从服务端同步最新导图"
              >
                <RefreshCw size={12} />
                <span>{loading ? '同步中' : '刷新'}</span>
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
            </div>
          )}
        </div>
      </div>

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
