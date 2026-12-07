export type NodeStatus = 'question' | 'conclusion' | 'issue';

export interface ForkRecord {
  conversationId: string;
  title: string;
  createdAt: string;
}

export interface NodeRelation {
  fromId: string;
  toId: string;
  label?: string;
}

export interface MindMapNode {
  id: string;
  parentId: string | null;
  label: string;
  summary?: string;
  status: NodeStatus;
  starred?: boolean;
  order?: number;
  editedBy?: 'ai' | 'user';
  locked?: boolean;
  turnRefs?: number[];
  fileRefs?: string[];
  sourceConversationId?: string;
  sourceNodeId?: string;
  isSessionNode?: boolean;
  sessionParentConversationId?: string;
  forkedConversations?: ForkRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface MindMapDocument {
  schemaVersion?: number;
  conversationId: string;
  title: string;
  workspacePath?: string;
  parentConversationId?: string;
  tags?: string[];
  version: number;
  updatedAt: string;
  nodes: MindMapNode[];
  relations?: NodeRelation[];
}

export interface MapSummary {
  conversationId: string;
  title: string;
  updatedAt: string;
  nodeCount: number;
  workspacePath?: string;
  parentConversationId?: string;
  tags?: string[];
  issueCount?: number;
  starredCount?: number;
}

export type ScopeMode = 'session' | 'workspace';

export interface WorkspaceMapResult {
  workspacePath: string;
  workspaceLabel: string;
  document: MindMapDocument;
  sessions: MapSummary[];
  availableWorkspaces: string[];
  allTags: string[];
  totalSessions: number;
  includedSessions: number;
}

export interface TurnDetail {
  turnIndex: number;
  userMessage: string;
  assistantMessage: string;
  createdAt?: string;
}

export interface TranscriptMeta {
  transcriptFound: boolean;
  totalTurns: number;
}

export type MapResolveSource = 'explicit' | 'fallback' | 'manual';

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

export type ViewMode = 'canvas' | 'outline';
export type StatusFilter = 'all' | NodeStatus;

export const STATUS_META: Record<
  NodeStatus,
  { label: string; shortLabel: string; color: string; bg: string }
> = {
  question: {
    label: '提问 / 探索',
    shortLabel: '提问',
    color: 'var(--mm-status-question, #3b82f6)',
    bg: 'var(--mm-status-question-bg, rgba(59, 130, 246, 0.14))',
  },
  conclusion: {
    label: '已定结论',
    shortLabel: '结论',
    color: 'var(--mm-status-conclusion, #10b981)',
    bg: 'var(--mm-status-conclusion-bg, rgba(16, 185, 129, 0.14))',
  },
  issue: {
    label: '待解决 / 风险',
    shortLabel: '待解决',
    color: 'var(--mm-status-issue, #f59e0b)',
    bg: 'var(--mm-status-issue-bg, rgba(245, 158, 11, 0.16))',
  },
};
