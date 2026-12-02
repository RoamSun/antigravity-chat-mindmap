import { useCallback, useEffect, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { RefreshCw, CheckCircle2, AlertCircle, Palette, Layers } from 'lucide-react';
import type { MapSummary, MindMapDocument } from './types';
import { MOCK_DOCUMENT } from './mockData';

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

export default function App() {
  const appRef = useRef<McpApp | null>(null);
  const [connState, setConnState] = useState<ConnectionState>('connecting');
  const [connError, setConnError] = useState<string | null>(null);
  const [theme, setTheme] = useState<string>('dark');
  const [styleVarCount, setStyleVarCount] = useState<number>(0);
  const [capabilities, setCapabilities] = useState<Record<string, boolean>>({});
  const [lastToolInput, setLastToolInput] = useState<string | null>(null);
  const [doc, setDoc] = useState<MindMapDocument | null>(null);
  const [maps, setMaps] = useState<MapSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const applyHostContext = useCallback((ctx: ReturnType<McpApp['getHostContext']>) => {
    if (!ctx) return;
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
      setTheme(ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
      setStyleVarCount(Object.keys(ctx.styles.variables).length);
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    const mcpApp = new McpApp({ name: 'chat-mindmap', version: '1.0.0' }, {});
    appRef.current = mcpApp;

    // Register all handlers BEFORE calling connect() so no initial notification is missed.
    mcpApp.ontoolinput = ({ arguments: args }) => {
      if (disposed) return;
      try {
        setLastToolInput(JSON.stringify(args ?? {}));
      } catch {
        setLastToolInput('{}');
      }
    };

    mcpApp.ontoolresult = (result) => {
      if (disposed) return;
      const payload = extractPayload(result);
      if (payload?.document) {
        setDoc(payload.document);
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
      // Standalone local dev preview (e.g. `npm run dev:web`)
      setConnState('standalone');
      setDoc(MOCK_DOCUMENT);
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
        setConnError(err instanceof Error ? err.message : String(err));
        setDoc(MOCK_DOCUMENT);
      }
    })();

    return () => {
      disposed = true;
    };
  }, [applyHostContext]);

  const handleRefresh = useCallback(async () => {
    const mcpApp = appRef.current;
    if (!mcpApp || !capabilities.serverTools) return;
    setLoading(true);
    try {
      const result = await mcpApp.callServerTool({
        name: 'app_get_map',
        arguments: doc?.conversationId ? { conversationId: doc.conversationId } : {},
      });
      const payload = extractPayload(result);
      if (payload?.document) {
        setDoc(payload.document);
      }
      if (payload?.maps) {
        setMaps(payload.maps);
      }
    } catch (err) {
      setConnError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [capabilities.serverTools, doc?.conversationId]);

  return (
    <div className="app-shell">
      <div className="toolbar">
        <div className="toolbar-row" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Layers size={15} style={{ color: 'var(--mm-accent)' }} />
            <span>Chat MindMap</span>
            <span
              className="status-badge"
              style={{
                background:
                  connState === 'connected'
                    ? 'var(--mm-status-conclusion-bg)'
                    : 'var(--mm-status-issue-bg)',
                color:
                  connState === 'connected'
                    ? 'var(--mm-status-conclusion)'
                    : 'var(--mm-status-issue)',
              }}
            >
              {connState === 'connected' ? (
                <>
                  <CheckCircle2 size={11} /> 已连接宿主
                </>
              ) : connState === 'connecting' ? (
                '连接中...'
              ) : (
                <>
                  <AlertCircle size={11} /> 本地预览
                </>
              )}
            </span>
          </div>

          {capabilities.serverTools && (
            <button
              type="button"
              className="icon-btn"
              onClick={handleRefresh}
              disabled={loading}
              title="调用 app_get_map 刷新导图数据"
            >
              <RefreshCw size={12} />
              <span>{loading ? '同步中' : '刷新'}</span>
            </button>
          )}
        </div>
      </div>

      <div
        className="main-area"
        style={{ overflowY: 'auto', padding: 12, gap: 10 }}
      >
        {/* Theme & Host Context Card */}
        <div className="inline-panel">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
            <Palette size={14} style={{ color: 'var(--mm-accent)' }} />
            <span>Step 1 骨架验证 · 主题与宿主能力</span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 6,
              fontSize: 12,
            }}
          >
            <div className="summary-box">
              <div style={{ color: 'var(--mm-text-secondary)', fontSize: 11 }}>当前主题</div>
              <div style={{ fontWeight: 600, marginTop: 2 }}>{theme}</div>
            </div>
            <div className="summary-box">
              <div style={{ color: 'var(--mm-text-secondary)', fontSize: 11 }}>宿主 CSS 变量</div>
              <div style={{ fontWeight: 600, marginTop: 2 }}>{styleVarCount} 项已应用</div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {(['serverTools', 'message', 'updateModelContext', 'openLinks'] as const).map(
              (cap) => (
                <span
                  key={cap}
                  className="status-badge"
                  style={{
                    background: capabilities[cap]
                      ? 'var(--mm-status-conclusion-bg)'
                      : 'var(--mm-bg-tertiary)',
                    color: capabilities[cap]
                      ? 'var(--mm-status-conclusion)'
                      : 'var(--mm-text-tertiary)',
                  }}
                >
                  {cap}: {capabilities[cap] ? 'on' : 'off'}
                </span>
              ),
            )}
          </div>

          {lastToolInput && (
            <div style={{ fontSize: 11, color: 'var(--mm-text-secondary)' }}>
              最近工具入参：<code>{lastToolInput}</code>
            </div>
          )}

          {connError && (
            <div style={{ fontSize: 11, color: 'var(--mm-danger)' }}>
              提示：{connError}
            </div>
          )}
        </div>

        {/* MindMap Document Summary */}
        <div className="inline-panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600 }}>导图数据摘要</span>
            <span style={{ fontSize: 11, color: 'var(--mm-text-tertiary)' }}>
              共 {maps.length} 份存档
            </span>
          </div>

          {doc ? (
            <>
              <div className="summary-box">
                <div style={{ fontWeight: 600 }}>{doc.title}</div>
                <div style={{ fontSize: 11, color: 'var(--mm-text-secondary)', marginTop: 3 }}>
                  对话 ID: <code>{doc.conversationId}</code> · 版本 v{doc.version} ·{' '}
                  {doc.nodes.length} 个节点
                </div>
              </div>

              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  borderRadius: 6,
                  background: 'var(--mm-bg-secondary)',
                  border: '1px solid var(--mm-border-subtle)',
                  color: 'var(--mm-text-secondary)',
                  fontSize: 11,
                  overflowX: 'auto',
                  maxHeight: 260,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                {JSON.stringify(doc, null, 2)}
              </pre>
            </>
          ) : (
            <div className="empty-note">等待宿主推送导图数据...</div>
          )}
        </div>
      </div>
    </div>
  );
}
