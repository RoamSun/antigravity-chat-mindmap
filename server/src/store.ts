import fs from 'node:fs';
import path from 'node:path';
import type {
  ForkRecord,
  MindMapDocument,
  MindMapNode,
  MindMapOperation,
  NodeStatus,
} from './types.js';

interface StoreState {
  lastActiveConversationId?: string;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function nowIso(): string {
  return new Date().toISOString();
}

export function createEmptyDocument(conversationId: string, title = '当前对话'): MindMapDocument {
  const now = nowIso();
  return {
    conversationId,
    title,
    version: 1,
    updatedAt: now,
    nodes: [
      {
        id: 'root',
        parentId: null,
        label: title,
        summary: '对话开始后，AI 会自动在此增量梳理核心话题与结论。',
        status: 'question',
        starred: false,
        turnRefs: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

export class MindMapStore {
  private readonly mapsDir: string;
  private readonly statePath: string;

  constructor(private readonly dataDir: string) {
    this.mapsDir = path.join(dataDir, 'maps');
    this.statePath = path.join(dataDir, 'state.json');
    fs.mkdirSync(this.mapsDir, { recursive: true });
  }

  private getMapPath(conversationId: string): string {
    return path.join(this.mapsDir, `${sanitizeId(conversationId)}.json`);
  }

  private readState(): StoreState {
    try {
      if (fs.existsSync(this.statePath)) {
        return JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as StoreState;
      }
    } catch {
      // ignore corrupted state file
    }
    return {};
  }

  private writeState(state: StoreState): void {
    try {
      atomicWriteJson(this.statePath, state);
    } catch {
      // ignore state write errors
    }
  }

  getLastActiveConversationId(): string | undefined {
    return this.readState().lastActiveConversationId;
  }

  setLastActiveConversationId(conversationId: string): void {
    const state = this.readState();
    state.lastActiveConversationId = conversationId;
    this.writeState(state);
  }

  getMap(conversationId: string): MindMapDocument | null {
    const filePath = this.getMapPath(conversationId);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const doc = JSON.parse(raw) as MindMapDocument;
      return this.normalizeDocument(doc);
    } catch {
      return null;
    }
  }

  getOrCreateMap(conversationId: string, title?: string): MindMapDocument {
    const existing = this.getMap(conversationId);
    if (existing) {
      return existing;
    }
    const created = createEmptyDocument(conversationId, title || '当前对话');
    this.saveMap(created);
    return created;
  }

  saveMap(doc: MindMapDocument): MindMapDocument {
    const normalized = this.normalizeDocument({
      ...doc,
      version: Math.max(1, (doc.version || 0) + 1),
      updatedAt: nowIso(),
    });
    atomicWriteJson(this.getMapPath(normalized.conversationId), normalized);
    this.setLastActiveConversationId(normalized.conversationId);
    return normalized;
  }

  listMaps(): Array<{ conversationId: string; title: string; updatedAt: string; nodeCount: number }> {
    if (!fs.existsSync(this.mapsDir)) return [];
    const results: Array<{ conversationId: string; title: string; updatedAt: string; nodeCount: number }> = [];
    for (const file of fs.readdirSync(this.mapsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(this.mapsDir, file), 'utf8')) as MindMapDocument;
        results.push({
          conversationId: doc.conversationId,
          title: doc.title,
          updatedAt: doc.updatedAt,
          nodeCount: Array.isArray(doc.nodes) ? doc.nodes.length : 0,
        });
      } catch {
        // skip invalid file
      }
    }
    results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return results;
  }

  applyOperations(
    conversationId: string,
    operations: MindMapOperation[],
    title?: string,
  ): MindMapDocument {
    const doc = this.getOrCreateMap(conversationId, title);
    const now = nowIso();
    const nodeMap = new Map<string, MindMapNode>(doc.nodes.map((n) => [n.id, { ...n }]));

    if (title && title.trim()) {
      doc.title = title.trim();
      const root = nodeMap.get('root');
      if (root) {
        root.label = title.trim();
        root.updatedAt = now;
      }
    }

    for (const op of operations) {
      if (op.op === 'add') {
        const id = op.id.trim();
        if (!id) continue;
        const isRoot = id === 'root';
        let parentId: string | null = isRoot ? null : op.parentId ?? 'root';
        if (!isRoot && parentId && !nodeMap.has(parentId)) {
          parentId = 'root';
        }
        const existing = nodeMap.get(id);
        const node: MindMapNode = {
          id,
          parentId,
          label: op.label.trim() || existing?.label || id,
          summary: op.summary !== undefined ? op.summary : existing?.summary,
          status: op.status ?? existing?.status ?? 'question',
          starred: op.starred ?? existing?.starred ?? false,
          turnRefs: op.turnRefs ?? existing?.turnRefs ?? [],
          forkedConversations: existing?.forkedConversations,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        nodeMap.set(id, node);
        if (isRoot) {
          doc.title = node.label;
        }
      } else if (op.op === 'update') {
        const existing = nodeMap.get(op.id);
        if (!existing) continue;
        if (op.label !== undefined) existing.label = op.label.trim() || existing.label;
        if (op.summary !== undefined) existing.summary = op.summary;
        if (op.status !== undefined) existing.status = op.status;
        if (op.starred !== undefined) existing.starred = op.starred;
        if (op.turnRefs !== undefined) {
          const merged = Array.from(new Set([...(existing.turnRefs ?? []), ...op.turnRefs])).sort(
            (a, b) => a - b,
          );
          existing.turnRefs = merged;
        }
        existing.updatedAt = now;
        if (existing.id === 'root') {
          doc.title = existing.label;
        }
      } else if (op.op === 'move') {
        if (op.id === 'root') continue;
        const node = nodeMap.get(op.id);
        if (!node || !nodeMap.has(op.newParentId)) continue;
        if (op.id === op.newParentId) continue;
        if (this.isDescendant(nodeMap, op.newParentId, op.id)) continue;
        node.parentId = op.newParentId;
        node.updatedAt = now;
      } else if (op.op === 'delete') {
        if (op.id === 'root') continue;
        const toDelete = new Set<string>([op.id]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const [candidateId, candidate] of nodeMap.entries()) {
            if (!toDelete.has(candidateId) && candidate.parentId && toDelete.has(candidate.parentId)) {
              toDelete.add(candidateId);
              changed = true;
            }
          }
        }
        for (const delId of toDelete) {
          nodeMap.delete(delId);
        }
      }
    }

    doc.nodes = Array.from(nodeMap.values());
    return this.saveMap(doc);
  }

  rebuildMap(
    conversationId: string,
    title: string,
    rawNodes: Array<{
      id: string;
      parentId: string | null;
      label: string;
      summary?: string;
      status?: NodeStatus;
      starred?: boolean;
      turnRefs?: number[];
    }>,
  ): MindMapDocument {
    const existing = this.getMap(conversationId);
    const existingById = new Map<string, MindMapNode>(
      (existing?.nodes ?? []).map((n) => [n.id, n]),
    );
    const now = nowIso();

    const nodes: MindMapNode[] = rawNodes.map((n) => {
      const prev = existingById.get(n.id);
      return {
        id: n.id,
        parentId: n.id === 'root' ? null : n.parentId ?? 'root',
        label: n.label.trim() || n.id,
        summary: n.summary,
        status: n.status ?? 'question',
        starred: n.starred ?? prev?.starred ?? false,
        turnRefs: n.turnRefs ?? [],
        forkedConversations: prev?.forkedConversations,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
    });

    if (!nodes.some((n) => n.id === 'root')) {
      nodes.unshift({
        id: 'root',
        parentId: null,
        label: title.trim() || '当前对话',
        status: 'question',
        starred: false,
        turnRefs: [],
        createdAt: existing?.nodes.find((n) => n.id === 'root')?.createdAt ?? now,
        updatedAt: now,
      });
    }

    const doc: MindMapDocument = {
      conversationId,
      title: title.trim() || nodes.find((n) => n.id === 'root')?.label || '当前对话',
      version: existing?.version ?? 0,
      updatedAt: now,
      nodes,
    };
    return this.saveMap(doc);
  }

  recordFork(conversationId: string, nodeId: string, fork: ForkRecord): MindMapDocument | null {
    const doc = this.getMap(conversationId);
    if (!doc) return null;
    const node = doc.nodes.find((n) => n.id === nodeId);
    if (!node) return doc;
    const forks = node.forkedConversations ? [...node.forkedConversations] : [];
    if (!forks.some((f) => f.conversationId === fork.conversationId)) {
      forks.push(fork);
    }
    node.forkedConversations = forks;
    node.updatedAt = nowIso();
    return this.saveMap(doc);
  }

  private isDescendant(
    nodeMap: Map<string, MindMapNode>,
    candidateId: string,
    ancestorId: string,
  ): boolean {
    let curr: string | null | undefined = candidateId;
    const visited = new Set<string>();
    while (curr) {
      if (curr === ancestorId) return true;
      if (visited.has(curr)) return false;
      visited.add(curr);
      curr = nodeMap.get(curr)?.parentId;
    }
    return false;
  }

  private normalizeDocument(doc: MindMapDocument): MindMapDocument {
    const now = nowIso();
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    const byId = new Map<string, MindMapNode>();
    for (const n of nodes) {
      if (!n || !n.id) continue;
      byId.set(n.id, {
        ...n,
        status: n.status ?? 'question',
        starred: Boolean(n.starred),
        turnRefs: Array.isArray(n.turnRefs) ? n.turnRefs : [],
        createdAt: n.createdAt || now,
        updatedAt: n.updatedAt || now,
      });
    }

    if (!byId.has('root')) {
      byId.set('root', {
        id: 'root',
        parentId: null,
        label: doc.title || '当前对话',
        status: 'question',
        starred: false,
        turnRefs: [],
        createdAt: now,
        updatedAt: now,
      });
    }

    // Ensure root has null parent and all other nodes have a valid parentId
    for (const node of byId.values()) {
      if (node.id === 'root') {
        node.parentId = null;
      } else if (!node.parentId || !byId.has(node.parentId) || node.parentId === node.id) {
        node.parentId = 'root';
      }
    }

    return {
      conversationId: doc.conversationId,
      title: doc.title || byId.get('root')!.label,
      version: doc.version || 1,
      updatedAt: doc.updatedAt || now,
      nodes: Array.from(byId.values()),
    };
  }
}
