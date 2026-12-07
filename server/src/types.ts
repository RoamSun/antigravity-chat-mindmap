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

export interface AddNodeOp {
  op: 'add';
  id: string;
  parentId?: string | null;
  label: string;
  summary?: string;
  status?: NodeStatus;
  starred?: boolean;
  turnRefs?: number[];
}

export interface UpdateNodeOp {
  op: 'update';
  id: string;
  label?: string;
  summary?: string;
  status?: NodeStatus;
  starred?: boolean;
  turnRefs?: number[];
}

export interface MoveNodeOp {
  op: 'move';
  id: string;
  newParentId: string;
}

export interface DeleteNodeOp {
  op: 'delete';
  id: string;
}

export type MindMapOperation = AddNodeOp | UpdateNodeOp | MoveNodeOp | DeleteNodeOp;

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

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}
