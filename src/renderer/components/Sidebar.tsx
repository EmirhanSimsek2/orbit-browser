import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Globe,
  Lock,
  Palette,
  Plus,
  RotateCcw,
  RotateCw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BookmarkItem,
  ClosedTabItem,
  DownloadItemState,
  FindResultState,
  HistoryItem,
  MemoryStats,
  Tab,
  TabFolder,
  Workspace,
} from '../../shared/types';
import { getWorkspaceAccentPreview } from '../../shared/themeModel';
import { bookmarkUrlKey } from '../../shared/urlKey';
import { useStableCallback } from '../hooks';
import { handleTabListKeys } from '../tabListKeys';
import { FolderRow } from './FolderRow';
import { MediaAccessButton, TabRow } from './TabRow';
import { WorkspaceIcon } from './WorkspaceIcon';

export const SIDEBAR_MIN_WIDTH = 204;
export const SIDEBAR_MAX_WIDTH = 360;

const HISTORY_PAGE = 25;
const CLOSED_PAGE = 20;
const BOOKMARK_PAGE = 40;

type DrawerId = 'downloads' | 'history' | 'bookmarks';

const DrawerCloseButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" className="micro-btn" aria-label="Paneli kapat" title="Kapat (Esc)" onClick={onClick}>
    <X size={12} />
  </button>
);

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
  downloads: DownloadItemState[];
  memory: MemoryStats | null;
  toast: string | null;
  findOpen: boolean;
  findFocusSeq: number;
  findQuery: string;
  findResult: FindResultState | null;
  folderCreateTrigger: number;
  drawerCommand?: { target: 'history' | 'downloads' | 'bookmarks'; seq: number } | null;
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusSeq]);

  return (
    <div className="find-bar" role="search" aria-label="Sayfada ara">
      <input
        ref={inputRef}
        className="find-input"
        value={query}
        aria-label="Sayfada ara"
        placeholder="Sayfada ara..."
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
        aria-label="Önceki eşleşme"
        title="Önceki (Shift+Enter)"
        onClick={() => onStep(false)}
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        className="micro-btn"
        aria-label="Sonraki eşleşme"
        title="Sonraki (Enter)"
        onClick={() => onStep(true)}
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        className="micro-btn"
        aria-label="Sayfada aramayı kapat"
        title="Kapat (Esc)"
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
};

const MoreButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" className="more-row" onClick={onClick}>
    Daha fazla göster
  </button>
);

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
  downloads,
  memory,
  toast,
  findOpen,
  findFocusSeq,
  findQuery,
  findResult,
  folderCreateTrigger,
  drawerCommand,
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
  const [drawer, setDrawer] = useState<'none' | DrawerId>('none');
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const drawerToggleRefs = useRef<Partial<Record<DrawerId, HTMLButtonElement | null>>>({});
  const [historyTab, setHistoryTab] = useState<'history' | 'closed'>('history');
  const [historyQuery, setHistoryQuery] = useState('');
  const [bookmarkQuery, setBookmarkQuery] = useState('');
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [closedItems, setClosedItems] = useState<ClosedTabItem[]>([]);
  const [listLimit, setListLimit] = useState(1); // pages shown in the open drawer

  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [dragWsId, setDragWsId] = useState<string | null>(null);
  const [dragOverWsId, setDragOverWsId] = useState<string | null>(null);

  useEffect(() => {
    setListLimit(1);
  }, [drawer, historyTab, historyQuery, bookmarkQuery, activeWorkspace.id]);

  useEffect(() => {
    if (folderCreateTrigger > 0) {
      setAddingFolder(true);
    }
  }, [folderCreateTrigger]);

  useEffect(() => {
    if (!drawerCommand) return;
    setDrawer((prev) => (prev === drawerCommand.target ? 'none' : drawerCommand.target));
  }, [drawerCommand]);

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

  // Refresh History / Closed Tabs whenever History drawer is open or query changes
  useEffect(() => {
    if (drawer !== 'history') return;
    let active = true;
    const load = async () => {
      if (historyTab === 'history') {
        const list = await window.orbit.getHistory(historyQuery, activeWorkspace.id);
        if (active) setHistoryItems(list);
      } else {
        const list = await window.orbit.getClosedTabs();
        if (active) setClosedItems(list);
      }
    };
    load().catch(() => {
      if (active) onToast?.('Geçmiş okunamadı.');
    });
    return () => {
      active = false;
    };
  }, [drawer, historyTab, historyQuery, activeWorkspace.id, tabs.length, onToast]);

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
  const activeDownloadsCount = downloads.filter((d) => d.state === 'progressing').length;
  const activeUrl = activeTab?.url ?? '';
  const isActiveBookmarked = useMemo(() => {
    if (!activeUrl) return false;
    const key = bookmarkUrlKey(activeUrl);
    return bookmarks.some(
      (b) =>
        (b.workspaceId === null || b.workspaceId === activeWorkspace.id) && bookmarkUrlKey(b.url) === key
    );
  }, [bookmarks, activeUrl, activeWorkspace.id]);

  const bookmarksOpen = drawer === 'bookmarks' && !collapsed;
  const visibleBookmarks = useMemo(() => {
    if (!bookmarksOpen) return [];
    const q = bookmarkQuery.trim().toLocaleLowerCase('tr');
    return bookmarks.filter((b) => {
      if (b.workspaceId !== null && b.workspaceId !== activeWorkspace.id) return false;
      return (
        !q ||
        b.title.toLocaleLowerCase('tr').includes(q) ||
        b.url.toLocaleLowerCase('tr').includes(q) ||
        Boolean(b.folder?.toLocaleLowerCase('tr').includes(q))
      );
    });
  }, [bookmarksOpen, bookmarks, bookmarkQuery, activeWorkspace.id]);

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
      onToast?.('Sekme taşınamadı.');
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
        aria-label="Kenar çubuğu"
        style={{ width: collapsed ? 58 : width }}
      >
        {/* Integrated Pill URL Bar — opens Zen Floating Omnibar */}
        {!collapsed && (
          <div className="url-bar">
            <button
              type="button"
              className="url-open"
              aria-label={activeUrl ? `Adres çubuğu: ${activeUrl}` : 'Ara veya adres yaz'}
              aria-haspopup="dialog"
              title="Ara veya adres yaz (Ctrl+L)"
              onClick={onOpenOmnibar}
            >
              <span className={`url-lock ${isHttps ? 'is-secure' : ''}`}>
                {isHttps ? <Lock size={12} /> : <Globe size={12} />}
              </span>
              <span className={`url-text ${activeUrl ? '' : 'is-placeholder'}`}>
                {activeUrl || 'Ara veya adres yaz... (Ctrl+L)'}
              </span>
            </button>
            {activeTab?.url && (
              <>
                <MediaAccessButton tab={activeTab} className="micro-btn is-accent" />
                <button
                  type="button"
                  className={`micro-btn ${isActiveBookmarked ? 'is-accent' : ''}`}
                  aria-label={isActiveBookmarked ? 'Yer iminden kaldır' : 'Yer imlerine ekle'}
                  title={isActiveBookmarked ? 'Yer iminden kaldır (Ctrl+D)' : 'Yer imlerine ekle (Ctrl+D)'}
                  onClick={() => void window.orbit.toggleBookmark()}
                >
                  <Star size={12} fill={isActiveBookmarked ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="micro-btn"
                  aria-label="Geliştirici Araçları"
                  title="Geliştirici Araçları (F12)"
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
          <div className={`essentials-grid ${collapsed ? 'collapsed-grid' : ''}`} role="tablist" aria-label="Essentials sekmeleri" onKeyDown={handleTabListKeys}>
            {essentialTabs.map((tab) => {
              const isActive = activeWorkspace.activeTabId === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  aria-label={tab.title || 'Essentials sekmesi'}
                  tabIndex={tab.id === essentialTabStop ? 0 : -1}
                  className={`essential-tile ${isActive ? 'active' : ''}`}
                  title={`${tab.title} (Essentials — Tüm alanlarda sabit)\nSağ tık: çıkar / böl`}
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
                      ? 'Gizli · RAM'
                      : activeWorkspace.isolated
                        ? 'İzole'
                        : 'Ortak'}
                  </span>
                  <span>·</span>
                  <span>{wsTabs.length} sekme</span>
                </div>
              </div>
            </div>
            <button
              className="micro-btn"
              aria-label="Alan ve Tema Stüdyosu"
              title="Alan & Tema Stüdyosu"
              onClick={() => onEditWorkspace(activeWorkspace)}
            >
              <Palette size={14} />
            </button>
          </div>
        ) : (
          <button
            className="ws-head-icon"
            aria-label={`${activeWorkspace.name}: tema ve ayarlar`}
            title={`${activeWorkspace.name} — Tema & Ayarlar`}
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
            aria-label="Yeni sekme"
            title="Yeni Sekme (Ctrl+T)"
            onClick={(e) => {
              if (e.shiftKey) {
                void window.orbit.createTab(activeWorkspace.id, '', true);
              } else {
                onRequestNewTab();
              }
            }}
          >
            <Plus size={14} />
            {!collapsed && <span>Yeni sekme</span>}
          </button>
          {!collapsed && (
            <button
              className="micro-btn"
              aria-label="Yeni sekme klasörü oluştur"
              title="Yeni sekme klasörü oluştur"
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
              aria-label="Klasör adı"
              placeholder="Klasör adı..."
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
              Ekle
            </button>
          </form>
        )}

        {/* Tabs, Pinned, and Collapsible Folders */}
        <div
          className={`tabs-scroll ${collapsed ? 'collapsed-list' : ''}`}
          role="tablist"
          aria-label="Sekmeler"
          onKeyDown={handleTabListKeys}
        >
          {pinnedTabs.length > 0 && (
            <>
              {!collapsed && <div className="nav-eyebrow">Sabit</div>}
              <div className={`pinned-grid ${collapsed ? 'collapsed-grid' : ''}`}>
                {pinnedTabs.map((tab) => {
                  const isActive = activeWorkspace.activeTabId === tab.id;
                  return (
                    <button
                      key={tab.id}
                      role="tab"
                      aria-selected={isActive}
                      aria-label={tab.title || 'Sabit sekme'}
                      tabIndex={tab.id === listTabStop ? 0 : -1}
                      draggable
                      className={`pinned-tile ${isActive ? 'active' : ''} ${tab.sleeping ? 'sleeping' : ''}`}
                      title={`${tab.title}${tab.sleeping ? ' (Uyuyor)' : ''}`}
                      onDragStart={(e) => handleTabDragStart(tab, e)}
                      onDragOver={(e) => handleTabDragOver(tab, e)}
                      onDragLeave={() => handleTabDragLeave(tab)}
                      onDrop={(e) => void handleTabDrop(tab, e)}
                      onDragEnd={handleTabDragEnd}
                      onClick={() => void window.orbit.activateTab(tab.id)}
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
              Sekmeler
            </div>
          )}

          {(collapsed ? wsTabs.filter((t) => !t.pinned) : rootRegularTabs).map((tab) =>
            renderTabRow(tab, false)
          )}
        </div>

        {/* Inline Downloads Drawer */}
        {!collapsed && drawer === 'downloads' && (
          <div className="downloads-drawer" ref={drawerRef} tabIndex={-1} onKeyDown={closeDrawerOnEscape}>
            <div className="downloads-head">
              <span>İndirmeler ({downloads.length})</span>
              <div className="downloads-head-actions">
                {downloads.length > 0 && (
                  <button
                    type="button"
                    className="micro-btn"
                    aria-label="Tamamlanan indirmeleri temizle"
                    title="Tamamlananları temizle"
                    onClick={() => void window.orbit.clearDownloads()}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
                <DrawerCloseButton onClick={closeDrawer} />
              </div>
            </div>
            {downloads.length === 0 ? (
              <div className="download-meta">Henüz indirilen dosya yok.</div>
            ) : (
              downloads.map((dl) => {
                const pct =
                  dl.totalBytes > 0 ? Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100)) : 0;
                return (
                  <div key={dl.id} className="download-item">
                    <div className="download-row">
                      <span className="download-name" title={dl.filename}>
                        {dl.filename}
                      </span>
                      <div style={{ display: 'flex', gap: 2 }}>
                        {dl.state === 'completed' && (
                          <>
                            <button
                              type="button"
                              className="micro-btn"
                              aria-label={`${dl.filename} dosyasını aç`}
                              title="Dosyayı Aç"
                              onClick={() => void window.orbit.openDownload(dl.id)}
                            >
                              <ExternalLink size={12} />
                            </button>
                            <button
                              type="button"
                              className="micro-btn"
                              aria-label={`${dl.filename} dosyasını klasörde göster`}
                              title="Klasörde Göster"
                              onClick={() => void window.orbit.showDownloadInFolder(dl.id)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          </>
                        )}
                        {dl.state === 'interrupted' && (
                          <button
                            type="button"
                            className="micro-btn"
                            aria-label={`${dl.filename} indirmesini yeniden dene`}
                            title="Yeniden Dene"
                            onClick={() => void window.orbit.retryDownload(dl.id)}
                          >
                            <RotateCw size={12} />
                          </button>
                        )}
                        {dl.state === 'progressing' && (
                          <button
                            type="button"
                            className="micro-btn"
                            aria-label={`${dl.filename} indirmesini iptal et`}
                            title="İptal"
                            onClick={() => void window.orbit.cancelDownload(dl.id)}
                          >
                            <X size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="download-meta">
                      {dl.state === 'completed'
                        ? `Tamamlandı · ${formatBytes(dl.receivedBytes)}`
                        : dl.state === 'progressing'
                          ? `${formatBytes(dl.receivedBytes)}${dl.totalBytes > 0 ? ` / ${formatBytes(dl.totalBytes)} (%${pct})` : ''}`
                          : dl.state === 'cancelled'
                            ? 'İptal edildi'
                            : 'Kesintiye uğradı'}
                    </div>
                    {dl.state === 'progressing' && dl.totalBytes > 0 && (
                      <div className="download-bar">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Inline History & Recently Closed Tabs Drawer */}
        {!collapsed && drawer === 'history' && (
          <div
            className="downloads-drawer"
            style={{ maxHeight: 260 }}
            ref={drawerRef}
            tabIndex={-1}
            onKeyDown={closeDrawerOnEscape}
          >
            <div className="downloads-head">
              <div className="segmented" style={{ padding: 2 }}>
                <button
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  className={historyTab === 'history' ? 'selected' : ''}
                  aria-pressed={historyTab === 'history'}
                  onClick={() => setHistoryTab('history')}
                >
                  Geçmiş
                </button>
                <button
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  className={historyTab === 'closed' ? 'selected' : ''}
                  aria-pressed={historyTab === 'closed'}
                  onClick={() => setHistoryTab('closed')}
                >
                  Kapananlar
                </button>
              </div>
              <div className="downloads-head-actions">
                {historyTab === 'history' && historyItems.length > 0 && (
                  <button
                    type="button"
                    className="micro-btn"
                    aria-label="Bu alanın geçmişini temizle"
                    title="Bu alanın geçmişini temizle"
                    onClick={async () => {
                      try {
                        // Main asks for confirmation; false means the user kept the history
                        if (await window.orbit.clearWorkspaceHistory(activeWorkspace.id)) setHistoryItems([]);
                      } catch {
                        onToast?.('Geçmiş temizlenemedi.');
                      }
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
                <DrawerCloseButton onClick={closeDrawer} />
              </div>
            </div>

            {historyTab === 'history' ? (
              <>
                <input
                  className="text-input"
                  style={{ height: 28, fontSize: 12, padding: '0 9px' }}
                  aria-label="Geçmişte ara"
                  placeholder="Geçmişte ara..."
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                />
                {historyItems.length === 0 ? (
                  <div className="download-meta">Kayıtlı geçmiş yok.</div>
                ) : (
                  historyItems.slice(0, listLimit * HISTORY_PAGE).map((item) => (
                    <div key={item.url} className="history-item">
                      <button
                        type="button"
                        className="history-row"
                        title={item.url}
                        onClick={() => {
                          void window.orbit.createTab(activeWorkspace.id, item.url, true);
                          setDrawer('none');
                        }}
                      >
                        {item.favicon ? (
                          <img className="tab-favicon" src={item.favicon} alt="" />
                        ) : (
                          <Globe size={12} />
                        )}
                        <span className="history-title">{item.title}</span>
                      </button>
                      <button
                        type="button"
                        className="tab-mini"
                        aria-label={`${item.title} kaydını geçmişten sil`}
                        title="Geçmişten sil"
                        onClick={async () => {
                          try {
                            await window.orbit.deleteHistoryEntry(item.url, activeWorkspace.id);
                            setHistoryItems((items) => items.filter((i) => i.url !== item.url));
                          } catch {
                            onToast?.('Geçmiş kaydı silinemedi.');
                          }
                        }}
                      >
                        <X size={11} />
                      </button>
                    </div>
                  ))
                )}
                {historyItems.length > listLimit * HISTORY_PAGE && (
                  <MoreButton onClick={() => setListLimit((n) => n + 1)} />
                )}
              </>
            ) : closedItems.length === 0 ? (
              <div className="download-meta">Son kapatılan sekme yok.</div>
            ) : (
              <>
                {closedItems.slice(0, listLimit * CLOSED_PAGE).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="history-row"
                    title={item.url}
                    onClick={() => {
                      void window.orbit.reopenClosedTab(item.id);
                      setDrawer('none');
                    }}
                  >
                    <RotateCcw size={11} style={{ flexShrink: 0, color: 'var(--muted)' }} />
                    <span className="history-title">{item.title}</span>
                  </button>
                ))}
                {closedItems.length > listLimit * CLOSED_PAGE && (
                  <MoreButton onClick={() => setListLimit((n) => n + 1)} />
                )}
              </>
            )}
          </div>
        )}

        {/* Inline Bookmarks Drawer */}
        {bookmarksOpen && (
          <div
            className="downloads-drawer"
            style={{ maxHeight: 260 }}
            ref={drawerRef}
            tabIndex={-1}
            onKeyDown={closeDrawerOnEscape}
          >
            <div className="downloads-head">
              <span>Yer İmleri ({visibleBookmarks.length})</span>
              <div className="downloads-head-actions">
                <button
                  type="button"
                  className="micro-btn"
                  title="HTML / JSON dosyasından yer imi içe aktar"
                  aria-label="Yer imlerini içe aktar"
                  onClick={async () => {
                    const res = await window.orbit
                      .importBookmarks('file')
                      .catch(() => ({ ok: false, added: 0, skipped: 0, limitReached: false, error: 'Yer imleri içe aktarılamadı.' }));
                    if (res.ok) {
                      onToast?.(
                        res.limitReached
                          ? `${res.added} yer imi içe aktarıldı, ${res.skipped} atlandı (maksimum yer imi sınırına ulaşıldı).`
                          : `${res.added} yer imi içe aktarıldı (${res.skipped} atlandı).`
                      );
                    } else if (res.error) {
                      onToast?.(`Hata: ${res.error}`);
                    }
                  }}
                >
                  <Upload size={12} />
                </button>
                <DrawerCloseButton onClick={closeDrawer} />
              </div>
            </div>
            <input
              className="text-input"
              style={{ height: 28, fontSize: 12, padding: '0 9px' }}
              aria-label="Yer imlerinde ara"
              placeholder="Yer imlerinde ara..."
              value={bookmarkQuery}
              onChange={(e) => setBookmarkQuery(e.target.value)}
            />
            {visibleBookmarks.length === 0 ? (
              <div className="download-meta">Kayıtlı yer imi yok. Ctrl+D ile ekleyin.</div>
            ) : (
              visibleBookmarks.slice(0, listLimit * BOOKMARK_PAGE).map((bm) => (
                <div key={bm.id} className="download-row" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="history-row"
                    style={{ flex: 1 }}
                    title={bm.folder ? `${bm.folder} · ${bm.url}` : bm.url}
                    onClick={() => {
                      void window.orbit.createTab(activeWorkspace.id, bm.url, true);
                      setDrawer('none');
                    }}
                  >
                    {bm.favicon ? (
                      <img className="tab-favicon" src={bm.favicon} alt="" />
                    ) : (
                      <Bookmark size={12} />
                    )}
                    <span className="history-title">{bm.title}</span>
                  </button>
                  <button
                    type="button"
                    className="micro-btn"
                    aria-label={`${bm.title} yer imini sil`}
                    title="Yer imini kaldır"
                    onClick={() => void window.orbit.deleteBookmark(bm.id)}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))
            )}
            {visibleBookmarks.length > listLimit * BOOKMARK_PAGE && (
              <MoreButton onClick={() => setListLimit((n) => n + 1)} />
            )}
          </div>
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
                aria-label={`${ws.name} alanı`}
                aria-current={isActive ? 'true' : undefined}
                title={`${ws.name} (Alt+${idx + 1})${ws.ephemeral ? ' · Gizli alan (geçici)' : ws.isolated ? ' · İzole' : ''}\nSürükle: sırala · Sağ tık: tema / düzenle`}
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
            aria-label="Yeni alan oluştur"
            title="Yeni Alan Oluştur"
            onClick={onOpenNewWorkspace}
          >
            <Plus size={14} />
          </button>
        </div>

        {/* Quiet Footer */}
        <div className={`sidebar-foot ${collapsed ? 'collapsed-foot' : ''}`}>
          {!collapsed && (
            <button
              className="ram-quiet"
              title="Pasif sekmeleri uyutarak RAM boşalt"
              onClick={onSleepInactive}
            >
              <Cpu size={12} />
              <span>
                {memory ? `${memory.approxMemoryMB} MB` : 'RAM'} · {memory?.awakeTabs ?? 0} aktif
              </span>
            </button>
          )}
          {!collapsed && (
            <>
              <button
                ref={(el) => void (drawerToggleRefs.current.bookmarks = el)}
                className={`micro-btn ${drawer === 'bookmarks' ? 'is-accent' : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label="Yer imleri"
                aria-expanded={drawer === 'bookmarks'}
                title="Yer İmleri (Ctrl+Shift+O)"
                onClick={() => setDrawer((d) => (d === 'bookmarks' ? 'none' : 'bookmarks'))}
              >
                <Bookmark size={14} />
              </button>
              <button
                ref={(el) => void (drawerToggleRefs.current.history = el)}
                className={`micro-btn ${drawer === 'history' ? 'is-accent' : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label="Geçmiş ve son kapanan sekmeler"
                aria-expanded={drawer === 'history'}
                title="Geçmiş ve Son Kapanan Sekmeler (Ctrl+H)"
                onClick={() => setDrawer((d) => (d === 'history' ? 'none' : 'history'))}
              >
                <Clock size={14} />
              </button>
              <button
                ref={(el) => void (drawerToggleRefs.current.downloads = el)}
                className={`micro-btn ${drawer === 'downloads' ? 'is-accent' : ''}`}
                onKeyDown={closeDrawerOnEscape}
                aria-label="İndirmeler"
                aria-expanded={drawer === 'downloads'}
                title="İndirmeler (Ctrl+J)"
                onClick={() => setDrawer((d) => (d === 'downloads' ? 'none' : 'downloads'))}
              >
                <Download size={14} />
                {activeDownloadsCount > 0 && <span className="micro-dot" />}
              </button>
            </>
          )}
          <button
            className={`micro-btn ${!adBlockerEnabled ? '' : isSiteAllowlisted ? 'is-warn' : 'is-accent'}`}
            aria-label="Reklam ve izleyici engelleyici"
            title={
              !adBlockerEnabled
                ? 'Reklam engelleyici kapalı (tıkla: aç)'
                : currentHost
                  ? isSiteAllowlisted
                    ? `${currentHost} için reklam engelleyici duraklatıldı (tıkla: aç)`
                    : `${currentHost} korunuyor (tıkla: bu site için duraklat)`
                  : 'Reklam/İzleyici Engelleyici Açık'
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
            aria-label="Yedekleme ve ayarlar"
            title="Yedekleme & Ayarlar"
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
          aria-label="Kenar çubuğu genişliği"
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
