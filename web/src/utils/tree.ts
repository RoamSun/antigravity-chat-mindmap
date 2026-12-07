import type { MindMapNode, StatusFilter } from '../types';

export function buildNodeMap(nodes: MindMapNode[]): Map<string, MindMapNode> {
  return new Map(nodes.map((n) => [n.id, n]));
}

export function buildChildrenMap(nodes: MindMapNode[]): Map<string, MindMapNode[]> {
  const map = new Map<string, MindMapNode[]>();
  for (const n of nodes) {
    const key = n.parentId ?? '__ROOT_PARENT__';
    const list = map.get(key) ?? [];
    list.push(n);
    map.set(key, list);
  }
  return map;
}

export function getAncestorPath(nodes: MindMapNode[], nodeId: string): MindMapNode[] {
  const byId = buildNodeMap(nodes);
  const path: MindMapNode[] = [];
  const visited = new Set<string>();
  let curr: MindMapNode | undefined = byId.get(nodeId);
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    path.unshift(curr);
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return path;
}

export function isDescendant(
  nodes: MindMapNode[],
  candidateId: string,
  ancestorId: string,
): boolean {
  const byId = buildNodeMap(nodes);
  const visited = new Set<string>();
  let curr = byId.get(candidateId);
  while (curr && !visited.has(curr.id)) {
    if (curr.id === ancestorId) return true;
    visited.add(curr.id);
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return false;
}

export function countDescendants(
  childrenMap: Map<string, MindMapNode[]>,
  nodeId: string,
  visited: Set<string> = new Set([nodeId]),
): number {
  const children = childrenMap.get(nodeId) ?? [];
  let total = 0;
  for (const child of children) {
    if (visited.has(child.id)) continue;
    visited.add(child.id);
    total += 1 + countDescendants(childrenMap, child.id, visited);
  }
  return total;
}

export function computeFilterSets(
  nodes: MindMapNode[],
  searchQuery: string,
  statusFilter: StatusFilter,
  onlyStarred: boolean,
): {
  isFiltering: boolean;
  matchedIds: Set<string>;
  visibleIds: Set<string>;
} {
  const q = searchQuery.trim().toLowerCase();
  const isFiltering = q.length > 0 || statusFilter !== 'all' || onlyStarred;
  if (!isFiltering) {
    const all = new Set(nodes.map((n) => n.id));
    return { isFiltering: false, matchedIds: new Set(), visibleIds: all };
  }

  const byId = buildNodeMap(nodes);
  const matchedIds = new Set<string>();

  for (const node of nodes) {
    const matchesSearch =
      !q ||
      node.label.toLowerCase().includes(q) ||
      (node.summary ?? '').toLowerCase().includes(q);
    const matchesStatus = statusFilter === 'all' || node.status === statusFilter;
    const matchesStar = !onlyStarred || Boolean(node.starred);

    if (matchesSearch && matchesStatus && matchesStar) {
      matchedIds.add(node.id);
    }
  }

  // Keep ancestors of matched nodes visible so the tree stays connected
  const visibleIds = new Set<string>(matchedIds);
  visibleIds.add('root');
  for (const id of matchedIds) {
    let curr = byId.get(id);
    const visited = new Set<string>();
    while (curr && curr.parentId && !visited.has(curr.id)) {
      visited.add(curr.id);
      visibleIds.add(curr.parentId);
      curr = byId.get(curr.parentId);
    }
  }

  return { isFiltering, matchedIds, visibleIds };
}

export function deleteSubtree(nodes: MindMapNode[], targetId: string): MindMapNode[] {
  if (targetId === 'root') return nodes;
  const toDelete = new Set<string>([targetId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (!toDelete.has(n.id) && n.parentId && toDelete.has(n.parentId)) {
        toDelete.add(n.id);
        changed = true;
      }
    }
  }
  return nodes.filter((n) => !toDelete.has(n.id));
}
