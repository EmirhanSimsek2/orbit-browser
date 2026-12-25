import React, { forwardRef, useEffect, useMemo, useState } from 'react';
import { Bookmark, ExternalLink, FolderOpen, Globe, RotateCcw, RotateCw, Trash2, Upload, X } from 'lucide-react';
import type { BookmarkItem, ClosedTabItem, DownloadItemState, HistoryItem } from '../../shared/types';
import { bookmarkImportText } from '../labels';

const HISTORY_PAGE = 25;
const CLOSED_PAGE = 20;
const BOOKMARK_PAGE = 40;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DrawerCloseButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" className="micro-btn" aria-label="Paneli kapat" title="Kapat (Esc)" onClick={onClick}>
    <X size={12} />
  </button>
);

const MoreButton: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button type="button" className="more-row" onClick={onClick}>
    Daha fazla göster
  </button>
);

interface DrawerFrameProps {
  maxHeight?: number;
  onClose: () => void;
  children: React.ReactNode;
}

/** Panel above the workspace rail. It can take the focus, so Escape closes it. */
const DrawerFrame = forwardRef<HTMLDivElement, DrawerFrameProps>(function DrawerFrame({ maxHeight, onClose, children }, ref) {
  return (
    <div
      className="downloads-drawer"
      style={{ maxHeight }}
      ref={ref}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      {children}
    </div>
  );
});

interface DownloadsDrawerProps {
  downloads: DownloadItemState[];
  onClose: () => void;
}

export const DownloadsDrawer = forwardRef<HTMLDivElement, DownloadsDrawerProps>(function DownloadsDrawer(
  { downloads, onClose },
  ref
) {
  return (
    <DrawerFrame ref={ref} onClose={onClose}>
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
          <DrawerCloseButton onClick={onClose} />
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
    </DrawerFrame>
  );
});

export interface HistoryView {
  tab: 'history' | 'closed';
  query: string;
}

interface HistoryDrawerProps {
  workspaceId: string;
  /** The lists are read again when it changes. */
  tabCount: number;
  view: HistoryView;
  onViewChange: (view: HistoryView) => void;
  /** A row was opened, so the drawer is done. */
  onOpened: () => void;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

/** Visited pages of the workspace, and the tabs that were closed last. */
export const HistoryDrawer = forwardRef<HTMLDivElement, HistoryDrawerProps>(function HistoryDrawer(
  { workspaceId, tabCount, view, onViewChange, onOpened, onClose, onToast },
  ref
) {
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [closedItems, setClosedItems] = useState<ClosedTabItem[]>([]);
  const [listLimit, setListLimit] = useState(1); // pages shown

  useEffect(() => {
    setListLimit(1);
  }, [view, workspaceId]);

  // Refresh History / Closed Tabs when the query or the tabs change
  useEffect(() => {
    let active = true;
    const load = async () => {
      if (view.tab === 'history') {
        const list = await window.orbit.getHistory(view.query, workspaceId);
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
  }, [view.tab, view.query, workspaceId, tabCount, onToast]);

  return (
    <DrawerFrame ref={ref} maxHeight={260} onClose={onClose}>
      <div className="downloads-head">
        <div className="segmented" style={{ padding: 2 }}>
          <button
            type="button"
            style={{ padding: '2px 8px', fontSize: 11 }}
            className={view.tab === 'history' ? 'selected' : ''}
            aria-pressed={view.tab === 'history'}
            onClick={() => onViewChange({ ...view, tab: 'history' })}
          >
            Geçmiş
          </button>
          <button
            type="button"
            style={{ padding: '2px 8px', fontSize: 11 }}
            className={view.tab === 'closed' ? 'selected' : ''}
            aria-pressed={view.tab === 'closed'}
            onClick={() => onViewChange({ ...view, tab: 'closed' })}
          >
            Kapananlar
          </button>
        </div>
        <div className="downloads-head-actions">
          {view.tab === 'history' && historyItems.length > 0 && (
            <button
              type="button"
              className="micro-btn"
              aria-label="Bu alanın geçmişini temizle"
              title="Bu alanın geçmişini temizle"
              onClick={async () => {
                try {
                  // Main asks for confirmation; false means the user kept the history
                  if (await window.orbit.clearWorkspaceHistory(workspaceId)) setHistoryItems([]);
                } catch {
                  onToast?.('Geçmiş temizlenemedi.');
                }
              }}
            >
              <Trash2 size={12} />
            </button>
          )}
          <DrawerCloseButton onClick={onClose} />
        </div>
      </div>

      {view.tab === 'history' ? (
        <>
          <input
            className="text-input"
            style={{ height: 28, fontSize: 12, padding: '0 9px' }}
            aria-label="Geçmişte ara"
            placeholder="Geçmişte ara..."
            value={view.query}
            onChange={(e) => onViewChange({ ...view, query: e.target.value })}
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
                    void window.orbit.createTab(workspaceId, item.url, true);
                    onOpened();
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
                      await window.orbit.deleteHistoryEntry(item.url, workspaceId);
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
                onOpened();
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
    </DrawerFrame>
  );
});

interface BookmarksDrawerProps {
  workspaceId: string;
  bookmarks: BookmarkItem[];
  query: string;
  onQueryChange: (query: string) => void;
  onOpened: () => void;
  onClose: () => void;
  onToast?: (msg: string) => void;
}

export const BookmarksDrawer = forwardRef<HTMLDivElement, BookmarksDrawerProps>(function BookmarksDrawer(
  { workspaceId, bookmarks, query, onQueryChange, onOpened, onClose, onToast },
  ref
) {
  const [listLimit, setListLimit] = useState(1); // pages shown

  useEffect(() => {
    setListLimit(1);
  }, [query, workspaceId]);

  const visibleBookmarks = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr');
    return bookmarks.filter((b) => {
      if (b.workspaceId !== null && b.workspaceId !== workspaceId) return false;
      return (
        !q ||
        b.title.toLocaleLowerCase('tr').includes(q) ||
        b.url.toLocaleLowerCase('tr').includes(q) ||
        Boolean(b.folder?.toLocaleLowerCase('tr').includes(q))
      );
    });
  }, [bookmarks, query, workspaceId]);

  return (
    <DrawerFrame ref={ref} maxHeight={260} onClose={onClose}>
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
                onToast?.(bookmarkImportText(res));
              } else if (res.error) {
                onToast?.(`Hata: ${res.error}`);
              }
            }}
          >
            <Upload size={12} />
          </button>
          <DrawerCloseButton onClick={onClose} />
        </div>
      </div>
      <input
        className="text-input"
        style={{ height: 28, fontSize: 12, padding: '0 9px' }}
        aria-label="Yer imlerinde ara"
        placeholder="Yer imlerinde ara..."
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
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
                void window.orbit.createTab(workspaceId, bm.url, true);
                onOpened();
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
    </DrawerFrame>
  );
});
