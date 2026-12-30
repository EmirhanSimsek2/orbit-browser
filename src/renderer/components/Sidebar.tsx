import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Cpu,
  Download,
  FolderPlus,
  Globe,
  KeyRound,
  Lock,
  Palette,
  Plus,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import type {
  BookmarkItem,
  DownloadItemState,
  FindResultState,
  MemoryStats,
  Tab,
  TabFolder,
  Workspace,
} from '../../shared/types';
import { getWorkspaceAccentPreview } from '../../shared/themeModel';
import { bookmarkUrlKey } from '../../shared/urlKey';
import { useStableCallback } from '../hooks';
import { useI18n } from '../i18n';
import { handleTabListKeys } from '../tabListKeys';
import { FolderRow } from './FolderRow';
import { DownloadProgressRing, type DownloadIndicatorState } from './DownloadIndicator';
import { MediaAccessButton, TabRow } from './TabRow';
import { BookmarksDrawer, DownloadsDrawer, HistoryDrawer, type HistoryView } from './SidebarDrawers';
import { WorkspaceIcon } from './WorkspaceIcon';

export const SIDEBAR_MIN_WIDTH = 204;
export const SIDEBAR_MAX_WIDTH = 360;

type DrawerId = 'downloads' | 'history' | 'bookmarks';

interface SidebarProps {
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  activeTab: Tab | null;
  folders: TabFolder[];
  tabs: Tab[];
  bookmarks: BookmarkItem[];
  width: number;
  collapsed: boolean;
  adBlockerEnabled: boolean;
  adBlockAllowlist: string[];
  activeTabPasswordCount: number;
  downloads: DownloadItemState[];
  downloadIndicator: DownloadIndicatorState;
  memory: MemoryStats | null;
  toast: string | null;
  findOpen: boolean;
  findFocusSeq: number;
  findQuery: string;
  findResult: FindResultState | null;
  folderCreateTrigger: number;
  drawerCommand?: { target: 'history' | 'downloads' | 'bookmarks'; mode?: 'toggle' | 'open'; seq: number } | null;
  onDownloadsDrawerChange?: (open: boolean) => void;
  onOpenOmnibar: () => void;
  onRequestNewTab: () => void;
  onFindQueryChange: (q: string) => void;
  onFindStep: (forward: boolean) => void;
  onCloseFind: () => void;
  onSelectWorkspace: (id: string) => void;
  onOpenNewWorkspace: () => void;
  onEditWorkspace: (ws: Workspace) => void;
  onOpenSettings: () => void;
  onSleepInactive: () => void;
  onToggleAdblockForCurrentSite: () => void;
  onStartResize: (e: React.MouseEvent) => void;
  onResizeTo: (width: number) => void;
  onToast?: (msg: string) => void;
}

