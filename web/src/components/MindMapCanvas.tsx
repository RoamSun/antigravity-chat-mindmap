import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { hierarchy, tree } from 'd3-hierarchy';
import { GitFork, Lock, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { STATUS_META, type MindMapNode } from '../types';
import { buildChildrenMap, buildNodeMap, countDescendants, isDescendant } from '../utils/tree';

interface MindMapCanvasProps {
  svgRef?: MutableRefObject<SVGSVGElement | null>;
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
  isFiltering?: boolean;
  matchedIds?: Set<string>;
  visibleIds?: Set<string>;
  onResetFilters?: () => void;
  onEditNode?: (nodeId: string) => void;
  onReparentNode?: (nodeId: string, newParentId: string) => void;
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
    (node.locked ? 15 : 0) +
    (node.forkedConversations?.length ? 26 : 0) +
    (isNew ? 34 : 0);
  const raw = 28 + Math.min(labelUnits, 22) * 6.8 + badgeExtra;
  return Math.max(116, Math.min(204, Math.round(raw)));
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
  svgRef,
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
  isFiltering = false,
  matchedIds,
  visibleIds,
  onResetFilters,
  onEditNode,
  onReparentNode,
}: MindMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const spacePanRef = useRef<boolean>(false);
  const internalSvgRef = useRef<SVGSVGElement | null>(null);
  const setSvgElement = useCallback(
    (el: SVGSVGElement | null) => {
      internalSvgRef.current = el;
      if (svgRef) {
        svgRef.current = el;
      }
    },
    [svgRef],
  );

  const [transform, setTransform] = useState({ x: 32, y: 160, scale: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [dragPreview, setDragPreview] = useState<{
    nodeId: string;
    label: string;
    worldX: number;
    worldY: number;
    dropTargetId: string | null;
  } | null>(null);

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

  const nodeDragRef = useRef<{
    active: boolean;
    nodeId: string | null;
    label: string;
    pointerId: number | null;
    startX: number;
    startY: number;
    dragging: boolean;
    dropTargetId: string | null;
  }>({
    active: false,
    nodeId: null,
    label: '',
    pointerId: null,
    startX: 0,
    startY: 0,
    dragging: false,
    dropTargetId: null,
  });

  const suppressClickRef = useRef(false);
  const lastFittedConvRef = useRef<string | null>(null);
  const nodeMap = useMemo(() => buildNodeMap(nodes), [nodes]);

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
      if (!isFiltering && collapsedIds.has(n.id)) {
        return { node: n };
      }
      const validChildren = rawChildren.filter(
        (c) => !visited.has(c.id) && (!isFiltering || !visibleIds || visibleIds.has(c.id)),
      );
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
      const isCollapsed = !isFiltering && collapsedIds.has(mNode.id);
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
        updatedNodeIds.has(targetId) ||
        (isFiltering && Boolean(matchedIds?.has(targetId)));

      return {
        key: `${sourceId}->${targetId}`,
        path: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
        highlighted,
      };
    });

    return { layoutNodes: computedNodes, layoutLinks: computedLinks };
  }, [nodes, collapsedIds, newNodeIds, updatedNodeIds, selectedNodeId, isFiltering, visibleIds, matchedIds]);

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

  const hasCanvas =
    nodes.length > 0 && !(isFiltering && matchedIds && matchedIds.size === 0);

  // 使用原生 non-passive wheel 监听：触控板双指滑动自由平移，双指捏合/张开（或 Ctrl/Cmd+滚轮）平滑缩放
  useEffect(() => {
    if (!hasCanvas) return;
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const deltaUnit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;

      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const pointerX = e.clientX - rect.left;
        const pointerY = e.clientY - rect.top;
        const dy = e.deltaY * deltaUnit;
        const clampedDy = Math.max(-60, Math.min(60, dy));
        const factor = Math.exp(-clampedDy * 0.006);

        setTransform((prev) => {
          const nextScale = clampScale(prev.scale * factor);
          const ratio = nextScale / prev.scale;
          return {
            scale: nextScale,
            x: pointerX - (pointerX - prev.x) * ratio,
            y: pointerY - (pointerY - prev.y) * ratio,
          };
        });
        return;
      }

      const dx = e.deltaX * deltaUnit;
      const dy = e.deltaY * deltaUnit;
      const panX = e.shiftKey && dx === 0 ? dy : dx;
      const panY = e.shiftKey && dx === 0 ? 0 : dy;

      setTransform((prev) => ({
        ...prev,
        x: prev.x - panX,
        y: prev.y - panY,
      }));
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [hasCanvas]);

  // 监听 Space 空格键：按住空格即可在画布任意位置 360° 零锁定自由抓手拖动（不误触节点拖拽）
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isEditableTarget(e.target)) return;
      e.preventDefault();
      if (!spacePanRef.current) {
        spacePanRef.current = true;
        setSpacePressed(true);
      }
    };

    const resetSpace = () => {
      if (spacePanRef.current) {
        spacePanRef.current = false;
        setSpacePressed(false);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        resetSpace();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', resetSpace);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', resetSpace);
    };
  }, []);

  const findDropTarget = useCallback(
    (dragId: string, worldX: number, worldY: number): string | null => {
      const dragged = nodeMap.get(dragId);
      if (!dragged) return null;
      for (const item of layoutNodes) {
        if (item.id === dragId || item.id === dragged.parentId) continue;
        if (isDescendant(nodes, item.id, dragId)) continue;
        const hit =
          worldX >= item.x - 8 &&
          worldX <= item.x + item.width + 8 &&
          worldY >= item.y - item.height / 2 - 8 &&
          worldY <= item.y + item.height / 2 + 8;
        if (hit) return item.id;
      }
      return null;
    },
    [layoutNodes, nodeMap, nodes],
  );

  const handleNodePointerDown = useCallback(
    (e: React.PointerEvent<SVGGElement>, node: MindMapNode) => {
      if (spacePanRef.current || e.button === 1) return;
      if (e.button !== 0 || !onReparentNode || node.id === 'root') return;
      e.stopPropagation();
      nodeDragRef.current = {
        active: true,
        nodeId: node.id,
        label: node.label || node.id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        dragging: false,
        dropTargetId: null,
      };
    },
    [onReparentNode],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.button !== 0 && e.button !== 1) return;
      if (e.button === 1) {
        e.preventDefault();
      }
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

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const nd = nodeDragRef.current;
      if (nd.active && nd.pointerId === e.pointerId && nd.nodeId) {
        const dx = e.clientX - nd.startX;
        const dy = e.clientY - nd.startY;
        if (!nd.dragging && Math.hypot(dx, dy) > 6) {
          nd.dragging = true;
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.setPointerCapture(e.pointerId);
          }
        }
        if (nd.dragging && internalSvgRef.current) {
          const rect = internalSvgRef.current.getBoundingClientRect();
          const worldX = (e.clientX - rect.left - transform.x) / transform.scale;
          const worldY = (e.clientY - rect.top - transform.y) / transform.scale;
          const targetId = findDropTarget(nd.nodeId, worldX, worldY);
          nd.dropTargetId = targetId;
          setDragPreview({
            nodeId: nd.nodeId,
            label: nd.label,
            worldX,
            worldY,
            dropTargetId: targetId,
          });
        }
        return;
      }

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
    },
    [findDropTarget, transform.scale, transform.x, transform.y],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const nd = nodeDragRef.current;
      if (nd.active && nd.pointerId === e.pointerId) {
        const { dragging, nodeId, dropTargetId } = nd;
        nodeDragRef.current = {
          active: false,
          nodeId: null,
          label: '',
          pointerId: null,
          startX: 0,
          startY: 0,
          dragging: false,
          dropTargetId: null,
        };
        setDragPreview(null);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        if (dragging) {
          suppressClickRef.current = true;
          setTimeout(() => {
            suppressClickRef.current = false;
          }, 80);
          if (nodeId && dropTargetId && onReparentNode) {
            onReparentNode(nodeId, dropTargetId);
          }
        }
        return;
      }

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
    },
    [onReparentNode],
  );

  if (nodes.length === 0) {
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
    <div ref={containerRef} className="canvas-container">
      <svg
        ref={setSvgElement}
        className={`canvas-svg${isPanning ? ' panning' : ''}${spacePressed ? ' space-pan' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <g
          data-mm-viewport="true"
          transform={`translate(${transform.x}, ${transform.y}) scale(${transform.scale})`}
        >
          <g data-mm-content="true">
            {/* 曲线连线层 */}
            <g>
              {layoutLinks.map((link) => (
                <path
                  key={link.key}
                  d={link.path}
                  fill="none"
                  stroke={link.highlighted ? 'var(--mm-accent)' : 'var(--mm-text-tertiary)'}
                  strokeWidth={link.highlighted ? 2 : 1.6}
                  strokeOpacity={link.highlighted ? 0.95 : isFiltering ? 0.25 : 0.55}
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
                const isMatched = isFiltering && Boolean(matchedIds?.has(node.id));
                const isDimmed = isFiltering && !isMatched;
                const isDropTarget = dragPreview?.dropTargetId === node.id;
                const isBeingDragged = dragPreview?.nodeId === node.id;
                const forkCount = node.forkedConversations?.length ?? 0;

                const reservedTextUnits =
                  (node.starred ? 2.2 : 0) +
                  (node.locked ? 2.0 : 0) +
                  (forkCount > 0 ? 3.2 : 0) +
                  (isNew ? 4.2 : 0);
                const maxLabelUnits = Math.max(8, (item.width - 26) / 6.8 - reservedTextUnits);
                const displayLabel = truncateByUnits(node.label || node.id, maxLabelUnits);
                const topY = item.y - item.height / 2;

                const rightBadgeStart = item.width - (isNew ? 38 : 10);

                return (
                  <g
                    key={item.id}
                    transform={`translate(${item.x}, ${topY})`}
                    style={{
                      cursor: onReparentNode && node.id !== 'root' ? 'grab' : 'pointer',
                      opacity: isBeingDragged ? 0.45 : isDimmed ? 0.45 : 1,
                    }}
                    onPointerDown={(e) => handleNodePointerDown(e, node)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) return;
                      onSelectNode(node.id);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onEditNode?.(node.id);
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

                    {/* 节点拖拽落点高亮框 */}
                    {isDropTarget && (
                      <rect
                        x={-4}
                        y={-4}
                        width={item.width + 8}
                        height={item.height + 8}
                        rx={12}
                        fill="rgba(56, 189, 248, 0.14)"
                        stroke="var(--mm-accent)"
                        strokeWidth={2}
                        strokeDasharray="4 3"
                        data-mm-export-ignore="true"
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
                      stroke={
                        isSelected || isMatched
                          ? 'var(--mm-accent)'
                          : node.isSessionNode
                            ? 'var(--mm-accent)'
                            : 'var(--mm-border)'
                      }
                      strokeWidth={isSelected || isMatched ? 2 : node.isSessionNode ? 1.5 : 1}
                      strokeDasharray={node.isSessionNode && !isSelected ? '4 2' : undefined}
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
                      fontWeight={node.id === 'root' || isSelected || isMatched ? 600 : 500}
                    >
                      {displayLabel}
                    </text>

                    {/* 右侧状态装饰：NEW / 星标 / 锁定 / 分叉 */}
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
                        x={rightBadgeStart - 4}
                        y={14}
                        textAnchor="middle"
                        fill="var(--mm-star)"
                        fontSize={11}
                      >
                        ★
                      </text>
                    )}

                    {node.locked && (
                      <g
                        transform={`translate(${rightBadgeStart - (node.starred ? 21 : 10)}, 5)`}
                      >
                        <Lock size={10} color="var(--mm-text-tertiary)" />
                      </g>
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

          {/* 节点拖拽幽灵预览（不参与导出） */}
          {dragPreview && (
            <g
              data-mm-export-ignore="true"
              pointerEvents="none"
              transform={`translate(${dragPreview.worldX + 10}, ${dragPreview.worldY - 16})`}
            >
              <rect
                width={132}
                height={32}
                rx={7}
                fill="var(--mm-bg-tertiary)"
                stroke="var(--mm-accent)"
                strokeWidth={1.5}
                opacity={0.92}
              />
              <text
                x={10}
                y={20}
                fill="var(--mm-text)"
                fontSize={11.5}
                fontWeight={500}
              >
                {truncateByUnits(dragPreview.label, 14)}
              </text>
            </g>
          )}
        </g>
      </svg>

      <div className="canvas-hint">双指/Space拖动平移 · 捏合/Ctrl滚轮缩放 · 拖节点换父级 · 双击编辑</div>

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
