import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { hierarchy, tree } from 'd3-hierarchy';
import { Maximize2, ZoomIn, ZoomOut, GitFork } from 'lucide-react';
import { STATUS_META, type MindMapNode } from '../types';
import { buildChildrenMap, countDescendants } from '../utils/tree';

interface MindMapCanvasProps {
  conversationId: string;
  nodes: MindMapNode[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  collapsedIds: Set<string>;
  onToggleCollapse: (nodeId: string) => void;
  newNodeIds: Set<string>;
  updatedNodeIds: Set<string>;
  focusNodeId: string | null;
  focusTrigger: number;
}

interface TreeItem {
  node: MindMapNode;
  children?: TreeItem[];
}

interface LayoutNode {
  id: string;
  node: MindMapNode;
  x: number;
  y: number;
  width: number;
  height: number;
  hasChildren: boolean;
  hiddenCount: number;
  isCollapsed: boolean;
}

interface LayoutLink {
  key: string;
  path: string;
  highlighted: boolean;
}

const NODE_HEIGHT = 42;
const LEVEL_GAP_X = 216;
const NODE_GAP_Y = 62;
const MIN_SCALE = 0.35;
const MAX_SCALE = 2.2;

/**
 * 估算中英文混排文本视觉宽度，用于计算 SVG 卡片宽度与截断长度。
 */
function estimateTextUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.85 : 1;
  }
  return units;
}

function calcCardWidth(node: MindMapNode, isNew: boolean): number {
  const labelUnits = estimateTextUnits(node.label || '');
  const badgeExtra =
    (node.starred ? 16 : 0) +
    (node.forkedConversations?.length ? 26 : 0) +
    (isNew ? 34 : 0);
  const raw = 28 + Math.min(labelUnits, 22) * 6.8 + badgeExtra;
  return Math.max(116, Math.min(196, Math.round(raw)));
}

function truncateByUnits(text: string, maxUnits: number): string {
  let units = 0;
  let out = '';
  for (const ch of text) {
    const w = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.85 : 1;
    if (units + w > maxUnits) {
      return `${out}…`;
    }
    out += ch;
    units += w;
  }
  return out;
}

function clampScale(s: number): number {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));
}

/**
 * 基于 D3 Hierarchy 与原生 SVG 的横向可交互思维导图画布。
 */
