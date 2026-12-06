import { useMemo } from 'react';
import { ChevronDown, ChevronRight, GitFork, Star } from 'lucide-react';
import { STATUS_META, type MindMapNode } from '../types';
import { buildChildrenMap, countDescendants } from '../utils/tree';

interface OutlineViewProps {
  nodes: MindMapNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  collapsedIds: Set<string>;
  onToggleCollapse: (nodeId: string) => void;
  newNodeIds: Set<string>;
  updatedNodeIds: Set<string>;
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
}: OutlineViewProps) {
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
      visited.add(node.id);

      const children = childrenMap.get(node.id) ?? [];
      const isCollapsed = collapsedIds.has(node.id);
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
  }, [nodes, collapsedIds]);

  if (rows.length === 0) {
    return <div className="empty-note">当前会话暂无思维导图节点。</div>;
  }

  return (
    <div className="outline-container">
      {rows.map(({ node, depth, hasChildren, isCollapsed, hiddenCount }) => {
        const meta = STATUS_META[node.status];
        const isSelected = selectedNodeId === node.id;
        const isNew = newNodeIds.has(node.id);
        const isUpdated = updatedNodeIds.has(node.id);
        const forkCount = node.forkedConversations?.length ?? 0;
        const indentPx = Math.min(depth, 6) * 14;

        const cls = [
          'outline-item',
          isSelected ? 'selected' : '',
          isNew ? 'is-new' : isUpdated ? 'is-updated' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return (
          <div
            key={node.id}
            className={cls}
            style={{ paddingLeft: 8 + indentPx }}
            onClick={() => onSelectNode(node.id)}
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
                <span className="outline-label">{node.label}</span>

                {node.starred && (
                  <Star
                    size={12}
                    fill="var(--mm-star)"
                    color="var(--mm-star)"
                    style={{ flexShrink: 0 }}
                  />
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

              {node.summary && <div className="outline-summary">{node.summary}</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
