import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  Download,
  FileImage,
  FileText,
  Filter,
  FolderKanban,
  GitBranch,
  History,
  Image as ImageIcon,
  Layers,
  ListTree,
  MessageSquare,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Undo2,
  X,
} from 'lucide-react';
import type { HostCapabilitiesState } from './DetailDrawer';
import type {
  HistoryState,
  MapSummary,
  MindMapDocument,
  ScopeMode,
  StatusFilter,
  ViewMode,
  WorkspaceMapResult,
} from '../types';

export type AiActionType = 'sync' | 'rebuild' | 'backfill';

interface ToolbarProps {
  scopeMode: ScopeMode;
  onScopeModeChange: (mode: ScopeMode) => void;
  workspaceData: WorkspaceMapResult | null;
  selectedWorkspacePath: string;
  onSelectWorkspacePath: (wsPath: string) => void;
  includedSessionIds: string[] | null;
  onToggleSessionIncluded: (conversationId: string) => void;
  onSelectAllSessions: (ids: string[] | null) => void;
  selectedTags: string[];
  onToggleWorkspaceTag: (tag: string) => void;
  includeUncategorized: boolean;
  onToggleIncludeUncategorized: () => void;
  onAssignUncategorizedToWorkspace: () => void;
  uncategorizedCount: number;

  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  autoFollow: boolean;
  onToggleAutoFollow: () => void;
  loading: boolean;
  onRefresh: () => void;
  aiActionPending: AiActionType | null;
  confirmRebuild: boolean;
  rebuildBtnRef: RefObject<HTMLButtonElement | null>;
  onSyncClick: () => void;
  onRebuildClick: () => void;
  onBackfillClick: () => void;
  capabilities: HostCapabilitiesState;
  connState: 'connecting' | 'connected' | 'standalone';

  doc: MindMapDocument | null;
  mapOptions: MapSummary[];
  onSelectMap: (conversationId: string) => void;

  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  statusFilter: StatusFilter;
  onStatusFilterChange: (status: StatusFilter) => void;
  onlyStarred: boolean;
  onToggleOnlyStarred: () => void;
  isFiltering: boolean;
  matchedCount: number;
  onResetFilters: () => void;

  onAddNode: () => void;
  historyState: HistoryState;
  historyBusy: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onExportMarkdown: () => void;
  onCopyMarkdown: () => void;
  onExportSvg: () => void;
  onExportPng: () => void;
}

function formatMapTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${mm}/${dd}`;
}

const STATUS_PILLS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'question', label: '提问' },
  { value: 'conclusion', label: '结论' },
  { value: 'issue', label: '待解决' },
];

/**
 * 顶部工具栏：集成视图切换、AI 同步/重整、历史导图切换、搜索过滤、新增节点与多格式导出。
 */
export default function Toolbar({
  scopeMode,
  onScopeModeChange,
  workspaceData,
  selectedWorkspacePath,
  onSelectWorkspacePath,
  includedSessionIds,
  onToggleSessionIncluded,
  onSelectAllSessions,
  selectedTags,
  onToggleWorkspaceTag,
  includeUncategorized,
  onToggleIncludeUncategorized,
  onAssignUncategorizedToWorkspace,
  uncategorizedCount,
  viewMode,
  onViewModeChange,
  autoFollow,
  onToggleAutoFollow,
  loading,
  onRefresh,
  aiActionPending,
  confirmRebuild,
  rebuildBtnRef,
  onSyncClick,
  onRebuildClick,
  onBackfillClick,
  capabilities,
  connState,
  doc,
  mapOptions,
  onSelectMap,
  searchQuery,
  onSearchQueryChange,
  statusFilter,
  onStatusFilterChange,
  onlyStarred,
  onToggleOnlyStarred,
  isFiltering,
  matchedCount,
  onResetFilters,
  onAddNode,
  historyState,
  historyBusy,
  onUndo,
  onRedo,
  onExportMarkdown,
  onCopyMarkdown,
  onExportSvg,
  onExportPng,
}: ToolbarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [wsFilterOpen, setWsFilterOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);

  const switcherRef = useRef<HTMLDivElement | null>(null);
  const wsFilterRef = useRef<HTMLDivElement | null>(null);
  const exportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!switcherOpen && !wsFilterOpen && !exportOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (switcherOpen && switcherRef.current && !switcherRef.current.contains(target)) {
        setSwitcherOpen(false);
      }
      if (wsFilterOpen && wsFilterRef.current && !wsFilterRef.current.contains(target)) {
        setWsFilterOpen(false);
      }
      if (exportOpen && exportRef.current && !exportRef.current.contains(target)) {
        setExportOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSwitcherOpen(false);
        setWsFilterOpen(false);
        setExportOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [switcherOpen, wsFilterOpen, exportOpen]);

  const isWorkspace = scopeMode === 'workspace';
  const canSendAiMessage = connState === 'standalone' || capabilities.message;
  const aiBusy = Boolean(aiActionPending);
  const activeFilterCount = (statusFilter !== 'all' ? 1 : 0) + (onlyStarred ? 1 : 0);
  const showFilterRow = filterOpen || activeFilterCount > 0;

  return (
    <div className="toolbar">
      {/* 第 1 行：视角切换（单会话/工作区）+ 视图切换（导图/大纲）+ 右侧操作 */}
      <div className="toolbar-row" style={{ justifyContent: 'space-between', gap: 4 }}>
        <div className="toolbar-left-switches">
          <div className="segmented" role="tablist" aria-label="范围视角切换">
            <button
              type="button"
              className={!isWorkspace ? 'active' : ''}
              onClick={() => onScopeModeChange('session')}
              title="查看当前单会话思维导图"
            >
              <MessageSquare size={12} />
              <span>会话</span>
            </button>
            <button
              type="button"
              className={isWorkspace ? 'active' : ''}
              onClick={() => onScopeModeChange('workspace')}
              disabled={connState !== 'standalone' && !capabilities.serverTools}
              title="聚合查看整个工作空间下的跨会话总图"
            >
              <FolderKanban size={12} />
              <span>工作区</span>
            </button>
          </div>

          <div className="segmented" role="tablist" aria-label="视图切换">
            <button
              type="button"
              className={viewMode === 'canvas' ? 'active' : ''}
              onClick={() => onViewModeChange('canvas')}
              title="横向导图画布"
            >
              <GitBranch size={12} />
            </button>
            <button
              type="button"
              className={viewMode === 'outline' ? 'active' : ''}
              onClick={() => onViewModeChange('outline')}
              title="垂直大纲视图"
            >
              <ListTree size={12} />
            </button>
          </div>
        </div>

        <div className="toolbar-actions">
          {!isWorkspace && (
            <>
              <button
                type="button"
                className="icon-btn"
                onClick={onSyncClick}
                disabled={aiBusy || !canSendAiMessage}
                title={
                  canSendAiMessage
                    ? '一键同步：让 AI 增量补齐当前对话遗漏节点'
                    : '当前宿主不支持向对话发送消息'
                }
              >
                <Sparkles size={12} className={aiActionPending === 'sync' ? 'spin' : undefined} />
                <span>{aiActionPending === 'sync' ? '同步中' : '同步'}</span>
              </button>

              <button
                ref={rebuildBtnRef}
                type="button"
                className={`icon-btn${confirmRebuild ? ' confirm-warning' : ''}`}
                onClick={onRebuildClick}
                disabled={aiBusy || !canSendAiMessage}
                title={
                  !canSendAiMessage
                    ? '当前宿主不支持向对话发送消息'
                    : confirmRebuild
                      ? '再次点击确认执行全量重整（服务端会自动保留历史快照）'
                      : '全量重整：让 AI 重新归纳整棵思维导图结构'
                }
              >
                <Layers size={12} className={aiActionPending === 'rebuild' ? 'spin' : undefined} />
                <span>
                  {aiActionPending === 'rebuild'
                    ? '重整中'
                    : confirmRebuild
                      ? '确认?'
                      : '重整'}
                </span>
              </button>
            </>
          )}

          <button
            type="button"
            className={`icon-btn icon-only${autoFollow ? ' active' : ''}`}
            onClick={onToggleAutoFollow}
            aria-label={autoFollow ? '关闭增量更新自动居中' : '开启增量更新自动居中'}
            title={
              autoFollow
                ? '增量更新自动居中已开启（点击关闭）'
                : '增量更新自动居中已关闭（点击开启）'
            }
          >
            <Crosshair size={13} />
          </button>

          {capabilities.serverTools && (
            <button
              type="button"
              className="icon-btn icon-only"
              onClick={onRefresh}
              disabled={loading}
              aria-label="从服务端刷新导图"
              title="从服务端重新拉取最新导图"
            >
              <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            </button>
          )}
        </div>
      </div>

      {/* 第 2 行：会话切换器 或 工作空间筛选器 */}
      {!isWorkspace ? (
        <div className="map-switcher-wrap" ref={switcherRef}>
          <button
            type="button"
            className={`map-switcher-trigger${switcherOpen ? ' open' : ''}`}
            aria-haspopup="listbox"
            aria-expanded={switcherOpen}
            aria-label="切换历史对话导图"
            disabled={!doc || (connState !== 'standalone' && !capabilities.serverTools)}
            onClick={() => setSwitcherOpen((v) => !v)}
          >
            <span className="map-switcher-title">
              {doc ? doc.title : '等待加载导图...'}
            </span>
            {doc && (
              <span className="map-switcher-meta">
                {doc.nodes.length} 节点 · v{doc.version}
              </span>
            )}
            <ChevronDown
              size={14}
              className={`map-switcher-chevron${switcherOpen ? ' open' : ''}`}
            />
          </button>

          {switcherOpen && (
            <div className="map-switcher-menu" role="listbox" aria-label="历史导图列表">
              <div className="map-switcher-header">
                历史导图（{mapOptions.length}）
              </div>
              <div className="map-switcher-list">
                {mapOptions.map((item) => {
                  const isActive = item.conversationId === doc?.conversationId;
                  const timeStr = formatMapTime(item.updatedAt);
                  return (
                    <button
                      key={item.conversationId}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`map-switcher-item${isActive ? ' active' : ''}`}
                      onClick={() => {
                        setSwitcherOpen(false);
                        if (!isActive) {
                          onSelectMap(item.conversationId);
                        }
                      }}
                    >
                      <div className="map-switcher-item-main">
                        <span className="map-switcher-item-title">{item.title}</span>
                        <span className="map-switcher-item-sub">
                          {item.nodeCount} 节点{timeStr ? ` · ${timeStr}` : ''}
                          {item.tags?.length ? ` · #${item.tags[0]}` : ''}
                        </span>
                      </div>
                      {isActive && (
                        <Check
                          size={14}
                          style={{ color: 'var(--mm-accent)', flexShrink: 0 }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
              {mapOptions.length <= 1 && (
                <div className="map-switcher-foot">
                  在其他对话打开导图后可在此快速切换
                </div>
              )}
              <div className="map-switcher-actions">
                <button
                  type="button"
                  className="map-switcher-action-btn"
                  disabled={aiBusy || !canSendAiMessage}
                  onClick={() => {
                    setSwitcherOpen(false);
                    onBackfillClick();
                  }}
                >
                  <History size={13} className={aiActionPending === 'backfill' ? 'spin' : undefined} />
                  <span>
                    {aiActionPending === 'backfill' ? '正在回溯补图...' : '为左侧当前对话回溯补图'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="map-switcher-wrap" ref={wsFilterRef}>
          <button
            type="button"
            className={`map-switcher-trigger${wsFilterOpen ? ' open' : ''}`}
            aria-haspopup="dialog"
            aria-expanded={wsFilterOpen}
            aria-label="筛选工作空间与会话"
            onClick={() => setWsFilterOpen((v) => !v)}
          >
            <span className="map-switcher-title">
              工作区：{workspaceData?.workspaceLabel || '全部工作空间'}
            </span>
            <span className="map-switcher-meta">
              {workspaceData
                ? `${workspaceData.includedSessions}/${workspaceData.totalSessions} 会话 · ${Math.max(0, workspaceData.document.nodes.length - 1)} 节点`
                : '加载中...'}
            </span>
            <ChevronDown
              size={14}
              className={`map-switcher-chevron${wsFilterOpen ? ' open' : ''}`}
            />
          </button>

          {wsFilterOpen && workspaceData && (
            <div className="map-switcher-menu ws-filter-menu" role="dialog" aria-label="工作空间筛选">
              {workspaceData.availableWorkspaces.length > 0 && (
                <div className="ws-filter-section">
                  <div className="ws-filter-label">切换工作空间</div>
                  <select
                    className="ws-select"
                    value={selectedWorkspacePath || workspaceData.workspacePath || '__ALL__'}
                    onChange={(e) => onSelectWorkspacePath(e.target.value)}
                  >
                    {workspaceData.availableWorkspaces.map((ws) => (
                      <option key={ws} value={ws}>
                        {ws}
                      </option>
                    ))}
                    <option value="__ALL__">全部工作空间</option>
                  </select>
                </div>
              )}

              {workspaceData.allTags.length > 0 && (
                <div className="ws-filter-section">
                  <div className="ws-filter-label">按标签筛选</div>
                  <div className="ws-tag-list">
                    {workspaceData.allTags.map((tag) => {
                      const active = selectedTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`pill${active ? ' active' : ''}`}
                          onClick={() => onToggleWorkspaceTag(tag)}
                        >
                          #{tag}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="ws-filter-section">
                <div className="ws-filter-header-row">
                  <span className="ws-filter-label">
                    包含会话（{workspaceData.includedSessions}/{workspaceData.sessions.length}）
                  </span>
                  <div className="ws-filter-quick-actions">
                    <button
                      type="button"
                      className="filter-reset-link"
                      onClick={() => onSelectAllSessions(null)}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      className="filter-reset-link"
                      onClick={() =>
                        onSelectAllSessions(
                          workspaceData.sessions
                            .filter((s) => (s.issueCount ?? 0) > 0)
                            .map((s) => s.conversationId),
                        )
                      }
                    >
                      仅含待解决
                    </button>
                  </div>
                </div>

                <div className="map-switcher-list ws-session-list">
                  {workspaceData.sessions.map((s) => {
                    const checked =
                      includedSessionIds === null ||
                      includedSessionIds.includes(s.conversationId);
                    return (
                      <label key={s.conversationId} className="ws-session-item">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleSessionIncluded(s.conversationId)}
                        />
                        <div className="map-switcher-item-main">
                          <span className="map-switcher-item-title">
                            {s.title}
                            {s.parentConversationId ? ' (分叉)' : ''}
                          </span>
                          <span className="map-switcher-item-sub">
                            {s.nodeCount} 节点
                            {(s.issueCount ?? 0) > 0 ? ` · ${s.issueCount} 待解决` : ''}
                            {!s.workspacePath ? ' · 未归类' : ''}
                          </span>
                        </div>
                      </label>
                    );
                  })}
                  {workspaceData.sessions.length === 0 && (
                    <div className="map-switcher-foot">当前工作空间暂无会话导图</div>
                  )}
                </div>
              </div>

              <div className="ws-filter-footer">
                <label className="ws-uncategorized-toggle">
                  <input
                    type="checkbox"
                    checked={includeUncategorized}
                    onChange={onToggleIncludeUncategorized}
                  />
                  <span>包含未归类历史会话（{uncategorizedCount}）</span>
                </label>
                {uncategorizedCount > 0 &&
                  (selectedWorkspacePath || workspaceData.workspacePath) &&
                  selectedWorkspacePath !== '__ALL__' && (
                    <button
                      type="button"
                      className="filter-reset-link"
                      onClick={onAssignUncategorizedToWorkspace}
                    >
                      一键归类到此工作区
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 第 3 行：搜索框 + 筛选 + 新增节点 + 导出 */}
      <div className="toolbar-row">
        <div className="search-box">
          <Search size={12} className="search-icon" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder="搜索节点标题或摘要..."
            aria-label="搜索节点"
            disabled={!doc}
          />
          {searchQuery && (
            <button
              type="button"
              className="search-clear"
              onClick={() => onSearchQueryChange('')}
              aria-label="清空搜索"
              title="清空搜索"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <button
          type="button"
          className="icon-btn icon-only"
          onClick={onUndo}
          disabled={isWorkspace || !doc || historyBusy || !historyState.canUndo}
          aria-label="返回前一步"
          title={
            isWorkspace
              ? '工作空间聚合视图为只读总览'
              : historyState.canUndo
                ? `返回前一步 / 撤销 (Ctrl+Z)，可撤销 ${historyState.undoCount} 步`
                : '暂无可撤销的改动'
          }
        >
          <Undo2 size={13} />
        </button>

        <button
          type="button"
          className="icon-btn icon-only"
          onClick={onRedo}
          disabled={isWorkspace || !doc || historyBusy || !historyState.canRedo}
          aria-label="返回后一步"
          title={
            isWorkspace
              ? '工作空间聚合视图为只读总览'
              : historyState.canRedo
                ? `返回后一步 / 重做 (Ctrl+Y / Ctrl+Shift+Z)，可重做 ${historyState.redoCount} 步`
                : '暂无可重做的改动'
          }
        >
          <Redo2 size={13} />
        </button>

        <button
          type="button"
          className={`icon-btn icon-only filter-toggle-btn${showFilterRow ? ' active' : ''}`}
          onClick={() => setFilterOpen((v) => !v)}
          disabled={!doc}
          aria-label="展开或收起状态筛选"
          title="按状态或星标筛选节点"
        >
          <Filter size={13} />
          {activeFilterCount > 0 && <span className="filter-badge">{activeFilterCount}</span>}
        </button>

        <button
          type="button"
          className="icon-btn icon-only"
          onClick={onAddNode}
          disabled={isWorkspace || !doc}
          aria-label="新增子节点"
          title={
            isWorkspace
              ? '工作空间聚合视图不支持直接新增节点'
              : '在当前选中节点（默认根节点）下新增节点'
          }
        >
          <Plus size={14} />
        </button>

        <div className="dropdown-wrap" ref={exportRef}>
          <button
            type="button"
            className={`icon-btn icon-only${exportOpen ? ' active' : ''}`}
            onClick={() => setExportOpen((v) => !v)}
            disabled={!doc}
            aria-haspopup="menu"
            aria-expanded={exportOpen}
            aria-label="导出思维导图"
            title="导出为 Markdown / SVG / PNG"
          >
            <Download size={13} />
          </button>

          {exportOpen && (
            <div className="dropdown-menu" role="menu" aria-label="导出格式菜单">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportOpen(false);
                  onExportMarkdown();
                }}
              >
                <FileText size={13} />
                <span>导出 Markdown (.md)</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportOpen(false);
                  onCopyMarkdown();
                }}
              >
                <Copy size={13} />
                <span>复制 Markdown 大纲</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportOpen(false);
                  onExportSvg();
                }}
              >
                <FileImage size={13} />
                <span>导出 SVG 矢量图</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportOpen(false);
                  onExportPng();
                }}
              >
                <ImageIcon size={13} />
                <span>导出 PNG 高清图</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 可展开第 4 行：状态/星标筛选药丸与命中统计 */}
      {showFilterRow && (
        <div className="filter-pills">
          {STATUS_PILLS.map((pill) => (
            <button
              key={pill.value}
              type="button"
              className={`pill${statusFilter === pill.value ? ' active' : ''}`}
              onClick={() => onStatusFilterChange(pill.value)}
            >
              {pill.label}
            </button>
          ))}

          <button
            type="button"
            className={`pill${onlyStarred ? ' active' : ''}`}
            onClick={onToggleOnlyStarred}
            title="只显示星标节点"
          >
            <Star
              size={11}
              fill={onlyStarred ? 'var(--mm-star)' : 'none'}
              color={onlyStarred ? 'var(--mm-star)' : 'currentColor'}
            />
            <span>星标</span>
          </button>

          {isFiltering && (
            <div className="filter-meta">
              <span>命中 {matchedCount}</span>
              <button type="button" className="filter-reset-link" onClick={onResetFilters}>
                清空
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
