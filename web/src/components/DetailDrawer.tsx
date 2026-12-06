import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  GitFork,
  MessageSquarePlus,
  Send,
  Star,
  X,
} from 'lucide-react';
import { STATUS_META, type MindMapNode, type TurnDetail } from '../types';
import { getAncestorPath } from '../utils/tree';
import MarkdownText from './MarkdownText';

export interface HostCapabilitiesState {
  serverTools: boolean;
  message: boolean;
  updateModelContext: boolean;
  openLinks: boolean;
}

export interface TurnFetchResult {
  turns: TurnDetail[];
  totalTurns: number;
  transcriptFound: boolean;
}

interface DetailDrawerProps {
  node: MindMapNode;
  allNodes: MindMapNode[];
  conversationId: string;
  capabilities: HostCapabilitiesState;
  isStandalone: boolean;
  onClose: () => void;
  onSelectNode: (nodeId: string) => void;
  onFetchTurnDetails: (conversationId: string, turnRefs: number[]) => Promise<TurnFetchResult>;
  onCiteContext: (text: string) => Promise<void>;
  onForkConversation: (
    node: MindMapNode,
    promptText: string,
    forkTitle: string,
  ) => Promise<void>;
  onOpenLink?: (url: string) => void;
}

function truncateClip(text: string, maxLen = 1200): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen)}…（已截断）`;
}

/**
 * 底部节点详情抽屉：展示面包屑、摘要、延迟加载的完整问答原文，支持引用续聊与分叉新对话。
 */
export default function DetailDrawer({
  node,
  allNodes,
  conversationId,
  capabilities,
  isStandalone,
  onClose,
  onSelectNode,
  onFetchTurnDetails,
  onCiteContext,
  onForkConversation,
  onOpenLink,
}: DetailDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const resizeStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startY: number;
    startHeight: number;
    shellHeight: number;
  }>({
    active: false,
    pointerId: null,
    startY: 0,
    startHeight: 0,
    shellHeight: 0,
  });

  const [expanded, setExpanded] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const [turnsLoading, setTurnsLoading] = useState(false);
  const [turnResult, setTurnResult] = useState<TurnFetchResult | null>(null);
  const [turnError, setTurnError] = useState<string | null>(null);

  const [citing, setCiting] = useState(false);
  const [showForkBox, setShowForkBox] = useState(false);
  const [forkQuestion, setForkQuestion] = useState('');
  const [forking, setForking] = useState(false);

  const ancestors = useMemo(() => getAncestorPath(allNodes, node.id), [allNodes, node.id]);
  const meta = STATUS_META[node.status];
  const turnRefsKey = (node.turnRefs ?? []).join(',');

  // 切换节点时收起分叉输入表单
  useEffect(() => {
    setShowForkBox(false);
    setForkQuestion('');
  }, [node.id]);

  // 延迟按需加载该节点关联的真实对话轮次原文
  useEffect(() => {
    let cancelled = false;
    const refs = node.turnRefs ?? [];
    if (refs.length === 0) {
      setTurnResult(null);
      setTurnError(null);
      setTurnsLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setTurnsLoading(true);
    setTurnError(null);
    onFetchTurnDetails(conversationId, refs)
      .then((res) => {
        if (cancelled) return;
        setTurnResult(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setTurnError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setTurnsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, node.id, turnRefsKey, onFetchTurnDetails, node.turnRefs]);

  const buildContextPayload = (extraQuestion?: string): string => {
    const pathLine = ancestors.map((a) => a.label).join(' > ');
    const lines: string[] = [
      `[思维导图节点引用] ${node.label}（${meta.shortLabel}）`,
      `主题路径：${pathLine}`,
    ];
    if (node.summary) {
      lines.push(`核心摘要：${node.summary}`);
    }
    if (turnResult && turnResult.turns.length > 0) {
      lines.push('');
      lines.push('关联问答原文片段：');
      for (const t of turnResult.turns) {
        lines.push(`--- 第 ${t.turnIndex} 轮 ---`);
        lines.push(`用户：${truncateClip(t.userMessage, 600)}`);
        if (t.assistantMessage) {
          lines.push(`AI：${truncateClip(t.assistantMessage, 1200)}`);
        }
      }
    }
    if (extraQuestion && extraQuestion.trim()) {
      lines.push('');
      lines.push(`基于以上背景的新问题：${extraQuestion.trim()}`);
    } else if (extraQuestion !== undefined) {
      lines.push('');
      lines.push(`请基于以上节点背景继续深入讨论「${node.label}」。`);
    }
    return lines.join('\n');
  };

  const canCite = isStandalone || capabilities.updateModelContext;
  const canFork = isStandalone || capabilities.message;

  const handleCite = async () => {
    if (citing) return;
    setCiting(true);
    try {
      await onCiteContext(buildContextPayload());
    } finally {
      setCiting(false);
    }
  };

  const handleConfirmFork = async () => {
    if (forking) return;
    setForking(true);
    try {
      const promptText = buildContextPayload(forkQuestion);
      const forkTitle = forkQuestion.trim()
        ? `${node.label}：${forkQuestion.trim().slice(0, 16)}`
        : `${node.label}（分叉深入）`;
      await onForkConversation(node, promptText, forkTitle);
      setShowForkBox(false);
      setForkQuestion('');
    } finally {
      setForking(false);
    }
  };

  const handleToggleExpand = useCallback(() => {
    setExpanded((prev) => !prev);
    setDrawerHeight(null);
  }, []);

  const handleResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !drawerRef.current) return;
    const rect = drawerRef.current.getBoundingClientRect();
    const shellHeight =
      drawerRef.current.parentElement?.getBoundingClientRect().height || window.innerHeight;
    resizeStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: rect.height,
      shellHeight,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizing(true);
  }, []);

  const handleResizePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    const deltaY = st.startY - e.clientY;
    const minH = 180;
    const maxH = Math.max(240, Math.floor(st.shellHeight * 0.85));
    const nextH = Math.max(minH, Math.min(maxH, Math.round(st.startHeight + deltaY)));
    setDrawerHeight(nextH);
    setExpanded(nextH >= st.shellHeight * 0.55);
  }, []);

  const handleResizePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const st = resizeStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    st.active = false;
    st.pointerId = null;
    setIsResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  return (
    <div
      ref={drawerRef}
      className={`drawer${expanded ? ' expanded' : ''}${isResizing ? ' resizing' : ''}`}
      style={drawerHeight !== null ? { height: `${drawerHeight}px` } : undefined}
    >
      {/* 顶部上下拖拽调高把手 */}
      <div
        className="drawer-resize-handle"
        title="上下拖动调整抽屉高度（双击切换展开/默认）"
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onDoubleClick={handleToggleExpand}
      >
        <span className="drawer-resize-bar" />
      </div>

      {/* 标题栏 */}
      <div className="drawer-header">
        <div className="drawer-title-group">
          <span className="status-dot" style={{ background: meta.color }} />
          <span className="drawer-title" title={node.label}>
            {node.label}
          </span>
          {node.starred && <Star size={13} fill="var(--mm-star)" color="var(--mm-star)" />}
          <span className="status-badge" style={{ background: meta.bg, color: meta.color }}>
            {meta.shortLabel}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, padding: 0 }}
            title={expanded ? '收起抽屉高度' : '展开更大阅读区'}
            onClick={handleToggleExpand}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            style={{ width: 26, padding: 0 }}
            title="关闭详情抽屉"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* 快捷操作区（受宿主能力门控） */}
      {(canCite || canFork) && (
        <div className="drawer-actions">
          {canCite && (
            <button
              type="button"
              className="icon-btn"
              onClick={handleCite}
              disabled={citing || turnsLoading}
              title="将该节点路径与原文挂载到你下一条消息的上下文中"
            >
              <MessageSquarePlus size={13} />
              <span>{citing ? '挂载中...' : '引用续聊'}</span>
            </button>
          )}

          {canFork && (
            <button
              type="button"
              className={`icon-btn${showForkBox ? ' active' : ' primary'}`}
              onClick={() => setShowForkBox((v) => !v)}
              disabled={forking}
              title="携带当前节点脉络开启一条新的分支对话"
            >
              <GitFork size={13} />
              <span>分叉新对话</span>
            </button>
          )}
        </div>
      )}

      {/* 内容滚动区 */}
      <div className="drawer-content">
        {/* 路径面包屑 */}
        <div className="path-breadcrumb">
          {ancestors.map((item, idx) => (
            <span key={item.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              {idx > 0 && <ChevronRight size={11} />}
              {item.id === node.id ? (
                <span style={{ color: 'var(--mm-text)', fontWeight: 500 }}>{item.label}</span>
              ) : (
                <button
                  type="button"
                  className="drawer-breadcrumb-btn"
                  onClick={() => onSelectNode(item.id)}
                  title={item.label}
                >
                  {item.label}
                </button>
              )}
            </span>
          ))}
        </div>

        {/* 分叉输入面板 */}
        {showForkBox && (
          <div className="inline-panel">
            <div className="field-group">
              <label htmlFor="fork-question-input">可选：输入分叉新对话的追问问题</label>
              <textarea
                id="fork-question-input"
                rows={2}
                value={forkQuestion}
                onChange={(e) => setForkQuestion(e.target.value)}
                placeholder="输入你想基于此节点深入追问的问题（可留空直接带上下文开新对话）"
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowForkBox(false)}
                disabled={forking}
              >
                取消
              </button>
              <button
                type="button"
                className="icon-btn primary"
                onClick={handleConfirmFork}
                disabled={forking}
              >
                <Send size={12} />
                <span>{forking ? '创建中...' : '确认分叉'}</span>
              </button>
            </div>
          </div>
        )}

        {/* 摘要 */}
        {node.summary && <div className="summary-box">{node.summary}</div>}

        {/* 已分叉的子对话标记 */}
        {node.forkedConversations && node.forkedConversations.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <div style={{ fontSize: 11, color: 'var(--mm-text-secondary)' }}>已分叉子对话</div>
            <div className="fork-list">
              {node.forkedConversations.map((fork) => (
                <span
                  key={fork.conversationId}
                  className="fork-chip"
                  title={`会话 ID: ${fork.conversationId}`}
                >
                  <GitFork size={11} />
                  <span>{fork.title}</span>
                  <span style={{ opacity: 0.7 }}>({fork.conversationId.slice(0, 6)})</span>
                </span>
              ))}
            </div>
          </div>
        )}

        {/* 关联对话原文 */}
        {turnsLoading ? (
          <div className="empty-note">正在读取关联轮次问答原文...</div>
        ) : turnError ? (
          <div className="empty-note" style={{ color: 'var(--mm-danger)' }}>
            读取原文失败：{turnError}
          </div>
        ) : !node.turnRefs || node.turnRefs.length === 0 ? (
          <div className="empty-note">该节点尚未关联具体对话轮次。</div>
        ) : turnResult && !turnResult.transcriptFound ? (
          <div className="empty-note">未找到本地对话日志（conversationId: {conversationId}）。</div>
        ) : turnResult && turnResult.turns.length === 0 ? (
          <div className="empty-note">
            未匹配到第 {node.turnRefs.join('、')} 轮原文（共 {turnResult.totalTurns} 轮）。
          </div>
        ) : (
          turnResult?.turns.map((turn) => (
            <div key={turn.turnIndex} className="turn-card">
              <div className="turn-card-header">
                <span>第 {turn.turnIndex} 轮对话</span>
                {turn.createdAt && (
                  <span>{new Date(turn.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                )}
              </div>
              <div className="turn-block">
                <div className="turn-role">用户提问</div>
                <div className="turn-text">
                  <MarkdownText text={turn.userMessage || '（空）'} onOpenLink={onOpenLink} />
                </div>
              </div>
              <div className="turn-block">
                <div className="turn-role">AI 回复</div>
                <div className="turn-text">
                  <MarkdownText
                    text={turn.assistantMessage || '（无文本回复）'}
                    onOpenLink={onOpenLink}
                  />
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
