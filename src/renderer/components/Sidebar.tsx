import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Code2,
  Columns2,
  Cpu,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Loader2,
  Lock,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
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
import { WorkspaceIcon } from './WorkspaceIcon';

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
  findQuery: string;
  findResult: FindResultState | null;
  folderCreateTrigger: number;
  drawerCommand?: { target: 'history' | 'downloads' | 'bookmarks'; seq: number } | null;
  urlInputRef: React.RefObject<HTMLInputElement | null>;
  findInputRef: React.RefObject<HTMLInputElement | null>;
  onOpenOmnibar: () => void;
  onRequestNewTab: () => void;
  onNavigate: (input: string) => void;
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
  onMouseEnterSidebar?: () => void;
  onMouseLeaveSidebar?: () => void;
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

export const Sidebar: React.FC<SidebarProps> = ({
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
  findQuery,
  findResult,
  folderCreateTrigger,
  drawerCommand,
  urlInputRef,
  findInputRef,
  onOpenOmnibar,
  onRequestNewTab,
  onNavigate,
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
  onMouseEnterSidebar,
  onMouseLeaveSidebar,
  onToast,
}) => {
  const [urlValue, setUrlValue] = useState(activeTab?.url || '');
  const [drawer, setDrawer] = useState<'none' | 'downloads' | 'history' | 'bookmarks'>('none');
  const [historyTab, setHistoryTab] = useState<'history' | 'closed'>('history');
  const [historyQuery, setHistoryQuery] = useState('');
  const [bookmarkQuery, setBookmarkQuery] = useState('');
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [closedItems, setClosedItems] = useState<ClosedTabItem[]>([]);

  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [dragWsId, setDragWsId] = useState<string | null>(null);
  const [dragOverWsId, setDragOverWsId] = useState<string | null>(null);

  useEffect(() => {
    setUrlValue(activeTab?.url || '');
  }, [activeTab?.id, activeTab?.url]);

  useEffect(() => {
    if (folderCreateTrigger > 0) {
      setAddingFolder(true);
    }
  }, [folderCreateTrigger]);

  useEffect(() => {
    if (!drawerCommand) return;
    setDrawer((prev) => (prev === drawerCommand.target ? 'none' : drawerCommand.target));
  }, [drawerCommand]);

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
    void load();
    return () => {
      active = false;
    };
  }, [drawer, historyTab, historyQuery, activeWorkspace.id, tabs.length]);

  const essentialTabs = tabs.filter((t) => t.essential);
  const wsTabs = tabs.filter((t) => t.workspaceId === activeWorkspace.id && !t.essential);
  const pinnedTabs = wsTabs.filter((t) => t.pinned);
  const wsFolders = folders.filter((f) => f.workspaceId === activeWorkspace.id);
  const rootRegularTabs = wsTabs.filter((t) => !t.pinned && !t.folderId);

  const splitSet = new Set<string>(activeWorkspace.splitTabIds ?? []);
  const isHttps = (activeTab?.url || '').startsWith('https://');
  const currentHost = getHost(activeTab?.url);
  const isSiteAllowlisted = Boolean(currentHost && adBlockAllowlist.includes(currentHost));
  const activeDownloadsCount = downloads.filter((d) => d.state === 'progressing').length;
  const activeNormUrl = activeTab?.url ? activeTab.url.replace(/\/+$/, '').toLowerCase() : '';
  const isActiveBookmarked = Boolean(
    activeNormUrl &&
      bookmarks.some(
        (b) =>
          (b.workspaceId === null || b.workspaceId === activeWorkspace.id) &&
          b.url.replace(/\/+$/, '').toLowerCase() === activeNormUrl
      )
  );
  const visibleBookmarks = bookmarks.filter((b) => {
    if (b.workspaceId !== null && b.workspaceId !== activeWorkspace.id) return false;
    const q = bookmarkQuery.trim().toLocaleLowerCase('tr');
    if (!q) return true;
    return (
      b.title.toLocaleLowerCase('tr').includes(q) ||
      b.url.toLocaleLowerCase('tr').includes(q) ||
      (b.folder ? b.folder.toLocaleLowerCase('tr').includes(q) : false)
    );
  });

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean) return;
    await window.orbit.createFolder(activeWorkspace.id, clean);
    setNewFolderName('');
    setAddingFolder(false);
  };

  const renderTabRow = (tab: Tab, indented = false) => {
    const isActive = activeWorkspace.activeTabId === tab.id;
    const isInSplit = splitSet.has(tab.id);
    return (
      <div
        key={tab.id}
        role="tab"
        aria-selected={isActive}
        aria-label={tab.title || 'Yeni Sekme'}
        tabIndex={0}
        draggable
        className={`tab-row ${collapsed ? 'collapsed-row' : ''} ${indented && !collapsed ? 'indented' : ''} ${isActive ? 'active' : ''} ${tab.sleeping ? 'sleeping' : ''} ${dragOverTabId === tab.id ? 'drag-over' : ''}`}
        title={`${tab.title}${tab.url ? `\n${tab.url}` : ''}${tab.sleeping ? '\n(Uyuyor · 0 RAM)' : ''}`}
        onDragStart={(e) => {
          setDragTabId(tab.id);
          e.dataTransfer.setData('text/x-orbit-tab', tab.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          if (dragTabId && dragTabId !== tab.id) {
            e.preventDefault();
            setDragOverTabId(tab.id);
          }
        }}
        onDragLeave={() => {
          if (dragOverTabId === tab.id) setDragOverTabId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragTabId && dragTabId !== tab.id) {
            void window.orbit.reorderTab(dragTabId, tab.id);
          }
          setDragTabId(null);
          setDragOverTabId(null);
        }}
        onDragEnd={() => {
          setDragTabId(null);
          setDragOverTabId(null);
          setDragOverFolderId(null);
        }}
        onClick={() => void window.orbit.activateTab(tab.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void window.orbit.activateTab(tab.id);
          }
        }}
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
        {tab.loading ? (
          <Loader2 size={14} className="spin" />
        ) : tab.favicon ? (
          <img className="tab-favicon" src={tab.favicon} alt="" />
        ) : (
          <Globe size={14} />
        )}

        {!collapsed && (
          <>
            <span className="tab-label">{tab.title || 'Yeni Sekme'}</span>
            <div className="tab-actions">
              {isInSplit && (
                <span title="Bölünmüş ekranda açık" style={{ color: 'var(--accent)', display: 'inline-flex' }}>
                  <Columns2 size={11} />
                </span>
              )}
              {tab.sleeping && tab.url && (
                <span title="Uyuyor (0 RAM)" style={{ display: 'inline-flex' }}>
                  <Moon size={11} />
                </span>
              )}
              {(tab.audible || tab.muted) && (
                <button
                  className="tab-mini visible"
                  aria-label={tab.muted ? 'Sekmenin sesini aç' : 'Sekmeyi sessize al'}
                  title={tab.muted ? 'Sesi Aç' : 'Sessize Al'}
                  onClick={(e) => {
                    e.stopPropagation();
                    void window.orbit.toggleMuteTab(tab.id);
                  }}
                >
                  {tab.muted ? <VolumeX size={12} /> : <Volume2 size={12} />}
                </button>
              )}
              <button
                className="tab-mini"
                aria-label={`${tab.title || 'Sekmeyi'} kapat`}
                title="Kapat (Ctrl+W)"
                onClick={(e) => {
                  e.stopPropagation();
                  void window.orbit.closeTab(tab.id);
                }}
              >
                <X size={12} />
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <>
      <aside
        className={`sidebar ${collapsed ? 'collapsed' : ''}`}
        aria-label="Kenar çubuğu"
        style={{ width: collapsed ? 58 : width }}
        onMouseEnter={onMouseEnterSidebar}
        onMouseLeave={onMouseLeaveSidebar}
      >
        {/* Integrated Pill URL Bar — opens Zen Floating Omnibar */}
        {!collapsed && (
          <form
            className="url-bar"
            onSubmit={(e) => {
              e.preventDefault();
              onNavigate(urlValue);
            }}
            onMouseDown={(e) => {
              if ((e.target as HTMLElement).closest('button')) return;
              e.preventDefault();
              onOpenOmnibar();
            }}
          >
            <span className={`url-lock ${isHttps ? 'is-secure' : ''}`}>
              {isHttps ? <Lock size={12} /> : <Globe size={12} />}
            </span>
            <input
              ref={urlInputRef}
              className="url-input"
              readOnly
              value={urlValue}
              placeholder="Ara veya adres yaz... (Ctrl+L)"
              onFocus={() => {
                urlInputRef.current?.blur();
                onOpenOmnibar();
              }}
            />
            {activeTab?.url && (
              <>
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
          </form>
        )}

        {/* Inline Find-in-Page Bar (Ctrl+F) */}
        {!collapsed && findOpen && (
          <div className="find-bar">
            <input
              ref={findInputRef}
              className="find-input"
              value={findQuery}
              placeholder="Sayfada ara..."
              onChange={(e) => onFindQueryChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onFindStep(!e.shiftKey);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  onCloseFind();
                }
              }}
            />
            {findQuery && findResult && (
              <span className="find-count">
                {findResult.matches > 0
                  ? `${findResult.activeMatchOrdinal}/${findResult.matches}`
                  : '0/0'}
              </span>
            )}
            <button type="button" className="micro-btn" title="Önceki" onClick={() => onFindStep(false)}>
              <ChevronUp size={13} />
            </button>
            <button type="button" className="micro-btn" title="Sonraki" onClick={() => onFindStep(true)}>
              <ChevronDown size={13} />
            </button>
            <button type="button" className="micro-btn" title="Kapat (Esc)" onClick={onCloseFind}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* Essentials Bar (Global Always-Pinned Top Tiles Across ALL Workspaces) */}
        {essentialTabs.length > 0 && (
          <div className={`essentials-grid ${collapsed ? 'collapsed-grid' : ''}`} role="tablist" aria-label="Essentials sekmeleri">
            {essentialTabs.map((tab) => {
              const isActive = activeWorkspace.activeTabId === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  aria-label={tab.title || 'Essential sekme'}
                  className={`essential-tile ${isActive ? 'active' : ''}`}
                  title={`${tab.title} (Essential — Tüm alanlarda sabit)\nSağ tık: çıkar / böl`}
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
              title="Workspace & Tema Stüdyosu"
              onClick={() => onEditWorkspace(activeWorkspace)}
            >
              <Palette size={14} />
            </button>
          </div>
        ) : (
          <button
            className="ws-head-icon"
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
                      draggable
                      className={`pinned-tile ${isActive ? 'active' : ''} ${tab.sleeping ? 'sleeping' : ''}`}
                      title={`${tab.title}${tab.sleeping ? ' (Uyuyor)' : ''}`}
                      onDragStart={(e) => {
                        setDragTabId(tab.id);
                        e.dataTransfer.setData('text/x-orbit-tab', tab.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => {
                        if (dragTabId && dragTabId !== tab.id) e.preventDefault();
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragTabId && dragTabId !== tab.id) {
                          void window.orbit.reorderTab(dragTabId, tab.id);
                        }
                        setDragTabId(null);
                      }}
                      onDragEnd={() => setDragTabId(null)}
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
              const isDrop = dragOverFolderId === folder.id;
              return (
                <div key={folder.id} className="folder-block">
                  <div
                    className={`folder-row ${isDrop ? 'drag-over-folder' : ''}`}
                    role="button"
                    aria-expanded={!folder.collapsed}
                    aria-label={`${folder.name} klasörü (${fTabs.length} sekme)`}
                    tabIndex={0}
                    onClick={() =>
                      void window.orbit.updateFolder(folder.id, { collapsed: !folder.collapsed })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void window.orbit.updateFolder(folder.id, { collapsed: !folder.collapsed });
                      }
                    }}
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
                      if (dragTabId) {
                        void window.orbit.setTabFolder(dragTabId, folder.id);
                      }
                      setDragTabId(null);
                      setDragOverFolderId(null);
                    }}
                  >
                    {folder.collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    <Folder size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                    <span className="folder-name">{folder.name}</span>
                    <span className="folder-count">{fTabs.length}</span>
                    <button
                      type="button"
                      className="tab-mini"
                      title="Klasörü kaldır (sekmeler korunur)"
                      onClick={(e) => {
                        e.stopPropagation();
                        void window.orbit.deleteFolder(folder.id);
                      }}
                    >
                      <X size={11} />
                    </button>
                  </div>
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
          <div className="downloads-drawer">
            <div className="downloads-head">
              <span>İndirmeler ({downloads.length})</span>
              {downloads.length > 0 && (
                <button
                  type="button"
                  className="micro-btn"
                  title="Tamamlananları temizle"
                  onClick={() => void window.orbit.clearDownloads()}
                >
                  <Trash2 size={12} />
                </button>
              )}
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
                              title="Dosyayı Aç"
                              onClick={() => void window.orbit.openDownload(dl.id)}
                            >
                              <ExternalLink size={12} />
                            </button>
                            <button
                              type="button"
                              className="micro-btn"
                              title="Klasörde Göster"
                              onClick={() => void window.orbit.showDownloadInFolder(dl.id)}
                            >
                              <FolderOpen size={12} />
                            </button>
                          </>
                        )}
                        {dl.state === 'progressing' && (
                          <button
                            type="button"
                            className="micro-btn"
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
          <div className="downloads-drawer" style={{ maxHeight: 260 }}>
            <div className="downloads-head">
              <div className="segmented" style={{ padding: 2 }}>
                <button
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  className={historyTab === 'history' ? 'selected' : ''}
                  onClick={() => setHistoryTab('history')}
                >
                  Geçmiş
                </button>
                <button
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  className={historyTab === 'closed' ? 'selected' : ''}
                  onClick={() => setHistoryTab('closed')}
                >
                  Kapananlar
                </button>
              </div>
              {historyTab === 'history' && historyItems.length > 0 && (
                <button
                  type="button"
                  className="micro-btn"
                  title="Bu alanın geçmişini temizle"
                  onClick={async () => {
                    await window.orbit.clearWorkspaceHistory(activeWorkspace.id);
                    setHistoryItems([]);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>

            {historyTab === 'history' ? (
              <>
                <input
                  className="text-input"
                  style={{ height: 28, fontSize: 12, padding: '0 9px' }}
                  placeholder="Geçmişte ara..."
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                />
                {historyItems.length === 0 ? (
                  <div className="download-meta">Kayıtlı geçmiş yok.</div>
                ) : (
                  historyItems.slice(0, 25).map((item) => (
                    <button
                      key={item.url}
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
                  ))
                )}
              </>
            ) : closedItems.length === 0 ? (
              <div className="download-meta">Son kapatılan sekme yok.</div>
            ) : (
              closedItems.slice(0, 20).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="history-row"
                  title={item.url}
                  onClick={() => {
                    void window.orbit.createTab(activeWorkspace.id, item.url, true);
                    setDrawer('none');
                  }}
                >
                  <RotateCcw size={11} style={{ flexShrink: 0, color: 'var(--muted)' }} />
                  <span className="history-title">{item.title}</span>
                </button>
              ))
            )}
          </div>
        )}

        {/* Inline Bookmarks Drawer */}
        {!collapsed && drawer === 'bookmarks' && (
          <div className="downloads-drawer" style={{ maxHeight: 260 }}>
            <div className="downloads-head">
              <span>Yer İmleri ({visibleBookmarks.length})</span>
              <button
                type="button"
                className="micro-btn"
                title="HTML / JSON dosyasından yer imi içe aktar"
                aria-label="Yer imlerini içe aktar"
                onClick={async () => {
                  const res = await window.orbit.importBookmarks('file');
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
            </div>
            <input
              className="text-input"
              style={{ height: 28, fontSize: 12, padding: '0 9px' }}
              placeholder="Yer imlerinde ara..."
              value={bookmarkQuery}
              onChange={(e) => setBookmarkQuery(e.target.value)}
            />
            {visibleBookmarks.length === 0 ? (
              <div className="download-meta">Kayıtlı yer imi yok. Ctrl+D ile ekleyin.</div>
            ) : (
              visibleBookmarks.slice(0, 40).map((bm) => (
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
                title={`${ws.name} (Alt+${idx + 1})${ws.ephemeral ? ' · Gizli alan (geçici)' : ws.isolated ? ' · İzole' : ''}\nSürükle: sırala · Sağ tık: tema / düzenle`}
                onDragStart={(e) => {
                  setDragWsId(ws.id);
                  e.dataTransfer.setData('text/x-orbit-workspace', ws.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if ((dragWsId && dragWsId !== ws.id) || (dragTabId && ws.id !== activeWorkspace.id)) {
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
                  } else if (dragTabId && ws.id !== activeWorkspace.id) {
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
            aria-label="Yeni workspace oluştur"
            title="Yeni Workspace Oluştur"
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
                className={`micro-btn ${drawer === 'bookmarks' ? 'is-accent' : ''}`}
                aria-label="Yer imleri"
                aria-expanded={drawer === 'bookmarks'}
                title="Yer İmleri (Ctrl+Shift+O)"
                onClick={() => setDrawer((d) => (d === 'bookmarks' ? 'none' : 'bookmarks'))}
              >
                <Bookmark size={14} />
              </button>
              <button
                className={`micro-btn ${drawer === 'history' ? 'is-accent' : ''}`}
                aria-label="Geçmiş ve son kapanan sekmeler"
                aria-expanded={drawer === 'history'}
                title="Geçmiş ve Son Kapanan Sekmeler (Ctrl+H)"
                onClick={() => setDrawer((d) => (d === 'history' ? 'none' : 'history'))}
              >
                <Clock size={14} />
              </button>
              <button
                className={`micro-btn ${drawer === 'downloads' ? 'is-accent' : ''}`}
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
            title="Yedekleme (Snapshots) & Ayarlar"
            onClick={onOpenSettings}
          >
            <Settings size={14} />
          </button>
        </div>
      </aside>

      {!collapsed && <div className="sidebar-resizer" onMouseDown={onStartResize} />}
    </>
  );
};