function getHost(url?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

interface FindBarProps {
  query: string;
  result: FindResultState | null;
  focusSeq: number;
  onQueryChange: (q: string) => void;
  onStep: (forward: boolean) => void;
  onClose: () => void;
}

/** Focuses itself on mount, so it also works when the sidebar had to expand first. */
const FindBar: React.FC<FindBarProps> = ({ query, result, focusSeq, onQueryChange, onStep, onClose }) => {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  return (
    <div className="find-bar" role="search" aria-label={t('sidebar.findAria')}>
      <input
        ref={inputRef}
        className="find-input"
        value={query}
        aria-label={t('sidebar.findAria')}
        placeholder={t('sidebar.findPh')}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onStep(!e.shiftKey);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      />
      {query && result && (
        <span className="find-count" role="status">
          {result.matches > 0 ? `${result.activeMatchOrdinal}/${result.matches}` : '0/0'}
        </span>
      )}
      <button
        type="button"
        className="micro-btn"
        aria-label={t('sidebar.findPrevAria')}
        title={t('sidebar.findPrevTitle')}
        onClick={() => onStep(false)}
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        className="micro-btn"
        aria-label={t('sidebar.findNextAria')}
        title={t('sidebar.findNextTitle')}
        onClick={() => onStep(true)}
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        className="micro-btn"
        aria-label={t('sidebar.findCloseAria')}
        title={t('drawer.closeTitle')}
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
};

const SidebarImpl: React.FC<SidebarProps> = ({
  workspaces,
  activeWorkspace,
  activeTab,
  folders,
  tabs,
  bookmarks,
  width,
  collapsed,
  adBlockerEnabled,
  adBlockAllowlist,
  activeTabPasswordCount,
  downloads,
  downloadIndicator,
  memory,
  toast,
  findOpen,
  findFocusSeq,
  findQuery,
  findResult,
  folderCreateTrigger,
  drawerCommand,
  onDownloadsDrawerChange,
  onOpenOmnibar,
  onRequestNewTab,
  onFindQueryChange,
  onFindStep,
  onCloseFind,
  onSelectWorkspace,
  onOpenNewWorkspace,
  onEditWorkspace,
  onOpenSettings,
  onSleepInactive,
  onToggleAdblockForCurrentSite,
  onStartResize,
  onResizeTo,
  onToast,
}) => {
  const { t } = useI18n();
  const [drawer, setDrawer] = useState<'none' | DrawerId>('none');
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const drawerToggleRefs = useRef<Partial<Record<DrawerId, HTMLButtonElement | null>>>({});

  // Kept here, so a drawer opens again with the view and the search it had
  const [historyView, setHistoryView] = useState<HistoryView>({ tab: 'history', query: '' });
  const [bookmarkQuery, setBookmarkQuery] = useState('');

  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [dragWsId, setDragWsId] = useState<string | null>(null);
  const [dragOverWsId, setDragOverWsId] = useState<string | null>(null);

  useEffect(() => {
    if (folderCreateTrigger > 0) {
      setAddingFolder(true);
    }
  }, [folderCreateTrigger]);

  useEffect(() => {
    if (!drawerCommand) return;
    setDrawer((prev) =>
      drawerCommand.mode === 'open'
        ? drawerCommand.target
        : prev === drawerCommand.target
          ? 'none'
          : drawerCommand.target
    );
  }, [drawerCommand]);

  useEffect(() => {
    onDownloadsDrawerChange?.(!collapsed && drawer === 'downloads');
  }, [collapsed, drawer, onDownloadsDrawerChange]);

  // Opened from the keyboard: Escape has to reach the drawer
  useEffect(() => {
    if (drawerCommand && drawerCommand.target === drawer) drawerRef.current?.focus();
  }, [drawer, drawerCommand]);

  const closeDrawer = () => {
    if (drawer === 'none') return;
    drawerToggleRefs.current[drawer]?.focus(); // the focused element is about to disappear
    setDrawer('none');
  };
  const closeDrawerOnEscape = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape' || drawer === 'none' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    closeDrawer();
  };

  // Essentials run in normal sessions, so a private workspace neither shows nor opens them
  const essentialTabs = activeWorkspace.ephemeral ? [] : tabs.filter((t) => t.essential);
  const wsTabs = tabs.filter((t) => t.workspaceId === activeWorkspace.id && !t.essential);
  const pinnedTabs = wsTabs.filter((t) => t.pinned);
  const wsFolders = folders.filter((f) => f.workspaceId === activeWorkspace.id);
  const rootRegularTabs = wsTabs.filter((t) => !t.pinned && !t.folderId);

  // Each tab list has one Tab stop: the active tab, or the first one when the active tab is not in that list
  const listedTabs = [
    ...pinnedTabs,
    ...(collapsed
      ? wsTabs.filter((t) => !t.pinned)
      : [
          ...wsFolders.flatMap((f) => (f.collapsed ? [] : wsTabs.filter((t) => !t.pinned && t.folderId === f.id))),
          ...rootRegularTabs,
        ]),
  ];
  const tabStopOf = (list: Tab[]) => (list.find((t) => t.id === activeWorkspace.activeTabId) ?? list[0])?.id;
  const listTabStop = tabStopOf(listedTabs);
  const essentialTabStop = tabStopOf(essentialTabs);

  const isHttps = (activeTab?.url || '').startsWith('https://');
  const currentHost = getHost(activeTab?.url);
  const isSiteAllowlisted = Boolean(currentHost && adBlockAllowlist.includes(currentHost));
  const dlPhase = downloadIndicator.phase;
  const dlUnread = downloadIndicator.unread;
  const activeUrl = activeTab?.url ?? '';
  const isActiveBookmarked = useMemo(() => {
    if (!activeUrl) return false;
    const key = bookmarkUrlKey(activeUrl);
    return bookmarks.some(
      (b) =>
        (b.workspaceId === null || b.workspaceId === activeWorkspace.id) && bookmarkUrlKey(b.url) === key
    );
  }, [bookmarks, activeUrl, activeWorkspace.id]);

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    await window.orbit.createFolder(activeWorkspace.id, clean);
    setNewFolderName('');
    setAddingFolder(false);
  };

  const handleTabDragStart = useStableCallback((tab: Tab, e: React.DragEvent) => {
    setDragTabId(tab.id);
    e.dataTransfer.setData('text/x-orbit-tab', tab.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  const handleTabDragOver = useStableCallback((tab: Tab, e: React.DragEvent) => {
    if (dragTabId && dragTabId !== tab.id) {
      e.preventDefault();
      setDragOverTabId(tab.id);
    }
  });
  const handleTabDragLeave = useStableCallback((tab: Tab) => {
    if (dragOverTabId === tab.id) setDragOverTabId(null);
  });
  const handleTabDragEnd = useStableCallback(() => {
    setDragTabId(null);
    setDragOverTabId(null);
    setDragOverFolderId(null);
  });
  // The dropped tab takes the place of the target, which includes the target's folder (or none)
  const handleTabDrop = useStableCallback(async (target: Tab, e: React.DragEvent) => {
    e.preventDefault();
    const dragged = tabs.find((t) => t.id === dragTabId);
    handleTabDragEnd();
    if (!dragged || dragged.id === target.id) return;
    const targetFolder = target.folderId ?? null;
    try {
      if (!dragged.pinned && !target.pinned && (dragged.folderId ?? null) !== targetFolder) {
        await window.orbit.setTabFolder(dragged.id, targetFolder);
      }
      await window.orbit.reorderTab(dragged.id, target.id);
    } catch {
      onToast?.(t('sidebar.moveTabErr'));
    }
  });

  const renderTabRow = (tab: Tab, indented = false) => (
    <TabRow
      key={tab.id}
      tab={tab}
      collapsed={collapsed}
      indented={indented}
      isActive={activeWorkspace.activeTabId === tab.id}
      isTabStop={tab.id === listTabStop}
      isInSplit={Boolean(activeWorkspace.splitTabIds?.includes(tab.id))}
      isDragOver={dragOverTabId === tab.id}
      onDragStart={handleTabDragStart}
      onDragOver={handleTabDragOver}
      onDragLeave={handleTabDragLeave}
      onDrop={handleTabDrop}
      onDragEnd={handleTabDragEnd}
    />
  );

  return (
    <>
      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''}`}
        aria-label={t('sidebar.ariaLabel')}
        style={{ width: collapsed ? 58 : width }}
      >
        {/* Integrated Pill URL Bar — opens Zen Floating Omnibar */}
        {!collapsed && (
          <div className="url-bar">
            <button
              type="button"
              className="url-open"
              aria-label={activeUrl ? t('sidebar.urlOpenAria', { url: activeUrl }) : t('omnibar.searchAria')}
              aria-haspopup="dialog"
              title={`${t('omnibar.searchAria')} (Ctrl+L)`}
              onClick={onOpenOmnibar}
            >
              <span className={`url-lock ${isHttps ? 'is-secure' : ''}`}>
                {isHttps ? <Lock size={12} /> : <Globe size={12} />}
              </span>
              <span className={`url-text ${activeUrl ? '' : 'is-placeholder'}`}>
                {activeUrl || t('sidebar.urlPlaceholder')}
              </span>
            </button>
            {activeTab?.url && (
              <>
                <MediaAccessButton tab={activeTab} className="micro-btn is-accent" />
                {activeTabPasswordCount > 0 && (
                  <button
                    type="button"
                    className="micro-btn is-accent"
                    aria-label={t('sidebar.showPwAria')}
                    title={t('sidebar.showPwTitle', { count: activeTabPasswordCount })}
                    onClick={() => void window.orbit.showActiveTabPasswords()}
                  >
                    <KeyRound size={12} />
                  </button>
                )}
                <button
                  type="button"
                  className={`micro-btn ${isActiveBookmarked ? 'is-accent' : ''}`}
                  aria-label={t(isActiveBookmarked ? 'sidebar.removeBmAria' : 'sidebar.addBmAria')}
                  title={t(isActiveBookmarked ? 'sidebar.removeBmTitle' : 'sidebar.addBmTitle')}
                  onClick={() => void window.orbit.toggleBookmark()}
                >
                  <Star size={12} fill={isActiveBookmarked ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="micro-btn"
                  aria-label={t('sidebar.devToolsAria')}
                  title={t('sidebar.devToolsTitle')}
                  onClick={() => void window.orbit.openDevTools(activeTab.id)}
                >
                  <Code2 size={12} />
                </button>
              </>
            )}
            {activeTab?.loading && <div className="url-progress" />}
          </div>
        )}

        {/* Inline Find-in-Page Bar (Ctrl+F) */}
        {!collapsed && findOpen && (
          <FindBar
            query={findQuery}
            result={findResult}
            focusSeq={findFocusSeq}
            onQueryChange={onFindQueryChange}
            onStep={onFindStep}
            onClose={onCloseFind}
          />
        )}

        {/* Essentials Bar (Global Always-Pinned Top Tiles Across ALL Workspaces) */}
        {essentialTabs.length > 0 && (
          <div
            className={`essentials-grid ${collapsed ? 'collapsed-grid' : ''}`}
            role="tablist"
            aria-label={t('sidebar.essentialsAria')}
            onKeyDown={handleTabListKeys}
          >
            {essentialTabs.map((tab) => {
              const isActive = activeWorkspace.activeTabId === tab.id;
              const displayTitle = !tab.url
                ? t('common.newTab')
                : tab.title || t('sidebar.essentialFallback');
              return (
                <div key={tab.id} className="tab-tile-wrap essential-tile-wrap">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={displayTitle}
                    tabIndex={tab.id === essentialTabStop ? 0 : -1}
                    className={`essential-tile ${isActive ? 'active' : ''}`}
                    title={t('sidebar.essentialTitle', { title: displayTitle })}
                    onClick={() => void window.orbit.activateTab(tab.id)}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        void window.orbit.closeTab(tab.id);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      void window.orbit.showTabContextMenu(tab.id);
                    }}
                  >
                    {tab.favicon ? (
                      <img className="tab-favicon" src={tab.favicon} alt="" />
                    ) : (
                      <Globe size={15} />
                    )}
                    {tab.audible && !tab.muted && <span className="micro-dot" />}
                  </button>
                  <button
                    type="button"
                    className="tab-tile-close"
                    draggable={false}
                    aria-label={t('tab.closeAria', { title: displayTitle })}
                    tabIndex={tab.id === essentialTabStop ? 0 : -1}
                    title={t('tab.closeTitle')}
                    onDragStart={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void window.orbit.closeTab(tab.id);
                    }}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Workspace Quiet Header */}
        {!collapsed ? (
          <div className="ws-head">
            <div className="ws-head-left">
              <div className="ws-head-icon">
                <WorkspaceIcon
                  iconType={activeWorkspace.iconType}
                  icon={activeWorkspace.icon}
                  color={activeWorkspace.iconColor}
                  size={15}
                />
              </div>
              <div className="ws-head-meta">
                <div className="ws-head-title">{activeWorkspace.name}</div>
                <div className="ws-head-sub">
                  <span className="ws-dot" />
                  <span>
                    {activeWorkspace.ephemeral
                      ? t('sidebar.privateBadge')
                      : activeWorkspace.isolated
                        ? t('sidebar.isolatedBadge')
                        : t('sidebar.sharedBadge')}
                  </span>
                  <span>·</span>
                  <span>{t('sidebar.tabCount', { count: wsTabs.length })}</span>
                </div>
              </div>
            </div>
            <button
              className="micro-btn"
              aria-label={t('sidebar.studioAria')}
              title={t('menu.ws.editStudio')}
              onClick={() => onEditWorkspace(activeWorkspace)}
            >
              <Palette size={14} />
            </button>
          </div>
        ) : (
          <button
            className="ws-head-icon"
            aria-label={t('sidebar.collapsedWsAria', { name: activeWorkspace.name })}
            title={t('sidebar.collapsedWsTitle', { name: activeWorkspace.name })}
            onClick={() => onEditWorkspace(activeWorkspace)}
          >
            <WorkspaceIcon
              iconType={activeWorkspace.iconType}
              icon={activeWorkspace.icon}
              color={activeWorkspace.iconColor}
              size={15}
            />
          </button>
        )}

        {/* New Tab + New Folder Row */}
        <div className="new-actions-row">
          <button
            className={`new-tab-row ${collapsed ? 'collapsed-btn' : ''}`}
            style={{ flex: 1, marginBottom: 0 }}
            aria-label={t('common.newTab')}
            title={t('sidebar.newTabTitle')}
            onClick={(e) => {
              if (e.shiftKey) {
                void window.orbit.createTab(activeWorkspace.id, '', true);
              } else {
                onRequestNewTab();
              }
            }}
          >
            <Plus size={14} />
            {!collapsed && <span>{t('common.newTab')}</span>}
          </button>
          {!collapsed && (
            <button
              className="micro-btn"
              aria-label={t('sidebar.newFolderAria')}
              title={t('sidebar.newFolderAria')}
              onClick={() => setAddingFolder((v) => !v)}
            >
              <FolderPlus size={14} />
            </button>
          )}
        </div>

        {!collapsed && addingFolder && (
          <form className="folder-create-form" onSubmit={handleCreateFolder}>
            <input
              autoFocus
              className="find-input"
              aria-label={t('sidebar.folderNameAria')}
              placeholder={t('sidebar.folderNamePh')}
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setAddingFolder(false);
                  setNewFolderName('');
                }
              }}
            />
            <button type="submit" className="btn primary sm" style={{ height: 24, padding: '0 9px' }}>
              {t('newtab.addBtn')}
            </button>
          </form>
        )}

        {/* Tabs, Pinned, and Collapsible Folders */}
        <div
          className={`tabs-scroll ${collapsed ? 'collapsed-list' : ''}`}
          role="tablist"
          aria-label={t('sidebar.tabsAria')}
          onKeyDown={handleTabListKeys}
          // A middle press starts autoscroll when the list scrolls, and then no auxclick reaches the tabs
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
        >
          {pinnedTabs.length > 0 && (
            <>
              {!collapsed && <div className="nav-eyebrow">{t('sidebar.pinnedEyebrow')}</div>}
              <div className={`pinned-grid ${collapsed ? 'collapsed-grid' : ''}`}>
                {pinnedTabs.map((tab) => {
                  const isActive = activeWorkspace.activeTabId === tab.id;
                  const displayTitle = !tab.url
                    ? t('common.newTab')
                    : tab.title || t('sidebar.pinnedFallback');
                  return (
                    <div key={tab.id} className="tab-tile-wrap">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        aria-label={displayTitle}
                        tabIndex={tab.id === listTabStop ? 0 : -1}
                        draggable
                        className={`pinned-tile ${isActive ? 'active' : ''} ${tab.sleeping ? 'sleeping' : ''}`}
                        title={`${displayTitle}${tab.sleeping ? t('sidebar.sleepingSuffix') : ''}`}
                        onDragStart={(e) => handleTabDragStart(tab, e)}
                        onDragOver={(e) => handleTabDragOver(tab, e)}
                        onDragLeave={() => handleTabDragLeave(tab)}
                        onDrop={(e) => void handleTabDrop(tab, e)}
                        onDragEnd={handleTabDragEnd}
                        onClick={() => void window.orbit.activateTab(tab.id)}
                        onAuxClick={(e) => {
                          if (e.button === 1) {
                            e.preventDefault();
                            void window.orbit.closeTab(tab.id);
                          }
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          void window.orbit.showTabContextMenu(tab.id);
                        }}
                      >
                        {tab.favicon ? (
                          <img className="tab-favicon" src={tab.favicon} alt="" />
                        ) : (
                          <Globe size={14} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="tab-tile-close"
                        draggable={false}
                        aria-label={t('tab.closeAria', { title: displayTitle })}
                        tabIndex={tab.id === listTabStop ? 0 : -1}
                        title={t('tab.closeTitle')}
                        onDragStart={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.orbit.closeTab(tab.id);
                        }}
                      >
                        <X size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* Collapsible Tab Folders */}
          {!collapsed &&
            wsFolders.map((folder) => {
              const fTabs = wsTabs.filter((t) => !t.pinned && t.folderId === folder.id);
              return (
                <div key={folder.id} className="folder-block">
                  <FolderRow
                    folder={folder}
                    tabCount={fTabs.length}
                    isDropTarget={dragOverFolderId === folder.id}
                    onDragOver={(e) => {
                      if (dragTabId) {
                        e.preventDefault();
                        setDragOverFolderId(folder.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverFolderId === folder.id) setDragOverFolderId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragTabId) void window.orbit.setTabFolder(dragTabId, folder.id);
                      setDragTabId(null);
                      setDragOverFolderId(null);
                    }}
                  />
                  {!folder.collapsed && fTabs.map((t) => renderTabRow(t, true))}
                </div>
              );
            })}

          {!collapsed && (pinnedTabs.length > 0 || wsFolders.length > 0) && rootRegularTabs.length > 0 && (
            <div
              className="nav-eyebrow"
              onDragOver={(e) => {
                if (dragTabId) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragTabId) void window.orbit.setTabFolder(dragTabId, null);
                setDragTabId(null);
              }}
            >
              {t('sidebar.tabsEyebrow')}
            </div>
          )}

          {(collapsed ? wsTabs.filter((t) => !t.pinned) : rootRegularTabs).map((tab) =>
            renderTabRow(tab, false)
          )}
        </div>

        {!collapsed && drawer === 'downloads' && (
          <DownloadsDrawer ref={drawerRef} downloads={downloads} onClose={closeDrawer} />
        )}
        {!collapsed && drawer === 'history' && (
          <HistoryDrawer
            ref={drawerRef}
            workspaceId={activeWorkspace.id}
            tabCount={tabs.length}
            view={historyView}
            onViewChange={setHistoryView}
            onOpened={() => setDrawer('none')}
            onClose={closeDrawer}
            onToast={onToast}
          />
        )}
        {!collapsed && drawer === 'bookmarks' && (
          <BookmarksDrawer
            ref={drawerRef}
            workspaceId={activeWorkspace.id}
            bookmarks={bookmarks}
            query={bookmarkQuery}
            onQueryChange={setBookmarkQuery}
            onOpened={() => setDrawer('none')}
            onClose={closeDrawer}
            onToast={onToast}
          />
        )}

        {/* Sidebar-anchored Toast */}
        {!collapsed && toast && (
          <div className="sidebar-toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}

        {/* Bottom Workspace Rail */}
        <div className={`ws-rail ${collapsed ? 'vertical' : ''}`}>
          {workspaces.map((ws, idx) => {
            const isActive = ws.id === activeWorkspace.id;
            const accent = ws.iconColor || getWorkspaceAccentPreview(ws.appearance);
            const isDragging = dragWsId === ws.id;
            const isDropTarget = dragOverWsId === ws.id;
            return (
              <button
                key={ws.id}
                draggable
                className={`ws-rail-btn ${isActive ? 'active' : ''} ${isDragging ? 'is-dragging' : ''} ${isDropTarget ? 'drag-over-ws' : ''}`}
                style={{ ['--ws-accent' as string]: accent }}
                aria-label={t('sidebar.wsAria', { name: ws.name })}
                aria-current={isActive ? 'true' : undefined}
                title={`${ws.name} (Alt+${idx + 1})${ws.ephemeral ? t('sidebar.wsTitlePrivate') : ws.isolated ? t('sidebar.wsTitleIsolated') : ''}${t('sidebar.wsTitleHint')}`}
                onDragStart={(e) => {
                  setDragWsId(ws.id);
                  e.dataTransfer.setData('text/x-orbit-workspace', ws.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  const canMoveTab =
                    Boolean(dragTabId) &&
                    ws.id !== activeWorkspace.id &&
                    !activeWorkspace.ephemeral &&
                    !ws.ephemeral;
                  if ((dragWsId && dragWsId !== ws.id) || canMoveTab) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setDragOverWsId(ws.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverWsId === ws.id) setDragOverWsId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragWsId && dragWsId !== ws.id) {
                    void window.orbit.reorderWorkspace(dragWsId, ws.id);
                  } else if (
                    dragTabId &&
                    ws.id !== activeWorkspace.id &&
                    !activeWorkspace.ephemeral &&
                    !ws.ephemeral
                  ) {
                    void window.orbit.moveTabToWorkspace(dragTabId, ws.id);
                  }
                  setDragWsId(null);
                  setDragOverWsId(null);
                  setDragTabId(null);
                  setDragOverTabId(null);
                }}
                onDragEnd={() => {
                  setDragWsId(null);
                  setDragOverWsId(null);
                }}
                onClick={() => onSelectWorkspace(ws.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  void window.orbit.showWorkspaceContextMenu(ws.id);
                }}
              >
                <WorkspaceIcon
                  iconType={ws.iconType}
                  icon={ws.icon}
                  color={ws.iconColor}
                  size={15}
                />
                {isActive && <span className="ws-rail-dot" />}
              </button>
            );
          })}
          <button
            className="ws-rail-btn"
            aria-label={t('sidebar.newWsAria')}
            title={t('sidebar.newWsTitle')}
            onClick={onOpenNewWorkspace}
          >
            <Plus size={14} />
          </button>
        </div>

        {/* Quiet Footer */}
        <div className={`sidebar-foot ${collapsed ? 'collapsed-foot' : ''}`}>
          {!collapsed && (
            <button className="ram-quiet" title={t('sidebar.ramTitle')} onClick={onSleepInactive}>
              <Cpu size={12} />
              <span>
                {t('sidebar.ramActive', {
                  mem: memory ? `${memory.approxMemoryMB} MB` : 'RAM',
                  count: memory?.awakeTabs ?? 0,
                })}
              </span>
            </button>
          )}
          {!collapsed && (
            <>
              <button
                ref={(el) => void (drawerToggleRefs.current.bookmarks = el)}
                className={`micro-btn ${drawer === 'bookmarks' ? 'is-accent' : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label={t('settings.shortcuts.bookmarks')}
                aria-expanded={drawer === 'bookmarks'}
                title={t('sidebar.bookmarksTitle')}
                onClick={() => setDrawer((d) => (d === 'bookmarks' ? 'none' : 'bookmarks'))}
              >
                <Bookmark size={14} />
              </button>
              <button
                ref={(el) => void (drawerToggleRefs.current.history = el)}
                className={`micro-btn ${drawer === 'history' ? 'is-accent' : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label={t('sidebar.historyAria')}
                aria-expanded={drawer === 'history'}
                title={t('sidebar.historyTitle')}
                onClick={() => setDrawer((d) => (d === 'history' ? 'none' : 'history'))}
              >
                <Clock size={14} />
              </button>
              <button
                ref={(el) => void (drawerToggleRefs.current.downloads = el)}
                className={`micro-btn download-btn ${
                  dlPhase === 'interrupted' || (dlPhase === 'idle' && dlUnread === 'interrupted')
                    ? 'is-warn'
                    : drawer === 'downloads' || dlPhase === 'progressing' || dlPhase === 'completed'
                      ? 'is-accent'
                      : ''
                } ${dlPhase !== 'idle' ? `is-${dlPhase}` : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label={t('settings.shortcuts.downloads')}
                aria-expanded={drawer === 'downloads'}
                title={t('sidebar.downloadsTitle')}
                onClick={() => setDrawer((d) => (d === 'downloads' ? 'none' : 'downloads'))}
              >
                {dlPhase === 'progressing' ? (
                  <>
                    <DownloadProgressRing
                      size={22}
                      strokeWidth={1.9}
                      progress={downloadIndicator.summary.progress}
                      state="progressing"
                      className="download-btn-ring"
                    />
                    <Download size={12} className="download-glyph is-drop" aria-hidden="true" />
                  </>
                ) : dlPhase === 'completed' ? (
                  <>
                    <DownloadProgressRing
                      size={22}
                      strokeWidth={1.9}
                      progress={1}
                      state="completed"
                      className="download-btn-ring"
                    />
                    <Check
                      key={downloadIndicator.pulseKey}
                      size={12.5}
                      strokeWidth={2.5}
                      className="download-glyph is-pop"
                      aria-hidden="true"
                    />
                  </>
                ) : (
                  <>
                    <Download size={14} />
                    {(dlPhase === 'interrupted' || dlUnread !== 'none') && (
                      <span
                        className={`micro-dot ${
                          dlPhase === 'interrupted' || dlUnread === 'interrupted' ? 'is-warn' : ''
                        }`}
                      />
                    )}
                  </>
                )}
              </button>
            </>
          )}
          <button
            className={`micro-btn ${!adBlockerEnabled ? '' : isSiteAllowlisted ? 'is-warn' : 'is-accent'}`}
            aria-label={t('sidebar.adblockAria')}
            title={
              !adBlockerEnabled
                ? t('sidebar.adblockOffTitle')
                : currentHost
                  ? isSiteAllowlisted
                    ? t('sidebar.adblockPausedTitle', { host: currentHost })
                    : t('sidebar.adblockProtectedTitle', { host: currentHost })
                  : t('sidebar.adblockOnTitle')
            }
            onClick={onToggleAdblockForCurrentSite}
          >
            {!adBlockerEnabled ? (
              <Shield size={14} />
            ) : isSiteAllowlisted ? (
              <ShieldAlert size={14} />
            ) : (
              <ShieldCheck size={14} />
            )}
          </button>
          <button
            className="micro-btn"
            aria-label={t('sidebar.settingsTitle')}
            title={t('sidebar.settingsTitle')}
            onClick={onOpenSettings}
          >
            <Settings size={14} />
          </button>
        </div>
      </aside>

      {!collapsed && (
        <div
          className="sidebar-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidebar.resizerAria')}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          onMouseDown={onStartResize}
          onKeyDown={(e) => {
            const next =
              e.key === 'ArrowLeft'
                ? width - 12
                : e.key === 'ArrowRight'
                  ? width + 12
                  : e.key === 'Home'
                    ? SIDEBAR_MIN_WIDTH
                    : e.key === 'End'
                      ? SIDEBAR_MAX_WIDTH
                      : null;
            if (next === null || e.altKey || e.ctrlKey) return;
            e.preventDefault();
            onResizeTo(next);
          }}
        />
      )}
    </>
  );
};

/** Memoised: the 5 s memory poll and overlay state changes in App must not re-render every tab row. */
export const Sidebar = memo(SidebarImpl);
