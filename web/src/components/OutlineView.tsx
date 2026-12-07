import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, GitFork, Lock, Star } from 'lucide-react';
import { STATUS_META, type MindMapNode } from '../types';
import { buildChildrenMap, buildNodeMap, countDescendants, isDescendant } from '../utils/tree';

interface OutlineViewProps {
  nodes: MindMapNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  collapsedIds: Set<string>;
  onToggleCollapse: (nodeId: string) => void;
  newNodeIds: Set<string>;
  updatedNodeIds: Set<string>;
  searchQuery?: string;
  isFiltering?: boolean;
  matchedIds?: Set<string>;
  visibleIds?: Set<string>;
  onResetFilters?: () => void;
  onEditNode?: (nodeId: string) => void;
  onReparentNode?: (nodeId: string, newParentId: string) => void;
}

function renderHighlighted(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let idx = lowerText.indexOf(lowerQ, cursor);
  while (idx !== -1) {
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    parts.push(
      <mark key={`${idx}-${cursor}`} className="search-mark">
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    cursor = idx + q.length;
    idx = lowerText.indexOf(lowerQ, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts.length > 0 ? parts : text;
}

interface FlatRow {
  node: MindMapNode;
  depth: number;
  hasChildren: boolean;
  isCollapsed: boolean;
  hiddenCount: number;
}

/**
 * 适配窄侧边栏的垂直可折叠大纲视图。
 */
export default function OutlineView({
  nodes,
  selectedNodeId,
  onSelectNode,
  collapsedIds,
  onToggleCollapse,
  newNodeIds,
  updatedNodeIds,
  searchQuery = '',
  isFiltering = false,
  matchedIds,
  visibleIds,
  onResetFilters,
  onEditNode,
  onReparentNode,
}: OutlineViewProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const nodeMap = useMemo(() => buildNodeMap(nodes), [nodes]);

  const rows = useMemo(() => {
    if (!nodes.length) return [] as FlatRow[];

    const childrenMap = buildChildrenMap(nodes);
    const rootNode =
      nodes.find((n) => n.id === 'root') ??
      nodes.find((n) => n.parentId === null) ??
      nodes[0];

    const list: FlatRow[] = [];
    const visited = new Set<string>();

    const walk = (node: MindMapNode, depth: number) => {
      if (visited.has(node.id)) return;
      if (isFiltering && visibleIds && !visibleIds.has(node.id)) return;
      visited.add(node.id);

      const children = (childrenMap.get(node.id) ?? []).filter(
        (c) => !isFiltering || !visibleIds || visibleIds.has(c.id),
      );
      const isCollapsed = !isFiltering && collapsedIds.has(node.id);
      const hiddenCount = isCollapsed ? countDescendants(childrenMap, node.id) : 0;

      list.push({
        node,
        depth,
        hasChildren: children.length > 0,
        isCollapsed,
        hiddenCount,
      });

      if (!isCollapsed) {
        for (const child of children) {
          walk(child, depth + 1);
        }
      }
    };

    walk(rootNode, 0);
    return list;
  }, [nodes, collapsedIds, isFiltering, visibleIds]);

  const canDropOnto = (sourceId: string, targetId: string): boolean => {
    if (!sourceId || sourceId === 'root' || sourceId === targetId) return false;
    const source = nodeMap.get(sourceId);
    if (!source || source.parentId === targetId) return false;
    return !isDescendant(nodes, targetId, sourceId);
  };

  if (rows.length === 0) {
    return <div className="empty-note">当前会话暂无思维导图节点。</div>;
  }

  if (isFiltering && matchedIds && matchedIds.size === 0) {
    return (
      <div className="empty-filter-state">
        <div>未找到匹配的节点</div>
        {onResetFilters && (
          <button type="button" className="icon-btn" onClick={onResetFilters}>
            清空筛选条件
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="outline-container">
      {rows.map(({ node, depth, hasChildren, isCollapsed, hiddenCount }) => {
        const meta = STATUS_META[node.status];
        const isSelected = selectedNodeId === node.id;
        const isNew = newNodeIds.has(node.id);
        const isUpdated = updatedNodeIds.has(node.id);
        const isMatched = isFiltering && Boolean(matchedIds?.has(node.id));
        const isDimmed = isFiltering && !isMatched;
        const isDropTarget = dropTargetId === node.id;
        const forkCount = node.forkedConversations?.length ?? 0;
        const indentPx = Math.min(depth, 6) * 14;

        const cls = [
          'outline-item',
          isSelected ? 'selected' : '',
          isMatched ? 'matched' : '',
          isDimmed ? 'dimmed' : '',
          isDropTarget ? 'drop-target' : '',
          isNew ? 'is-new' : isUpdated ? 'is-updated' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <div
            key={node.id}
            className={cls}
            style={{ paddingLeft: 8 + indentPx }}
            draggable={Boolean(onReparentNode) && node.id !== 'root'}
            onDragStart={(e) => {
              if (node.id === 'root') return;
              setDraggingId(node.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', node.id);
            }}
            onDragOver={(e) => {
              const sourceId = draggingId || e.dataTransfer.getData('text/plain');
              if (canDropOnto(sourceId, node.id)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dropTargetId !== node.id) {
                  setDropTargetId(node.id);
                }
              }
            }}
            onDragLeave={() => {
              if (dropTargetId === node.id) {
                setDropTargetId(null);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              const sourceId = draggingId || e.dataTransfer.getData('text/plain');
              setDraggingId(null);
              setDropTargetId(null);
              if (canDropOnto(sourceId, node.id) && onReparentNode) {
                onReparentNode(sourceId, node.id);
              }
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDropTargetId(null);
            }}
            onClick={() => onSelectNode(node.id)}
            onDoubleClick={() => onEditNode?.(node.id)}
          >
            {hasChildren ? (
              <button
                type="button"
                className="outline-toggle"
                title={isCollapsed ? '展开子节点' : '折叠子节点'}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(node.id);
                }}
              >
                {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              </button>
            ) : (
              <span className="outline-toggle" style={{ cursor: 'default' }} />
            )}

            <span
              className="status-dot"
              style={{ background: meta.color, marginTop: 6 }}
              title={meta.label}
            />

            <div className="outline-body">
              <div className="outline-title-row">
                {node.isSessionNode && (
                  <span className="session-node-badge" title="跨会话聚合中的会话根节点">
                    会话
                  </span>
                )}
                {node.sessionParentConversationId && (
                  <span
                    className="session-fork-badge"
                    title={`分叉自会话 ${node.sessionParentConversationId}`}
                  >
                    <GitFork size={10} />
                  </span>
                )}
                <span className="outline-label">{renderHighlighted(node.label, searchQuery)}</span>

                {node.starred && (
                  <Star
                    size={12}
                    fill="var(--mm-star)"
                    color="var(--mm-star)"
                    style={{ flexShrink: 0 }}
                  />
                )}

                {node.locked && (
                  <span title="已锁定（防 AI 覆盖）" style={{ display: 'inline-flex', flexShrink: 0 }}>
                    <Lock size={11} color="var(--mm-text-tertiary)" />
                  </span>
                )}

                {isNew && <span className="node-new-badge">NEW</span>}

                {isCollapsed && hiddenCount > 0 && (
                  <span
                    className="status-badge"
                    style={{
                      background: 'var(--mm-bg-tertiary)',
                      color: 'var(--mm-text-secondary)',
                      padding: '0 6px',
                      fontSize: 10.5,
                    }}
                  >
                    +{hiddenCount}
                  </span>
                )}

                {forkCount > 0 && (
                  <span className="fork-chip" style={{ padding: '0 6px', fontSize: 10.5 }}>
                    <GitFork size={10} />
                    {forkCount}
                  </span>
                )}
              </div>

              {node.summary && (
                <div className="outline-summary">{renderHighlighted(node.summary, searchQuery)}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
