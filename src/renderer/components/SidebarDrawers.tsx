import React, { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, ExternalLink, FolderOpen, Globe, RotateCcw, RotateCw, Trash2, Upload, X } from 'lucide-react';
import { DEFAULT_UI_LANGUAGE, localeTag, t as translate } from '../../shared/i18n';
import type { BookmarkItem, ClosedTabItem, DownloadItemState, HistoryItem, UiLanguage } from '../../shared/types';
import { matchesSearch } from '../../shared/text';
import { useI18n } from '../i18n';
import { bookmarkImportText } from '../labels';

const HISTORY_PAGE = 25;
const CLOSED_PAGE = 20;
const BOOKMARK_PAGE = 40;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DrawerCloseButton: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="micro-btn"
      aria-label={t('drawer.closeAria')}
      title={t('drawer.closeTitle')}
      onClick={onClick}
    >
      <X size={12} />
    </button>
  );
};

const MoreButton: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const { t } = useI18n();
  return (
    <button type="button" className="more-row" onClick={onClick}>
      {t('drawer.showMore')}
    </button>
  );
};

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
  const { lang, t } = useI18n();
  return (
    <DrawerFrame ref={ref} onClose={onClose}>
      <div className="downloads-head">
        <span>{t('drawer.downloadsTitle', { count: downloads.length })}</span>
        <div className="downloads-head-actions">
          {downloads.length > 0 && (
            <button
              type="button"
              className="micro-btn"
              aria-label={t('drawer.clearCompletedAria')}
              title={t('drawer.clearCompletedTitle')}
              onClick={() => void window.orbit.clearDownloads()}
            >
              <Trash2 size={12} />
            </button>
          )}
          <DrawerCloseButton onClick={onClose} />
        </div>
      </div>
      {downloads.length === 0 ? (
        <div className="download-meta">{t('drawer.noDownloads')}</div>
      ) : (
        downloads.map((dl) => {
          const pct =
            dl.totalBytes > 0 ? Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100)) : 0;
          const pctText = lang === 'tr' ? `%${pct}` : `${pct}%`;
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
                        aria-label={t('drawer.openFileAria', { filename: dl.filename })}
                        title={t('drawer.openFileTitle')}
                        onClick={() => void window.orbit.openDownload(dl.id)}
                      >
                        <ExternalLink size={12} />
                      </button>
                      <button
                        type="button"
                        className="micro-btn"
                        aria-label={t('drawer.showFolderAria', { filename: dl.filename })}
                        title={t('drawer.showFolderTitle')}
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
                      aria-label={t('drawer.retryAria', { filename: dl.filename })}
                      title={t('drawer.retryTitle')}
                      onClick={() => void window.orbit.retryDownload(dl.id)}
                    >
                      <RotateCw size={12} />
                    </button>
                  )}
                  {dl.state === 'progressing' && (
                    <button
                      type="button"
                      className="micro-btn"
                      aria-label={t('drawer.cancelAria', { filename: dl.filename })}
                      title={t('common.cancel')}
                      onClick={() => void window.orbit.cancelDownload(dl.id)}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>
              <div className="download-meta">
                {dl.state === 'completed'
                  ? t('drawer.dlCompleted', { size: formatBytes(dl.receivedBytes) })
                  : dl.state === 'progressing'
                    ? `${formatBytes(dl.receivedBytes)}${dl.totalBytes > 0 ? ` / ${formatBytes(dl.totalBytes)} (${pctText})` : ''}`
                    : dl.state === 'cancelled'
                      ? t('drawer.dlCancelled')
                      : t('drawer.dlInterrupted')}
              </div>
              {dl.state === 'progressing' && (
                <div className={`download-bar ${dl.totalBytes > 0 ? '' : 'is-indeterminate'}`}>
                  <i style={dl.totalBytes > 0 ? { width: `${pct}%` } : undefined} />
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

export interface HistoryDayGroup {
  key: string;
  label: string;
  items: HistoryItem[];
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** Local-time day heading for history items: Today, Yesterday, or a localized calendar date. */
export function formatHistoryDayLabel(
  timestamp: number,
  now: number = Date.now(),
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  const itemDate = new Date(timestamp);
  const nowDate = new Date(now);
  const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const yesterdayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1).getTime();
  const itemStart = new Date(itemDate.getFullYear(), itemDate.getMonth(), itemDate.getDate()).getTime();

  if (itemStart === todayStart) return translate(lang, 'drawer.today');
  if (itemStart === yesterdayStart) return translate(lang, 'drawer.yesterday');

  const sameYear = itemDate.getFullYear() === nowDate.getFullYear();
  return itemDate.toLocaleDateString(localeTag(lang), {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** Groups chronologically sorted history items by local calendar day. */
export function groupHistoryByDay(
  items: ReadonlyArray<HistoryItem>,
  now: number = Date.now(),
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): HistoryDayGroup[] {
  const groups: HistoryDayGroup[] = [];
  let current: HistoryDayGroup | null = null;
  for (const item of items) {
    const key = localDayKey(new Date(item.lastVisitedAt));
    if (!current || current.key !== key) {
      current = { key, label: formatHistoryDayLabel(item.lastVisitedAt, now, lang), items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }
  return groups;
}

/** Visited pages of the workspace, and the tabs that were closed last. */
export const HistoryDrawer = forwardRef<HTMLDivElement, HistoryDrawerProps>(function HistoryDrawer(
  { workspaceId, tabCount, view, onViewChange, onOpened, onClose, onToast },
  ref
) {
  const { lang, t } = useI18n();
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [closedItems, setClosedItems] = useState<ClosedTabItem[]>([]);
  const [listLimit, setListLimit] = useState(1); // pages shown
  const drawerNodeRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollTopRef = useRef<number | null>(null);

  const setDrawerRef = useCallback(
    (node: HTMLDivElement | null) => {
      drawerNodeRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref]
  );

  useEffect(() => {
    setListLimit(1);
    pendingScrollTopRef.current = null;
  }, [view.tab, view.query, workspaceId]);

  const requestedHistoryCount = listLimit * HISTORY_PAGE;

  // Refresh History / Closed Tabs when the query, page limit, or tabs change
  useEffect(() => {
    let active = true;
    const load = async () => {
      if (view.tab === 'history') {
        const list = await window.orbit.getHistory(view.query, workspaceId, requestedHistoryCount + 1);
        if (active) {
          setHasMoreHistory(list.length > requestedHistoryCount);
          setHistoryItems(list.slice(0, requestedHistoryCount));
        }
      } else {
        const list = await window.orbit.getClosedTabs();
        if (active) setClosedItems(list);
      }
    };
    load().catch(() => {
      if (active) onToast?.(t('drawer.historyLoadErr'));
    });
    return () => {
      active = false;
    };
  }, [view.tab, view.query, workspaceId, tabCount, requestedHistoryCount, onToast, t]);

  // Keep scroll position when loading more history rows
  useLayoutEffect(() => {
    if (pendingScrollTopRef.current !== null && drawerNodeRef.current) {
      drawerNodeRef.current.scrollTop = pendingScrollTopRef.current;
      pendingScrollTopRef.current = null;
    }
  }, [historyItems]);

  const isSearching = view.query.trim().length > 0;
  const groupedHistory = useMemo(
    () => (isSearching ? [] : groupHistoryByDay(historyItems, Date.now(), lang)),
    [isSearching, historyItems, lang]
  );

  const renderHistoryRow = (item: HistoryItem) => (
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
        aria-label={t('drawer.historyDeleteAria', { title: item.title })}
        title={t('drawer.historyDeleteTitle')}
        onClick={async () => {
          try {
            await window.orbit.deleteHistoryEntry(item.url, workspaceId);
            setHistoryItems((items) => items.filter((i) => i.url !== item.url));
          } catch {
            onToast?.(t('drawer.historyDeleteErr'));
          }
        }}
      >
        <X size={11} />
      </button>
    </div>
  );

  return (
    <DrawerFrame ref={setDrawerRef} maxHeight={260} onClose={onClose}>
      <div className="downloads-head">
        <div className="segmented" style={{ padding: 2 }}>
          <button
            type="button"
            style={{ padding: '2px 8px', fontSize: 11 }}
            className={view.tab === 'history' ? 'selected' : ''}
            aria-pressed={view.tab === 'history'}
            onClick={() => onViewChange({ ...view, tab: 'history' })}
          >
            {t('drawer.historyTab')}
          </button>
          <button
            type="button"
            style={{ padding: '2px 8px', fontSize: 11 }}
            className={view.tab === 'closed' ? 'selected' : ''}
            aria-pressed={view.tab === 'closed'}
            onClick={() => onViewChange({ ...view, tab: 'closed' })}
          >
            {t('drawer.closedTab')}
          </button>
        </div>
        <div className="downloads-head-actions">
          {view.tab === 'history' && historyItems.length > 0 && (
            <button
              type="button"
              className="micro-btn"
              aria-label={t('drawer.clearHistoryAria')}
              title={t('drawer.clearHistoryAria')}
              onClick={async () => {
                try {
                  // Main asks for confirmation; false means the user kept the history
                  if (await window.orbit.clearWorkspaceHistory(workspaceId)) {
                    setHistoryItems([]);
                    setHasMoreHistory(false);
                  }
                } catch {
                  onToast?.(t('drawer.clearHistoryErr'));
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
            aria-label={t('drawer.searchHistoryAria')}
            placeholder={t('drawer.searchHistoryPh')}
            value={view.query}
            onChange={(e) => onViewChange({ ...view, query: e.target.value })}
          />
          {historyItems.length === 0 ? (
            <div className="download-meta">
              {t(isSearching ? 'drawer.noHistorySearch' : 'drawer.noHistory')}
            </div>
          ) : isSearching ? (
            historyItems.map(renderHistoryRow)
          ) : (
            groupedHistory.map((group) => (
              <React.Fragment key={group.key}>
                <div className="history-day-heading">{group.label}</div>
                {group.items.map(renderHistoryRow)}
              </React.Fragment>
            ))
          )}
          {hasMoreHistory && (
            <MoreButton
              onClick={() => {
                if (drawerNodeRef.current) {
                  pendingScrollTopRef.current = drawerNodeRef.current.scrollTop;
                }
                setListLimit((n) => n + 1);
              }}
            />
          )}
        </>
      ) : closedItems.length === 0 ? (
        <div className="download-meta">{t('drawer.noClosedTabs')}</div>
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

export function filterBookmarks(bookmarks: BookmarkItem[], workspaceId: string, query: string): BookmarkItem[] {
  return bookmarks.filter(
    (b) => (b.workspaceId === null || b.workspaceId === workspaceId) && matchesSearch(query, [b.title, b.url, b.folder])
  );
}

export const BookmarksDrawer = forwardRef<HTMLDivElement, BookmarksDrawerProps>(function BookmarksDrawer(
  { workspaceId, bookmarks, query, onQueryChange, onOpened, onClose, onToast },
  ref
) {
  const { lang, t } = useI18n();
  const [listLimit, setListLimit] = useState(1); // pages shown

  useEffect(() => {
    setListLimit(1);
  }, [query, workspaceId]);

  const visibleBookmarks = useMemo(
    () => filterBookmarks(bookmarks, workspaceId, query),
    [bookmarks, query, workspaceId]
  );

  return (
    <DrawerFrame ref={ref} maxHeight={260} onClose={onClose}>
      <div className="downloads-head">
        <span>{t('drawer.bookmarksTitle', { count: visibleBookmarks.length })}</span>
        <div className="downloads-head-actions">
          <button
            type="button"
            className="micro-btn"
            title={t('drawer.importBmTitle')}
            aria-label={t('drawer.importBmAria')}
            onClick={async () => {
              const res = await window.orbit
                .importBookmarks('file')
                .catch(() => ({ ok: false, added: 0, skipped: 0, limitReached: false, error: t('drawer.importBmErr') }));
              if (res.ok) {
                onToast?.(bookmarkImportText(res, lang));
              } else if (res.error) {
                onToast?.(t('drawer.errorPrefix', { error: res.error }));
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
        aria-label={t('drawer.searchBmAria')}
        placeholder={t('drawer.searchBmPh')}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
      />
      {visibleBookmarks.length === 0 ? (
        <div className="download-meta">
          {t(query.trim() ? 'drawer.noBmSearch' : 'drawer.noBm')}
        </div>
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
              aria-label={t('drawer.deleteBmAria', { title: bm.title })}
              title={t('drawer.deleteBmTitle')}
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
