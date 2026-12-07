import fs from 'node:fs';
import path from 'node:path';
import type {
  ForkRecord,
  HistoryState,
  MapSummary,
  MindMapDocument,
  MindMapNode,
  MindMapOperation,
  NodeStatus,
  WorkspaceMapResult,
} from './types.js';

export interface DocumentMetaPatch {
  workspacePath?: string;
  parentConversationId?: string;
  tags?: string[];
}

export function normalizeWorkspacePath(input?: string): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  // 统一去除末尾斜杠（保留 Windows 盘符根目录如 D:\）
  const normalized = path.normalize(trimmed);
  if (/^[a-zA-Z]:[\\/]$/.test(normalized)) {
    return normalized;
  }
  return normalized.replace(/[\\/]+$/, '');
}

function workspaceCompareKey(input?: string): string {
  const norm = normalizeWorkspacePath(input);
  if (!norm) return '';
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function getWorkspaceLabel(workspacePath?: string): string {
  const norm = normalizeWorkspacePath(workspacePath);
  if (!norm) return '全部工作空间';
  const base = path.basename(norm);
  return base || norm;
}

function mergeTags(existing?: string[], incoming?: string[]): string[] | undefined {
  if (!incoming && !existing) return undefined;
  const merged = Array.from(
    new Set(
      [...(existing ?? []), ...(incoming ?? [])]
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  );
  return merged.length > 0 ? merged : undefined;
}

export const CURRENT_SCHEMA_VERSION = 1;
const MAX_HISTORY_SNAPSHOTS = 5;
const MAX_HISTORY_STEPS = 25;

interface HistoryTimeline {
  past: MindMapDocument[];
  future: MindMapDocument[];
}

interface StoreState {
  lastActiveConversationId?: string;
}

function sanitizeId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  return cleaned.replace(/^[._]+/, '') || 'default';
}

/**
 * 原子写入二进制/文本内容；针对 Windows 下目标文件被句柄短暂占用的 EPERM/EACCES 提供回退覆盖与临时文件清理。
 */
export function atomicWriteBuffer(filePath: string, content: Buffer | string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const rand = Math.random().toString(36).slice(2, 7);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    if (typeof content === 'string') {
      fs.writeFileSync(tmpPath, content, 'utf8');
    } else {
      fs.writeFileSync(tmpPath, content);
    }
    try {
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
        fs.copyFileSync(tmpPath, filePath);
      } else {
        throw err;
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // 忽略临时文件清理异常
    }
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  atomicWriteBuffer(filePath, JSON.stringify(data, null, 2));
}

function nowIso(): string {
  return new Date().toISOString();
}

function mergeTurnRefs(existing?: number[], incoming?: number[]): number[] {
  return Array.from(new Set([...(existing ?? []), ...(incoming ?? [])])).sort((a, b) => a - b);
}

export function createEmptyDocument(conversationId: string, title = '当前对话'): MindMapDocument {
  const now = nowIso();
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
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
        editedBy: 'ai',
        turnRefs: [],
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

interface CachedMapEntry {
  mtimeMs: number;
  size: number;
  doc: MindMapDocument;
  summary: MapSummary;
}

export class MindMapStore {
  private readonly mapsDir: string;
  private readonly historyDir: string;
  private readonly timelinesDir: string;
  private readonly statePath: string;
  private readonly mapCache = new Map<string, CachedMapEntry>();
  private snapshotCounter = 0;

  constructor(private readonly dataDir: string) {
    this.mapsDir = path.join(dataDir, 'maps');
    this.historyDir = path.join(dataDir, 'history');
    this.timelinesDir = path.join(dataDir, 'timelines');
    this.statePath = path.join(dataDir, 'state.json');
    fs.mkdirSync(this.mapsDir, { recursive: true });
  }

  private getMapPath(conversationId: string): string {
    return path.join(this.mapsDir, `${sanitizeId(conversationId)}.json`);
  }

  private getHistoryDir(conversationId: string): string {
    return path.join(this.historyDir, sanitizeId(conversationId));
  }

  private getTimelinePath(conversationId: string): string {
    return path.join(this.timelinesDir, `${sanitizeId(conversationId)}.json`);
  }

  private readTimeline(conversationId: string): HistoryTimeline {
    const filePath = this.getTimelinePath(conversationId);
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<HistoryTimeline>;
        return {
          past: Array.isArray(parsed.past) ? parsed.past : [],
          future: Array.isArray(parsed.future) ? parsed.future : [],
        };
      }
    } catch {
      // ignore corrupted timeline file
    }
    return { past: [], future: [] };
  }

  private writeTimeline(conversationId: string, timeline: HistoryTimeline): void {
    try {
      atomicWriteJson(this.getTimelinePath(conversationId), timeline);
    } catch {
      // timeline write failure should not block primary save
    }
  }

  private toHistoryState(timeline: HistoryTimeline): HistoryState {
    return {
      canUndo: timeline.past.length > 0,
      canRedo: timeline.future.length > 0,
      undoCount: timeline.past.length,
      redoCount: timeline.future.length,
    };
  }

  getHistoryState(conversationId: string): HistoryState {
    return this.toHistoryState(this.readTimeline(conversationId));
  }

  private hasMeaningfulChange(prev: MindMapDocument, next: MindMapDocument): boolean {
    if (prev.title !== next.title) return true;
    if (prev.nodes.length !== next.nodes.length) return true;
    for (let i = 0; i < prev.nodes.length; i += 1) {
      const a = prev.nodes[i];
      const b = next.nodes[i];
      if (!a || !b) return true;
      if (
        a.id !== b.id ||
        a.parentId !== b.parentId ||
        a.label !== b.label ||
        (a.summary ?? '') !== (b.summary ?? '') ||
        a.status !== b.status ||
        Boolean(a.starred) !== Boolean(b.starred) ||
        Boolean(a.locked) !== Boolean(b.locked) ||
        JSON.stringify(a.turnRefs ?? []) !== JSON.stringify(b.turnRefs ?? []) ||
        JSON.stringify(a.forkedConversations ?? []) !== JSON.stringify(b.forkedConversations ?? [])
      ) {
        return true;
      }
    }
    return false;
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

  private saveSnapshot(doc: MindMapDocument, reason: 'rebuild' | 'delete'): void {
    try {
      const dir = this.getHistoryDir(doc.conversationId);
      fs.mkdirSync(dir, { recursive: true });
      const seq = String(++this.snapshotCounter).padStart(4, '0');
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const fileName = `${ts}_${seq}_v${doc.version}_${reason}.json`;
      atomicWriteJson(path.join(dir, fileName), doc);

      // Prune old snapshots beyond MAX_HISTORY_SNAPSHOTS
      const files = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort();
      if (files.length > MAX_HISTORY_SNAPSHOTS) {
        const toRemove = files.slice(0, files.length - MAX_HISTORY_SNAPSHOTS);
        for (const oldFile of toRemove) {
          try {
            fs.unlinkSync(path.join(dir, oldFile));
          } catch {
            // ignore unlink errors
          }
        }
      }
    } catch {
      // Snapshot failure should not block primary save
    }
  }

  listSnapshots(conversationId: string): string[] {
    const dir = this.getHistoryDir(conversationId);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort();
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

  getOrCreateMap(
    conversationId: string,
    title?: string,
    meta?: DocumentMetaPatch,
  ): MindMapDocument {
    const existing = this.getMap(conversationId);
    const normWs = normalizeWorkspacePath(meta?.workspacePath);
    if (existing) {
      const nextWs = normWs ?? existing.workspacePath;
      const nextParent = meta?.parentConversationId?.trim() || existing.parentConversationId;
      const nextTags = mergeTags(existing.tags, meta?.tags);
      const changed =
        nextWs !== existing.workspacePath ||
        nextParent !== existing.parentConversationId ||
        JSON.stringify(nextTags ?? []) !== JSON.stringify(existing.tags ?? []);
      if (changed) {
        return this.saveMap(
          {
            ...existing,
            workspacePath: nextWs,
            parentConversationId: nextParent,
            tags: nextTags,
          },
          { recordHistory: false },
        );
      }
      return existing;
    }
    const created = createEmptyDocument(conversationId, title || '当前对话');
    if (normWs) created.workspacePath = normWs;
    if (meta?.parentConversationId?.trim()) {
      created.parentConversationId = meta.parentConversationId.trim();
    }
    if (meta?.tags?.length) {
      created.tags = mergeTags(undefined, meta.tags);
    }
    this.saveMap(created, { recordHistory: false });
    return created;
  }

  saveMap(
    doc: MindMapDocument,
    options?: {
      recordHistory?: boolean;
      baseVersion?: number;
      deletedNodeIds?: string[];
    },
  ): MindMapDocument {
    const recordHistory = options?.recordHistory !== false;
    const prevDoc =
      recordHistory || options?.baseVersion !== undefined
        ? this.getMap(doc.conversationId)
        : null;

    let mergedNodes = doc.nodes;
    let baseVer = doc.version || 0;

    // 当客户端基于旧版本编辑保存时，自动合并保留后台并发新增且未被用户显式删除的节点
    if (
      prevDoc &&
      options?.baseVersion !== undefined &&
      prevDoc.version > options.baseVersion
    ) {
      const incomingIds = new Set(doc.nodes.map((n) => n.id));
      const deletedSet = new Set(options.deletedNodeIds ?? []);
      const concurrentAdditions = prevDoc.nodes.filter(
        (n) => !incomingIds.has(n.id) && !deletedSet.has(n.id),
      );
      if (concurrentAdditions.length > 0) {
        mergedNodes = [...doc.nodes, ...concurrentAdditions];
      }
      baseVer = Math.max(baseVer, prevDoc.version);
    }

    const normalized = this.normalizeDocument({
      ...doc,
      nodes: mergedNodes,
      schemaVersion: doc.schemaVersion ?? CURRENT_SCHEMA_VERSION,
      version: Math.max(1, baseVer + 1),
      updatedAt: nowIso(),
    });

    if (recordHistory && prevDoc && this.hasMeaningfulChange(prevDoc, normalized)) {
      const timeline = this.readTimeline(normalized.conversationId);
      timeline.past.push(prevDoc);
      if (timeline.past.length > MAX_HISTORY_STEPS) {
        timeline.past = timeline.past.slice(-MAX_HISTORY_STEPS);
      }
      timeline.future = [];
      this.writeTimeline(normalized.conversationId, timeline);
    }

    const targetPath = this.getMapPath(normalized.conversationId);
    atomicWriteJson(targetPath, normalized);
    try {
      const stat = fs.statSync(targetPath);
      this.mapCache.set(path.basename(targetPath), {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        doc: normalized,
        summary: this.toMapSummary(normalized),
      });
    } catch {
      this.mapCache.delete(path.basename(targetPath));
    }
    this.setLastActiveConversationId(normalized.conversationId);
    return normalized;
  }

  undo(conversationId: string): {
    document: MindMapDocument;
    historyState: HistoryState;
    changed: boolean;
  } {
    const current = this.getOrCreateMap(conversationId);
    const timeline = this.readTimeline(conversationId);
    if (timeline.past.length === 0) {
      return {
        document: current,
        historyState: this.toHistoryState(timeline),
        changed: false,
      };
    }

    const previous = timeline.past.pop()!;
    timeline.future.push(current);
    if (timeline.future.length > MAX_HISTORY_STEPS) {
      timeline.future = timeline.future.slice(-MAX_HISTORY_STEPS);
    }
    this.writeTimeline(conversationId, timeline);

    const saved = this.saveMap(
      {
        ...previous,
        version: Math.max(current.version, previous.version),
      },
      { recordHistory: false },
    );

    return {
      document: saved,
      historyState: this.toHistoryState(timeline),
      changed: true,
    };
  }

  redo(conversationId: string): {
    document: MindMapDocument;
    historyState: HistoryState;
    changed: boolean;
  } {
    const current = this.getOrCreateMap(conversationId);
    const timeline = this.readTimeline(conversationId);
    if (timeline.future.length === 0) {
      return {
        document: current,
        historyState: this.toHistoryState(timeline),
        changed: false,
      };
    }

    const nextDoc = timeline.future.pop()!;
    timeline.past.push(current);
    if (timeline.past.length > MAX_HISTORY_STEPS) {
      timeline.past = timeline.past.slice(-MAX_HISTORY_STEPS);
    }
    this.writeTimeline(conversationId, timeline);

    const saved = this.saveMap(
      {
        ...nextDoc,
        version: Math.max(current.version, nextDoc.version),
      },
      { recordHistory: false },
    );

    return {
      document: saved,
      historyState: this.toHistoryState(timeline),
      changed: true,
    };
  }

  private readAllMaps(): MindMapDocument[] {
    if (!fs.existsSync(this.mapsDir)) return [];
    const docs: MindMapDocument[] = [];
    const seenFiles = new Set<string>();
    for (const file of fs.readdirSync(this.mapsDir)) {
      if (!file.endsWith('.json')) continue;
      seenFiles.add(file);
      const fullPath = path.join(this.mapsDir, file);
      try {
        const stat = fs.statSync(fullPath);
        const cached = this.mapCache.get(file);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          docs.push(cached.doc);
          continue;
        }
        const rawDoc = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as MindMapDocument;
        const normalized = this.normalizeDocument(rawDoc);
        this.mapCache.set(file, {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          doc: normalized,
          summary: this.toMapSummary(normalized),
        });
        docs.push(normalized);
      } catch {
        // 跳过损坏或正在删除的文件
      }
    }
    for (const cachedFile of this.mapCache.keys()) {
      if (!seenFiles.has(cachedFile)) {
        this.mapCache.delete(cachedFile);
      }
    }
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return docs;
  }

  private toMapSummary(doc: MindMapDocument): MapSummary {
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    return {
      conversationId: doc.conversationId,
      title: doc.title,
      updatedAt: doc.updatedAt,
      nodeCount: nodes.length,
      workspacePath: normalizeWorkspacePath(doc.workspacePath),
      parentConversationId: doc.parentConversationId,
      tags: doc.tags,
      issueCount: nodes.filter((n) => n.status === 'issue').length,
      starredCount: nodes.filter((n) => Boolean(n.starred)).length,
    };
  }

  listMaps(): MapSummary[] {
    return this.readAllMaps().map((doc) => this.toMapSummary(doc));
  }

  assignWorkspace(conversationIds: string[], workspacePath: string): number {
    const normWs = normalizeWorkspacePath(workspacePath);
    if (!normWs) return 0;
    let updated = 0;
    for (const convId of conversationIds) {
      const doc = this.getMap(convId);
      if (!doc) continue;
      if (workspaceCompareKey(doc.workspacePath) === workspaceCompareKey(normWs)) continue;
      this.saveMap(
        {
          ...doc,
          workspacePath: normWs,
        },
        { recordHistory: false },
      );
      updated += 1;
    }
    return updated;
  }

  buildWorkspaceMap(options?: {
    workspacePath?: string;
    allWorkspaces?: boolean;
    includedConversationIds?: string[];
    tags?: string[];
    includeUncategorized?: boolean;
  }): WorkspaceMapResult {
    const allDocs = this.readAllMaps();
    const workspaceMap = new Map<string, string>();
    for (const doc of allDocs) {
      const norm = normalizeWorkspacePath(doc.workspacePath);
      if (norm) {
        const key = workspaceCompareKey(norm);
        if (!workspaceMap.has(key)) {
          workspaceMap.set(key, norm);
        }
      }
    }
    const availableWorkspaces = Array.from(workspaceMap.values());

    const isAllWorkspaces =
      Boolean(options?.allWorkspaces) || options?.workspacePath === '__ALL__';

    // 确定目标工作空间：若显式指定全部工作空间则返回空路径，否则按 入参 -> 最近活跃会话 -> 首个可用工作空间 回退
    let targetWs = '';
    if (!isAllWorkspaces) {
      targetWs = normalizeWorkspacePath(options?.workspacePath) ?? '';
      if (!targetWs) {
        const lastActiveId = this.getLastActiveConversationId();
        const lastDoc = lastActiveId
          ? allDocs.find((d) => d.conversationId === lastActiveId)
          : undefined;
        targetWs =
          normalizeWorkspacePath(lastDoc?.workspacePath) ??
          availableWorkspaces[0] ??
          '';
      }
    }
    const targetKey = workspaceCompareKey(targetWs);
    const includeUncategorized = options?.includeUncategorized ?? targetKey === '';

    // 筛选属于当前工作空间（及可选未归类）的会话
    const workspaceDocs = allDocs.filter((doc) => {
      const docKey = workspaceCompareKey(doc.workspacePath);
      if (!docKey) return includeUncategorized;
      if (!targetKey) return true;
      return docKey === targetKey;
    });

    const sessions = workspaceDocs.map((d) => this.toMapSummary(d));
    const tagSet = new Set<string>();
    for (const s of sessions) {
      for (const t of s.tags ?? []) {
        tagSet.add(t);
      }
    }
    const allTags = Array.from(tagSet).sort();

    // 二次过滤：按勾选会话与标签过滤
    const includedIdSet =
      options?.includedConversationIds !== undefined
        ? new Set(options.includedConversationIds)
        : null;
    const filterTags = (options?.tags ?? []).map((t) => t.trim()).filter(Boolean);

    const includedDocs = workspaceDocs.filter((doc) => {
      if (includedIdSet && !includedIdSet.has(doc.conversationId)) {
        return false;
      }
      if (filterTags.length > 0) {
        const docTags = doc.tags ?? [];
        if (!filterTags.some((t) => docTags.includes(t))) {
          return false;
        }
      }
      return true;
    });

    const now = nowIso();
    const workspaceLabel = getWorkspaceLabel(targetWs);
    const aggregatedNodes: MindMapNode[] = [];
    let latestUpdatedAt = now;

    // 统计真实业务节点数（不含虚拟根节点与会话容器节点）
    let totalDetailNodes = 0;
    for (const doc of includedDocs) {
      if (doc.updatedAt && doc.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = doc.updatedAt;
      }
      const docRoot = doc.nodes.find((n) => n.id === 'root');
      const sessionNodeId = `conv:${doc.conversationId}`;
      const hasIssue = doc.nodes.some((n) => n.status === 'issue');
      const tagSummary = doc.tags?.length ? doc.tags.map((t) => `#${t}`).join(' ') : undefined;
      const summaryParts = [
        docRoot?.summary,
        tagSummary,
        `${doc.nodes.length} 节点`,
      ].filter(Boolean);

      aggregatedNodes.push({
        id: sessionNodeId,
        parentId: 'root',
        label: doc.title || '未命名会话',
        summary: summaryParts.join(' · '),
        status: hasIssue ? 'issue' : docRoot?.status ?? 'question',
        starred: docRoot?.starred ?? false,
        turnRefs: docRoot?.turnRefs ?? [],
        sourceConversationId: doc.conversationId,
        sourceNodeId: 'root',
        isSessionNode: true,
        sessionParentConversationId: doc.parentConversationId,
        forkedConversations: docRoot?.forkedConversations,
        createdAt: docRoot?.createdAt ?? doc.updatedAt ?? now,
        updatedAt: doc.updatedAt ?? now,
      });

      const localIdSet = new Set(doc.nodes.map((n) => n.id));
      for (const node of doc.nodes) {
        if (node.id === 'root') continue;
        totalDetailNodes += 1;
        const scopedId = `${doc.conversationId}::${node.id}`;
        const hasLocalParent =
          node.parentId && node.parentId !== 'root' && localIdSet.has(node.parentId);
        const scopedParentId = hasLocalParent
          ? `${doc.conversationId}::${node.parentId}`
          : sessionNodeId;

        aggregatedNodes.push({
          ...node,
          id: scopedId,
          parentId: scopedParentId,
          sourceConversationId: doc.conversationId,
          sourceNodeId: node.id,
        });
      }
    }

    const rootNode: MindMapNode = {
      id: 'root',
      parentId: null,
      label: workspaceLabel,
      summary: `已聚合 ${includedDocs.length}/${workspaceDocs.length} 个会话 · 共 ${totalDetailNodes} 个主题节点`,
      status: aggregatedNodes.some((n) => n.status === 'issue') ? 'issue' : 'question',
      starred: false,
      turnRefs: [],
      createdAt: now,
      updatedAt: latestUpdatedAt,
    };

    const virtualDoc: MindMapDocument = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      conversationId: `workspace:${targetKey || 'all'}`,
      title: workspaceLabel,
      workspacePath: targetWs || undefined,
      version: 1,
      updatedAt: latestUpdatedAt,
      nodes: [rootNode, ...aggregatedNodes],
    };

    return {
      workspacePath: targetWs,
      workspaceLabel,
      document: virtualDoc,
      sessions,
      availableWorkspaces,
      allTags,
      totalSessions: workspaceDocs.length,
      includedSessions: includedDocs.length,
    };
  }

  applyOperations(
    conversationId: string,
    operations: MindMapOperation[],
    title?: string,
    meta?: DocumentMetaPatch,
  ): MindMapDocument {
    const doc = this.getOrCreateMap(conversationId, title, meta);
    const hasDelete = operations.some((op) => op.op === 'delete');
    if (hasDelete) {
      this.saveSnapshot(doc, 'delete');
    }

    const now = nowIso();
    const nodeMap = new Map<string, MindMapNode>(doc.nodes.map((n) => [n.id, { ...n }]));

    if (title && title.trim()) {
      const root = nodeMap.get('root');
      const rootProtected = root && (root.locked || root.editedBy === 'user');
      if (!rootProtected) {
        doc.title = title.trim();
        if (root) {
          root.label = title.trim();
          root.updatedAt = now;
        }
      }
    }

    const pendingAddIds = new Set<string>();
    for (const op of operations) {
      if (op.op === 'add' && op.id.trim()) {
        pendingAddIds.add(op.id.trim());
      }
    }

    for (const op of operations) {
      if (op.op === 'add') {
        const id = op.id.trim();
        if (!id) continue;
        const existing = nodeMap.get(id);
        if (existing?.locked) {
          // 锁定节点禁止被 AI 覆盖
          continue;
        }
        const isRoot = id === 'root';
        let parentId: string | null = isRoot ? null : op.parentId ?? existing?.parentId ?? 'root';
        if (!isRoot && parentId) {
          if (parentId === id) {
            parentId = existing?.parentId && existing.parentId !== id ? existing.parentId : 'root';
          } else if (!nodeMap.has(parentId) && !pendingAddIds.has(parentId)) {
            parentId = 'root';
          } else if (existing && nodeMap.has(parentId) && this.isDescendant(nodeMap, parentId, id)) {
            parentId = existing.parentId ?? 'root';
          }
        }
        const isUserEdited = existing?.editedBy === 'user';
        const node: MindMapNode = {
          ...(existing ?? {}),
          id,
          parentId,
          label: isUserEdited ? existing.label : op.label.trim() || existing?.label || id,
          summary:
            isUserEdited && existing.summary
              ? existing.summary
              : op.summary !== undefined
                ? op.summary
                : existing?.summary,
          status: op.status ?? existing?.status ?? 'question',
          starred: isUserEdited ? Boolean(existing.starred) : op.starred ?? existing?.starred ?? false,
          editedBy: existing?.editedBy ?? 'ai',
          turnRefs: mergeTurnRefs(existing?.turnRefs, op.turnRefs),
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
        if (existing.locked) {
          // Locked node is completely protected from AI updates
          continue;
        }
        const isUserEdited = existing.editedBy === 'user';
        if (op.label !== undefined && !isUserEdited) {
          existing.label = op.label.trim() || existing.label;
        }
        if (op.summary !== undefined && (!isUserEdited || !existing.summary)) {
          existing.summary = op.summary;
        }
        if (op.status !== undefined) {
          existing.status = op.status;
        }
        if (op.starred !== undefined && !isUserEdited) {
          existing.starred = op.starred;
        }
        if (op.turnRefs !== undefined) {
          existing.turnRefs = mergeTurnRefs(existing.turnRefs, op.turnRefs);
        }
        existing.updatedAt = now;
        if (existing.id === 'root') {
          doc.title = existing.label;
        }
      } else if (op.op === 'move') {
        if (op.id === 'root') continue;
        const node = nodeMap.get(op.id);
        if (!node || node.locked || !nodeMap.has(op.newParentId)) continue;
        if (op.id === op.newParentId) continue;
        if (this.isDescendant(nodeMap, op.newParentId, op.id)) continue;
        node.parentId = op.newParentId;
        node.updatedAt = now;
      } else if (op.op === 'delete') {
        if (op.id === 'root') continue;
        const target = nodeMap.get(op.id);
        if (!target || target.locked || target.editedBy === 'user') continue;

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

        // Preserve any locked or user-edited descendants by re-attaching them to a surviving parent
        const fallbackParent =
          target.parentId && !toDelete.has(target.parentId) ? target.parentId : 'root';
        for (const delId of toDelete) {
          const candidate = nodeMap.get(delId);
          if (candidate && (candidate.locked || candidate.editedBy === 'user')) {
            candidate.parentId = fallbackParent;
            candidate.updatedAt = now;
            continue;
          }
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
    meta?: DocumentMetaPatch,
  ): MindMapDocument {
    const existing = this.getMap(conversationId);
    if (existing) {
      this.saveSnapshot(existing, 'rebuild');
    }

    const existingById = new Map<string, MindMapNode>(
      (existing?.nodes ?? []).map((n) => [n.id, n]),
    );
    const now = nowIso();
    const seenIds = new Set<string>();

    const nodes: MindMapNode[] = rawNodes.map((n) => {
      seenIds.add(n.id);
      const prev = existingById.get(n.id);
      const isLocked = Boolean(prev?.locked);
      const isUserEdited = prev?.editedBy === 'user';

      if (isLocked && prev) {
        return {
          ...prev,
          parentId: n.id === 'root' ? null : prev.parentId ?? n.parentId ?? 'root',
          turnRefs: mergeTurnRefs(prev.turnRefs, n.turnRefs),
          updatedAt: now,
        };
      }

      return {
        id: n.id,
        parentId: n.id === 'root' ? null : n.parentId ?? 'root',
        label: isUserEdited && prev ? prev.label : n.label.trim() || n.id,
        summary: isUserEdited && prev?.summary ? prev.summary : n.summary,
        status: n.status ?? prev?.status ?? 'question',
        starred: isUserEdited && prev ? Boolean(prev.starred) : n.starred ?? prev?.starred ?? false,
        order: prev?.order,
        editedBy: prev?.editedBy ?? 'ai',
        locked: prev?.locked,
        turnRefs: mergeTurnRefs(prev?.turnRefs, n.turnRefs),
        fileRefs: prev?.fileRefs,
        sourceConversationId: prev?.sourceConversationId,
        forkedConversations: prev?.forkedConversations,
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
      };
    });

    // Re-attach any locked nodes that AI omitted during rebuild
    for (const prev of existingById.values()) {
      if (prev.locked && !seenIds.has(prev.id)) {
        nodes.push({
          ...prev,
          parentId: prev.id === 'root' ? null : prev.parentId && seenIds.has(prev.parentId) ? prev.parentId : 'root',
          updatedAt: now,
        });
        seenIds.add(prev.id);
      }
    }

    if (!nodes.some((n) => n.id === 'root')) {
      const prevRoot = existingById.get('root');
      nodes.unshift({
        id: 'root',
        parentId: null,
        label:
          prevRoot && (prevRoot.locked || prevRoot.editedBy === 'user')
            ? prevRoot.label
            : title.trim() || '当前对话',
        summary: prevRoot?.summary,
        status: prevRoot?.status ?? 'question',
        starred: prevRoot?.starred ?? false,
        editedBy: prevRoot?.editedBy ?? 'ai',
        locked: prevRoot?.locked,
        turnRefs: prevRoot?.turnRefs ?? [],
        forkedConversations: prevRoot?.forkedConversations,
        createdAt: prevRoot?.createdAt ?? now,
        updatedAt: now,
      });
    }

    const rootNode = nodes.find((n) => n.id === 'root');
    const doc: MindMapDocument = {
      schemaVersion: existing?.schemaVersion ?? CURRENT_SCHEMA_VERSION,
      conversationId,
      title:
        rootNode && (rootNode.locked || rootNode.editedBy === 'user')
          ? rootNode.label
          : title.trim() || rootNode?.label || '当前对话',
      workspacePath: normalizeWorkspacePath(meta?.workspacePath) ?? existing?.workspacePath,
      parentConversationId: meta?.parentConversationId?.trim() || existing?.parentConversationId,
      tags: mergeTags(existing?.tags, meta?.tags),
      version: existing?.version ?? 0,
      updatedAt: now,
      nodes,
      relations: existing?.relations,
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
        editedBy: 'ai',
        turnRefs: [],
        createdAt: now,
        updatedAt: now,
      });
    }

    // 确保 root 无父节点，其余节点父级有效且不存在自环
    for (const node of byId.values()) {
      if (node.id === 'root') {
        node.parentId = null;
      } else if (!node.parentId || !byId.has(node.parentId) || node.parentId === node.id) {
        node.parentId = 'root';
      }
    }

    // 从 root 做可达性扫描，自动打破多节点孤立环并保留环下子树层级
    const markReachable = (): Set<string> => {
      const childrenByParent = new Map<string, string[]>();
      for (const n of byId.values()) {
        if (!n.parentId) continue;
        const list = childrenByParent.get(n.parentId) ?? [];
        list.push(n.id);
        childrenByParent.set(n.parentId, list);
      }
      const reachable = new Set<string>(['root']);
      const queue = ['root'];
      while (queue.length > 0) {
        const currId = queue.shift()!;
        for (const childId of childrenByParent.get(currId) ?? []) {
          if (!reachable.has(childId)) {
            reachable.add(childId);
            queue.push(childId);
          }
        }
      }
      return reachable;
    };

    let reachable = markReachable();
    if (reachable.size < byId.size) {
      for (const node of byId.values()) {
        if (reachable.has(node.id)) continue;
        // 沿父链上溯定位环路入口，将该环节点挂回 root 以连通整棵分量
        let curr: MindMapNode = node;
        const trace = new Set<string>([curr.id]);
        while (curr.parentId && byId.has(curr.parentId)) {
          if (trace.has(curr.parentId)) {
            curr.parentId = 'root';
            break;
          }
          trace.add(curr.parentId);
          curr = byId.get(curr.parentId)!;
          if (reachable.has(curr.id)) {
            break;
          }
        }
        if (!reachable.has(curr.id) && curr.parentId !== 'root') {
          curr.parentId = 'root';
        }
        reachable = markReachable();
        if (reachable.size === byId.size) break;
      }
    }

    const result: MindMapDocument = {
      schemaVersion: doc.schemaVersion ?? CURRENT_SCHEMA_VERSION,
      conversationId: doc.conversationId,
      title: doc.title || byId.get('root')!.label,
      version: doc.version || 1,
      updatedAt: doc.updatedAt || now,
      nodes: Array.from(byId.values()),
    };

    if (doc.workspacePath !== undefined) result.workspacePath = doc.workspacePath;
    if (doc.parentConversationId !== undefined) result.parentConversationId = doc.parentConversationId;
    if (doc.tags !== undefined) result.tags = doc.tags;
    if (doc.relations !== undefined) result.relations = doc.relations;

    return result;
  }
}