export default function MindMapCanvas({
  conversationId,
  nodes,
  selectedNodeId,
  onSelectNode,
  collapsedIds,
  onToggleCollapse,
  newNodeIds,
  updatedNodeIds,
  focusNodeId,
  focusTrigger,
}: MindMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [transform, setTransform] = useState({ x: 32, y: 160, scale: 1 });
  const [isPanning, setIsPanning] = useState(false);

  const panStateRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
    moved: false,
  });
  const suppressClickRef = useRef(false);
  const lastFittedConvRef = useRef<string | null>(null);

  const { layoutNodes, layoutLinks } = useMemo(() => {
    if (!nodes.length) {
      return { layoutNodes: [] as LayoutNode[], layoutLinks: [] as LayoutLink[] };
    }

    const childrenMap = buildChildrenMap(nodes);
    const rootNode =
      nodes.find((n) => n.id === 'root') ??
      nodes.find((n) => n.parentId === null) ??
      nodes[0];

    const visited = new Set<string>();
    const buildTreeItem = (n: MindMapNode): TreeItem => {
      visited.add(n.id);
      const rawChildren = childrenMap.get(n.id) ?? [];
      if (collapsedIds.has(n.id)) {
        return { node: n };
      }
      const validChildren = rawChildren.filter((c) => !visited.has(c.id));
      return {
        node: n,
        children: validChildren.length ? validChildren.map(buildTreeItem) : undefined,
      };
    };

    const rootHierarchy = hierarchy<TreeItem>(buildTreeItem(rootNode), (d) => d.children);
    const treeLayout = tree<TreeItem>().nodeSize([NODE_GAP_Y, LEVEL_GAP_X]);
    const laidOut = treeLayout(rootHierarchy);

    const cardWidthMap = new Map<string, number>();
    const computedNodes: LayoutNode[] = laidOut.descendants().map((d) => {
      const mNode = d.data.node;
      const isNew = newNodeIds.has(mNode.id);
      const width = calcCardWidth(mNode, isNew);
      cardWidthMap.set(mNode.id, width);
      const rawChildren = childrenMap.get(mNode.id) ?? [];
      const isCollapsed = collapsedIds.has(mNode.id);
      const hiddenCount = isCollapsed ? countDescendants(childrenMap, mNode.id) : 0;

      return {
        id: mNode.id,
        node: mNode,
        // 横向布局：D3 的 y 作为水平坐标，x 作为垂直坐标
        x: d.y,
        y: d.x,
        width,
        height: NODE_HEIGHT,
        hasChildren: rawChildren.length > 0,
        hiddenCount,
        isCollapsed,
      };
    });

    const computedLinks: LayoutLink[] = laidOut.links().map((link) => {
      const sourceId = link.source.data.node.id;
      const targetId = link.target.data.node.id;
      const sourceWidth = cardWidthMap.get(sourceId) ?? 140;
      const sx = link.source.y + sourceWidth;
      const sy = link.source.x;
      const tx = link.target.y;
      const ty = link.target.x;
      const midX = (sx + tx) / 2;
      const highlighted =
        selectedNodeId === targetId ||
        newNodeIds.has(targetId) ||
        updatedNodeIds.has(targetId);

      return {
        key: `${sourceId}->${targetId}`,
        path: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
        highlighted,
      };
    });

    return { layoutNodes: computedNodes, layoutLinks: computedLinks };
  }, [nodes, collapsedIds, newNodeIds, updatedNodeIds, selectedNodeId]);

  const fitToView = useCallback(() => {
    const el = containerRef.current;
    if (!el || layoutNodes.length === 0) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const n of layoutNodes) {
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x + n.width + (n.hasChildren ? 24 : 0));
      minY = Math.min(minY, n.y - n.height / 2);
      maxY = Math.max(maxY, n.y + n.height / 2);
    }

    const padding = 28;
    const contentWidth = Math.max(120, maxX - minX);
    const contentHeight = Math.max(80, maxY - minY);
    const scaleX = (rect.width - padding * 2) / contentWidth;
    const scaleY = (rect.height - padding * 2) / contentHeight;
    const scale = clampScale(Math.min(scaleX, scaleY, 1.05));

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    setTransform({
      scale,
      x: rect.width / 2 - centerX * scale,
      y: rect.height / 2 - centerY * scale,
    });
  }, [layoutNodes]);

  // 初次渲染或切换会话导图时自动居中适配
  useEffect(() => {
    if (layoutNodes.length === 0) return;
    if (lastFittedConvRef.current !== conversationId) {
      lastFittedConvRef.current = conversationId;
      const raf = requestAnimationFrame(() => fitToView());
      return () => cancelAnimationFrame(raf);
    }
  }, [conversationId, layoutNodes.length, fitToView]);

  // 增量更新开启自动跟随时，居中聚焦到最新节点
  useEffect(() => {
    if (!focusNodeId || focusTrigger === 0) return;
    const el = containerRef.current;
    const target = layoutNodes.find((n) => n.id === focusNodeId);
    if (!el || !target) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    setTransform((prev) => {
      const nextScale = Math.max(prev.scale, 0.85);
      const targetCenterX = target.x + target.width / 2;
      const targetCenterY = target.y;
      return {
        scale: nextScale,
        x: rect.width / 2 - targetCenterX * nextScale,
        y: rect.height / 2 - targetCenterY * nextScale,
      };
    });
  }, [focusNodeId, focusTrigger, layoutNodes]);

  const zoomBy = useCallback((factor: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;

    setTransform((prev) => {
      const nextScale = clampScale(prev.scale * factor);
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
      };
    });
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;

    setTransform((prev) => {
      const nextScale = clampScale(prev.scale * factor);
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: pointerX - (pointerX - prev.x) * ratio,
        y: pointerY - (pointerY - prev.y) * ratio,
      };
    });
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0) return;
      // 点击节点卡片或交互按钮时不直接启动拖拽，交由节点点击或长按移动判定
      panStateRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originX: transform.x,
        originY: transform.y,
        moved: false,
      };
    },
    [transform.x, transform.y],
  );

  const handlePointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const st = panStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    const dx = e.clientX - st.startX;
    const dy = e.clientY - st.startY;
    if (!st.moved && Math.hypot(dx, dy) > 4) {
      st.moved = true;
      setIsPanning(true);
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    }
    if (st.moved) {
      setTransform((prev) => ({
        ...prev,
        x: st.originX + dx,
        y: st.originY + dy,
      }));
    }
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    const st = panStateRef.current;
    if (!st.active || st.pointerId !== e.pointerId) return;
    if (st.moved) {
      suppressClickRef.current = true;
      setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
    }
    panStateRef.current.active = false;
    panStateRef.current.pointerId = null;
    setIsPanning(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  if (nodes.length === 0) {
    return <div className="empty-note">当前会话暂无思维导图节点。</div>;
  }

  return (
    <div ref={containerRef} className="canvas-container" onWheel={handleWheel}>
      <svg
        className={`canvas-svg${isPanning ? ' panning' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <g transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}>
          {/* 曲线连线层 */}
          <g>
            {layoutLinks.map((link) => (
              <path
                key={link.key}
                d={link.path}
                fill="none"
                stroke={link.highlighted ? 'var(--mm-accent)' : 'var(--mm-text-tertiary)'}
                strokeWidth={link.highlighted ? 2 : 1.6}
                strokeOpacity={link.highlighted ? 0.95 : 0.55}
              />
            ))}
          </g>

          {/* 节点卡片层 */}
          <g>
            {layoutNodes.map((item) => {
              const { node } = item;
              const meta = STATUS_META[node.status];
              const isSelected = selectedNodeId === node.id;
              const isNew = newNodeIds.has(node.id);
              const isUpdated = updatedNodeIds.has(node.id);
              const forkCount = node.forkedConversations?.length ?? 0;

              const reservedTextUnits =
                (node.starred ? 2.2 : 0) +
                (forkCount > 0 ? 3.2 : 0) +
                (isNew ? 4.2 : 0);
              const maxLabelUnits = Math.max(8, (item.width - 26) / 6.8 - reservedTextUnits);
              const displayLabel = truncateByUnits(node.label || node.id, maxLabelUnits);
              const topY = item.y - item.height / 2;

              return (
                <g
                  key={item.id}
                  transform={`translate(${item.x}, ${topY})`}
                  style={{ cursor: 'pointer' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (suppressClickRef.current) return;
                    onSelectNode(node.id);
                  }}
                >
                  <title>
                    {node.label}
                    {node.summary ? `\n${node.summary}` : ''}
                  </title>

                  {/* 脉冲外框（新增或更新提示） */}
                  {(isNew || isUpdated) && (
                    <rect
                      x={-3}
                      y={-3}
                      width={item.width + 6}
                      height={item.height + 6}
                      rx={11}
                      fill="none"
                      stroke={isNew ? 'var(--mm-accent)' : 'var(--mm-status-conclusion)'}
                      strokeWidth={2}
                      className="canvas-node-pulse"
                    />
                  )}

                  {/* 节点卡片主体 */}
                  <rect
                    x={0}
                    y={0}
                    width={item.width}
                    height={item.height}
                    rx={8}
                    fill={isSelected ? 'var(--mm-bg-tertiary)' : 'var(--mm-bg-secondary)'}
                    stroke={isSelected ? 'var(--mm-accent)' : 'var(--mm-border)'}
                    strokeWidth={isSelected ? 2 : 1}
                  />

                  {/* 左侧状态色条 */}
                  <rect
                    x={0}
                    y={4}
                    width={4}
                    height={item.height - 8}
                    rx={2}
                    fill={meta.color}
                  />

                  {/* 状态圆点 */}
                  <circle cx={14} cy={item.height / 2} r={3.5} fill={meta.color} />

                  {/* 节点标题 */}
                  <text
                    x={23}
                    y={item.height / 2 + 4}
                    fill="var(--mm-text)"
                    fontSize={12}
                    fontWeight={node.id === 'root' || isSelected ? 600 : 500}
                  >
                    {displayLabel}
                  </text>

                  {/* 右侧状态装饰：NEW / 星标 / 分叉 */}
                  {isNew && (
                    <g transform={`translate(${item.width - 34}, 4)`}>
                      <rect
                        width={29}
                        height={13}
                        rx={6.5}
                        fill="var(--mm-accent)"
                      />
                      <text
                        x={14.5}
                        y={9.5}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize={8.5}
                        fontWeight={700}
                      >
                        NEW
                      </text>
                    </g>
                  )}

                  {node.starred && (
                    <text
                      x={item.width - (isNew ? 44 : 12)}
                      y={14}
                      textAnchor="middle"
                      fill="var(--mm-star)"
                      fontSize={11}
                    >
                      ★
                    </text>
                  )}

                  {forkCount > 0 && (
                    <g
                      transform={`translate(${item.width - (isNew ? 48 : 26)}, ${
                        item.height - 15
                      })`}
                    >
                      <GitFork size={10} color="var(--mm-accent)" />
                      <text
                        x={12}
                        y={9}
                        fill="var(--mm-accent)"
                        fontSize={9.5}
                        fontWeight={600}
                      >
                        {forkCount}
                      </text>
                    </g>
                  )}

                  {/* 右边缘折叠/展开按钮 */}
                  {item.hasChildren && (
                    <g
                      transform={`translate(${item.width + 10}, ${item.height / 2})`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleCollapse(node.id);
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <circle
                        r={item.isCollapsed ? 10 : 8}
                        fill="var(--mm-bg-secondary)"
                        stroke={item.isCollapsed ? 'var(--mm-accent)' : 'var(--mm-border)'}
                        strokeWidth={1.2}
                      />
                      <text
                        y={3.5}
                        textAnchor="middle"
                        fill={item.isCollapsed ? 'var(--mm-accent)' : 'var(--mm-text-secondary)'}
                        fontSize={item.isCollapsed ? 9.5 : 12}
                        fontWeight={600}
                      >
                        {item.isCollapsed ? `+${item.hiddenCount}` : '−'}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      <div className="canvas-hint">滚轮缩放 · 拖拽平移 · 点击节点看原文</div>

      <div className="canvas-controls">
        <button type="button" title="缩小" onClick={() => zoomBy(0.85)}>
          <ZoomOut size={14} />
        </button>
        <button type="button" title="放大" onClick={() => zoomBy(1.18)}>
          <ZoomIn size={14} />
        </button>
        <button type="button" title="一键居中适配" onClick={fitToView}>
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
}
