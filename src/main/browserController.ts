import { app, BaseWindow, dialog, net, session, type Input } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuthPromptRequest,
  BookmarkItem,
  BrowserSettings,
  BrowserState,
  ClosedTabItem,
  CreateWorkspaceInput,
  FindResultState,
  HistoryItem,
  MemoryStats,
  PasswordAnswer,
  PasswordCopyResult,
  PasswordExportResult,
  PasswordGenerateOptions,
  PasswordHealthReport,
  PasswordImportResult,
  PasswordRevealResult,
  PasswordSummary,
  PasswordTotpResult,
  PasswordUpsertInput,
  PersistedBrowserState,
  PersistedTab,
  SavedThemeTemplate,
  ScreenShareAnswer,
  ScreenShareRequest,
  SitePermission,
  SuggestionItem,
  Tab,
  TabFolder,
  TotpCodeResult,
  UpdateWorkspaceInput,
  ViewportBounds,
  Workspace,
  WorkspaceAppearance,
} from '../shared/types';
import {
  createDefaultAppearance,
  DEFAULT_SHORTCUTS,
  isValidHex,
  MAX_SHORTCUTS,
  MAX_THEME_TEMPLATES,
  normalizeAppearance,
} from '../shared/themeModel';
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  resolveActiveSplitPair,
  type SplitPair,
} from '../shared/splitView';
import { trimIcon } from '../shared/text';
import { describeMediaGrants } from '../shared/mediaGrants';
import { isSameZoom, ZOOM_STEPS, zoomForHost } from '../shared/zoom';
import { isFiniteNumber } from './ipcSecurity';
import { createId, DEFAULT_SETTINGS, MAX_BOOKMARKS, sanitizeSettings, StorageEngine } from './storage';
import { SessionPolicy } from './sessionPolicy';
import { ScreenSharePrompt } from './screenShare';
import { type PageRequest, ViewManager, VISUAL_ZOOM_MAX, VISUAL_ZOOM_MIN } from './viewManager';
import { routeKeyboardInput } from './shortcutRouter';
import { showTabContextMenuPopup, showWorkspaceContextMenuPopup } from './menuFactory';
import {
  bookmarkUrlKey,
  extractHostname,
  formatSiteForPrompt,
  resolveUserNavigation,
  sanitizePageUrl,
  sanitizeStoredTabUrl,
  stripUrlCredentials,
} from './urlUtils';
import { HistoryStore, MAX_HISTORY_PER_SCOPE } from './historyStore';
import { PasswordManager } from './passwordManager';
import { PasswordStore, toLoginOrigin } from './passwordStore';
import { readPasswordCsvFile, type ImportedPassword } from './passwordsImport';
import {
  auditPasswords,
  decryptPasswordBackup,
  encryptPasswordBackup,
  generateStrongPassword,
  generateTotpCode,
  MAX_ENCRYPTED_BACKUP_BYTES,
  MIN_BACKUP_PASSPHRASE_LENGTH,
  normalizeTotpInput,
  serializePasswordsCsv,
  type HibpFetcher,
} from './passwordExtras';
import { writeFileAtomicSync } from './fileUtils';
import { SecretClipboard } from './secretClipboard';
import { verifyWindowsUser } from './userVerification';
import {
  BookmarkHydrationCache,
  FaviconStore,
  isSafeInlineRasterDataUrl,
} from './faviconService';
import {
  buildMergedSuggestions,
  fetchRemoteSearchSuggestions,
  shouldFetchRemoteSuggestions,
} from './suggestions';
import {
  isTabEligibleForAutoSleep,
  shouldClearWorkspaceDataOnDelete,
} from './tabPolicy';
import { mergeBookmarksWithLimit } from './bookmarksImport';
import { isAllowedLaunchUrl } from './launchArgs';

function hydrateRuntimeTab(t: PersistedTab, wake: boolean, settings: BrowserSettings): Tab {
  const host = t.url ? extractHostname(t.url) : null;
  const zoomFactor = zoomForHost(settings, host);
  return {
    ...t,
    sleeping: !wake,
    explicitlySlept: false,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    audible: false,
    zoomFactor,
    error: null,
  };
}

/** A typed emoji is limited like in the saved file; the names of built-in icons stay as they are. */
const toStoredIcon = (icon: string | undefined, iconType: Workspace['iconType'] | undefined): string =>
  iconType === 'emoji' ? trimIcon(icon ?? '') : (icon ?? '');

export const DEFAULT_HISTORY_LIMIT = 60;

/** Valid history page size: integer in 1..MAX_HISTORY_PER_SCOPE (clamped above, default 60 otherwise). */
export function resolveHistoryLimit(limit: unknown): number {
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) {
    return DEFAULT_HISTORY_LIMIT;
  }
  return Math.min(limit, MAX_HISTORY_PER_SCOPE);
}

export class BrowserController {
  private window: BaseWindow;
  private storage: StorageEngine;
  private history: HistoryStore;
  private faviconStore: FaviconStore;
  private passwordStore: PasswordStore;
  private passwords: PasswordManager;
  private secretClipboard = new SecretClipboard();
  private verifyingUser = false;
  /** Per-entry in-memory deadline until which 2FA (TOTP) reads/copies reuse a prior Windows Hello check. */
  private totpVerifiedUntil = new Map<string, number>();
  private importingPasswords = false;
  private screenShare: ScreenSharePrompt;
  private sessionPolicy: SessionPolicy;
  private viewManager: ViewManager;

  private workspaces: Workspace[];
  private folders: TabFolder[];
  private tabs: Tab[];
  private bookmarks: BookmarkItem[];
  private bookmarksVersion = 0;
  private bookmarkHydrationCache = new BookmarkHydrationCache();
  private activeWorkspaceId: string;
  private themeTemplates: SavedThemeTemplate[];
  private settings: BrowserSettings;
  private updatedAt: number;

  private closedTabStack: Array<ClosedTabItem & { pinned: boolean }> = [];
  private ephemeralZoomFactors = new Map<string, Map<string, number>>();
  /** By private partition: hosts whose adblock state differs from the saved allowlist (RAM only). */
  private ephemeralAdblockOverrides = new Map<string, Set<string>>();
  /** `settings.adBlockAllowlist` as a Set. Settings are replaced, never changed, so a new array means new content. */
  private allowlistIndex: { source: string[]; hosts: Set<string> } = { source: [], hosts: new Set() };
  private lastSentBookmarks: BookmarkItem[] | null = null;
  private suggestionAbort: AbortController | null = null;
  private shuttingDown = false;
  /** Sessions being cleared right now, by partition. No page may load in them meanwhile. */
  private sessionClears = new Map<string, Promise<boolean>>();

  private hibernationTimer: NodeJS.Timeout | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private metadataPersistTimer: NodeJS.Timeout | null = null;
  private static readonly METADATA_PERSIST_MS = 15_000;
  private onStateBroadcast: (state: BrowserState) => void;
  private onBookmarksChanged: (bookmarks: BookmarkItem[]) => void;
  private onFocusShell: () => void;
  private onShellVisualZoomLimits?: (min: number, max: number) => Promise<void> | void;
  private shellVisualZoomChain = Promise.resolve();
  private onShortcut: (action: string) => void;
  private onToast: (message: string) => void;
  private onFindResult: (result: FindResultState) => void;
  private onAuthRequired: (req: AuthPromptRequest) => void;
  private onAuthCancelled: (requestId: string) => void;

  constructor(
    window: BaseWindow,
    storage: StorageEngine,
    initial: PersistedBrowserState,
    hooks: {
      onStateBroadcast: (state: BrowserState) => void;
      onBookmarksChanged: (bookmarks: BookmarkItem[]) => void;
      onFocusShell: () => void;
      onShellVisualZoomLimits?: (min: number, max: number) => Promise<void> | void;
      onShortcut: (action: string) => void;
      onToast: (message: string) => void;
      onFindResult: (result: FindResultState) => void;
      onAuthRequired: (req: AuthPromptRequest) => void;
      onAuthCancelled: (requestId: string) => void;
      onScreenShareRequested: (req: ScreenShareRequest) => void;
      onScreenShareCancelled: (requestId: string) => void;
    },
    private verifyUser: typeof verifyWindowsUser = verifyWindowsUser
  ) {
    this.window = window;
    this.storage = storage;
    this.onStateBroadcast = hooks.onStateBroadcast;
    this.onBookmarksChanged = hooks.onBookmarksChanged;
    this.onFocusShell = hooks.onFocusShell;
    this.onShellVisualZoomLimits = hooks.onShellVisualZoomLimits;
    this.onShortcut = hooks.onShortcut;
    this.onToast = hooks.onToast;
    this.onFindResult = hooks.onFindResult;
    this.onAuthRequired = hooks.onAuthRequired;
    this.onAuthCancelled = hooks.onAuthCancelled;

    this.workspaces = initial.workspaces;
    this.folders = initial.folders;
    this.bookmarks = initial.bookmarks ?? [];
    this.activeWorkspaceId = initial.activeWorkspaceId;
    this.themeTemplates = initial.themeTemplates;
    this.settings = initial.settings;
    this.updatedAt = initial.updatedAt;

    const activeWs = this.workspaces.find((w) => w.id === this.activeWorkspaceId) || this.workspaces[0];
    const bootWakeIds = new Set<string>();
    if (activeWs?.activeTabId) bootWakeIds.add(activeWs.activeTabId);
    if (activeWs?.splitTabIds && activeWs.activeTabId && activeWs.splitTabIds.includes(activeWs.activeTabId)) {
      bootWakeIds.add(activeWs.splitTabIds[0]);
      bootWakeIds.add(activeWs.splitTabIds[1]);
    }
    this.tabs = initial.tabs.map((t) =>
      hydrateRuntimeTab(t, bootWakeIds.has(t.id), this.settings)
    );
    this.closedTabStack = (initial.closedTabs ?? []).map((c) => ({
      ...c,
      pinned: Boolean(c.pinned),
    }));

    this.history = new HistoryStore(this.storage.dataDir, () =>
      this.onToast('Geçmiş diske kaydedilemedi. Orbit yeniden deneyecek.')
    );
    this.faviconStore = new FaviconStore(this.storage.dataDir);
    this.seedFaviconStoreFromLegacy(initial);
    for (const tab of this.tabs) {
      this.hydrateTabFavicon(tab);
    }

    this.passwordStore = new PasswordStore(this.storage.dataDir);
    this.passwords = new PasswordManager(this.passwordStore, {
      isSavingEnabled: () => this.settings.savePasswords,
      onOffersChanged: () => {
        if (!this.shuttingDown) this.scheduleBroadcast();
      },
      onToast: (msg) => this.onToast(msg),
    });

    this.screenShare = new ScreenSharePrompt({
      onRequest: hooks.onScreenShareRequested,
      onCancelled: hooks.onScreenShareCancelled,
    });

    this.sessionPolicy = new SessionPolicy(
      this.window,
      this.storage.dataDir,
      () => this.settings,
      (partition, host) => this.isAdblockPaused(partition, host),
      () => this.scheduleBroadcast(),
      (webContentsId) => this.viewManager.syncMediaGrants(webContentsId),
      this.screenShare,
      (webContentsId) => this.viewManager.isPageInView(webContentsId),
      (msg) => this.onToast(msg)
    );

    this.viewManager = new ViewManager(this.window, this.sessionPolicy, {
      getTab: (tabId) => this.tabs.find((t) => t.id === tabId),
      getTabPartition: (tabId) => this.getTabPartition(tabId),
      isSessionClearing: (tabId) => this.sessionClears.has(this.getTabPartition(tabId)),
      getSiteZoom: (host, tabId) => {
        const tab = this.tabs.find((t) => t.id === tabId);
        const ws = tab ? this.workspaces.find((w) => w.id === tab.workspaceId) : undefined;
        if (ws?.ephemeral) {
          return this.ephemeralZoomFactors.get(ws.id)?.get(host) ?? this.settings.defaultZoom;
        }
        return zoomForHost(this.settings, host);
      },
      onZoomChanged: (tabId, direction) => void this.setZoom(direction, tabId),
      onAttachedViewsChanged: () => this.syncShellVisualZoom(),
      onKeyboardInput: (input) => this.handleKeyboardInput(input, 'page'),
      onTabFocused: (tabId) => {
        const ws = this.getActiveWorkspace();
        if (ws && ws.activeTabId !== tabId) {
          const prev = this.getActiveTab();
          this.stampTabDeactivated(prev);
          ws.activeTabId = tabId;
          const next = this.tabs.find((t) => t.id === tabId);
          if (next) next.lastActiveAt = Date.now();
          this.scheduleBroadcast();
        }
      },
      onOpenPageUrlInTab: (sourceTabId, url, activate, request) => {
        const src = this.tabs.find((t) => t.id === sourceTabId);
        const ws = src ? this.workspaceForNewTabFrom(src) : this.getActiveWorkspace();
        const leavesWorkspace = Boolean(src?.essential) && ws.id !== this.activeWorkspaceId;
        this.createTabFromSafeUrl(ws.id, url, activate, request);
        if (leavesWorkspace) {
          this.onToast(`Bağlantı "${ws.name}" alanında açıldı: Essentials sekmesinin oturumu orada.`);
        }
      },
      onTabRuntimeChanged: (_tabId, persist) => {
        if (persist === 'normal') {
          this.persist(false);
        } else if (persist === 'lazy') {
          this.scheduleLazyPersist();
        } else if (persist === 'flush-lazy') {
          this.flushLazyPersistIfPending();
        }
        this.scheduleBroadcast();
      },
      onPageVisited: (tabId, url, title) => {
        const scope = this.getTabHistoryScope(tabId);
        if (scope) this.history.recordVisit(scope, url, title);
      },
      onPageMetaUpdated: (tabId, url, patch) => {
        const scope = this.getTabHistoryScope(tabId);
        if (!scope) return;
        if (patch.title) {
          this.history.updateMetadata(scope, url, { title: patch.title });
        }
        if (patch.favicon) {
          const host = extractHostname(url);
          if (host) {
            this.faviconStore.set(scope, host, patch.favicon);
          }
        }
      },
      onTabError: (tabId, error) => {
        const tab = this.tabs.find((t) => t.id === tabId);
        if (!tab) return;
        tab.error = error;
        this.syncActiveView();
        this.scheduleBroadcast();
      },
      onFindResult: (result) => this.onFindResult(result),
      onFullscreenChanged: () => {
        this.scheduleBroadcast();
      },
      onFullscreenHintChanged: () => this.scheduleBroadcast(),
      onAuthRequired: (req) => {
        this.onAuthRequired(req);
        // The shell shows the prompt only while its tab is visible, so it cannot pose as another page
        if (!this.getProtectedVisibleTabIds().has(req.tabId)) {
          this.onToast(
            `Arka plandaki bir sekme (${req.pageHost || req.host}) oturum bilgisi istiyor. Yanıtlamak için o sekmeye geçin.`
          );
        }
      },
      onAuthCancelled: (requestId) => this.onAuthCancelled(requestId),
      onToast: (msg) => this.onToast(msg),
      confirmLeavePage: (tabId) => this.confirmLeavePage(tabId),
      onPageClosed: (tabId) => {
        if (!this.shuttingDown) this.finalizeCloseTab(tabId);
      },
      getStoredFavicon: (tabId, url) => {
        const scope = this.getTabHistoryScope(tabId);
        return scope ? this.faviconStore.get(scope, extractHostname(url)) : undefined;
      },
      onPageCreated: (tabId, wc) => this.passwords.attach(tabId, wc),
      onPopupCreated: (popupId, ownerTabId, wc) => this.passwords.attach(popupId, wc, ownerTabId),
      getSavedAccounts: (tabId) => this.passwords.getAccounts(tabId),
      onFillAccount: (tabId, entryId) => void this.fillPassword(tabId, entryId),
      onGeneratePassword: (pageId) => this.generateAndFillPassword(pageId),
    });

    this.startHibernationWatcher();
    this.storage.startPeriodicSnapshots(() => this.toPersistedState());
    this.syncActiveView();
  }

  getState(): BrowserState {
    return {
      version: 2,
      updatedAt: this.updatedAt,
      activeWorkspaceId: this.activeWorkspaceId,
      workspaces: this.workspaces,
      folders: this.folders,
      tabs: this.tabs,
      themeTemplates: this.themeTemplates,
      settings: this.getVisibleSettings(),
      downloads: this.sessionPolicy.getDownloads(this.getWorkspacePartition(this.getActiveWorkspace())),
      passwordOffers: this.passwords.getOffers(this.getProtectedVisibleTabIds()),
      activeTabPasswordCount: this.getActiveTabPasswordCount(),
      isHtmlFullscreen: this.viewManager.isHtmlFullscreen(),
      fullscreenHintHost: this.viewManager.getFullscreenHintHost(),
      lastSaveError: this.storage.getLastSaveError(),
      startupNotice: this.getStartupNotice(),
    };
  }

  /** Bookmarks can be large, so they are sent on their own channel and only when they changed. */
  getBookmarks(): BookmarkItem[] {
    this.lastSentBookmarks = this.getHydratedBookmarks();
    return this.lastSentBookmarks;
  }

  private getHydratedBookmarks(): BookmarkItem[] {
    return this.bookmarkHydrationCache.getHydrated(
      this.bookmarks,
      this.bookmarksVersion,
      this.getWorkspaceHistoryScope(this.getActiveWorkspace()),
      this.faviconStore
    );
  }

  private emitState(): void {
    this.onStateBroadcast(this.getState());
    const bookmarks = this.getHydratedBookmarks();
    if (bookmarks !== this.lastSentBookmarks) {
      this.lastSentBookmarks = bookmarks;
      this.onBookmarksChanged(bookmarks);
    }
  }

  /** Re-send state after something outside the controller changed it (e.g. save status). */
  notifyStateChanged(): void {
    this.scheduleBroadcast();
  }

  retrySave(): boolean {
    const ok = this.storage.saveStateImmediate(this.toPersistedState());
    this.broadcastImmediate();
    return ok;
  }

  private getStartupNotice(): string | null {
    const notices = [this.storage.getStartupNotice(), this.passwordStore.notice, this.history.notice];
    return notices.filter(Boolean).join(' ') || null;
  }

  dismissStartupNotice(): void {
    this.storage.clearStartupNotice();
    this.passwordStore.notice = null;
    this.history.notice = null;
    this.broadcastImmediate();
  }

  /** Runs for every request of every page, so it only looks things up. */
  private isAdblockPaused(partition: string, host: string): boolean {
    const source = this.settings.adBlockAllowlist;
    if (this.allowlistIndex.source !== source) {
      this.allowlistIndex = { source, hosts: new Set(source) };
    }
    const saved = this.allowlistIndex.hosts.has(host);
    return this.ephemeralAdblockOverrides.get(partition)?.has(host) ? !saved : saved;
  }

  /** Settings as the active workspace sees them (private workspaces may override adblock hosts). */
  private getVisibleSettings(): BrowserSettings {
    const overrides = this.ephemeralAdblockOverrides.get(
      this.getWorkspacePartition(this.getActiveWorkspace())
    );
    if (!overrides?.size) return this.settings;
    const saved = this.settings.adBlockAllowlist;
    return {
      ...this.settings,
      adBlockAllowlist: [
        ...saved.filter((h) => !overrides.has(h)),
        ...Array.from(overrides).filter((h) => !saved.includes(h)),
      ],
    };
  }

  private confirmLeavePage(tabId: string): boolean {
    const tab = this.tabs.find((t) => t.id === tabId);
    // Synchronous on purpose: Electron needs the answer before the event handler returns
    const choice = dialog.showMessageBoxSync(this.window, {
      type: 'question',
      title: 'Sayfadan ayrılmak istiyor musunuz?',
      message: `"${tab?.title || 'Bu sayfa'}" sayfasındaki değişiklikler kaydedilmemiş olabilir.`,
      detail: 'Ayrılırsanız kaydedilmemiş değişiklikler kaybolur.',
      buttons: ['Ayrıl', 'Sayfada Kal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return choice === 0;
  }

  private confirmSleepWithInput(tab: Tab): boolean {
    const choice = dialog.showMessageBoxSync(this.window, {
      type: 'question',
      title: 'Sekme uyutulsun mu?',
      message: `"${tab.title || 'Bu sayfa'}" sayfasına yazdıklarınız gönderilmemiş olabilir.`,
      detail: 'Uyutulan sayfa yeniden yüklenir ve yazdıklarınız kaybolur.',
      buttons: ['Uyut', 'Açık Bırak'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return choice === 0;
  }

  private formatUnsavedTabLines(tabs: Tab[]): string[] {
    const MAX_NAMES = 5;
    const lines = ['Yazdıklarınız gönderilmemiş olabilir:'];
    for (const tab of tabs.slice(0, MAX_NAMES)) lines.push(`• ${(tab.title || tab.url).slice(0, 80)}`);
    if (tabs.length > MAX_NAMES) lines.push(`• ve ${tabs.length - MAX_NAMES} sekme daha`);
    return lines;
  }

  private confirmSessionChangeWithInput(tab: Tab, title: string, proceedLabel: string): boolean {
    const choice = dialog.showMessageBoxSync(this.window, {
      type: 'question',
      title,
      message: `"${tab.title || 'Bu sayfa'}" sayfasına yazdıklarınız gönderilmemiş olabilir.`,
      detail: 'Bu işlem sekmenin oturumunu değiştirir; sayfa yeniden yüklenir ve yazdıklarınız kaybolur.',
      buttons: [proceedLabel, 'Kal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return choice === 0;
  }

  /** Asked when the user closes the window. True = quit; nothing is asked when nothing would be lost. */
  confirmQuit(): boolean {
    const edited = this.tabs.filter((t) => this.viewManager.hasUnsavedInput(t.id));
    const downloads = this.sessionPolicy.countActiveDownloads();
    if (edited.length === 0 && downloads === 0) return true;
    const lines: string[] = [];
    if (edited.length > 0) {
      lines.push(...this.formatUnsavedTabLines(edited));
    }
    if (downloads > 0) {
      if (lines.length > 0) lines.push('');
      lines.push(`Süren ${downloads} indirme iptal edilir.`);
    }
    const choice = dialog.showMessageBoxSync(this.window, {
      type: 'question',
      title: 'Orbit kapatılsın mı?',
      message: 'Orbit kapatılırsa bunlar kaybolur.',
      detail: lines.join('\n'),
      buttons: ['Kapat', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return choice === 0;
  }

  toPersistedState(): PersistedBrowserState {
    const persistentWorkspaces = this.workspaces.filter((w) => !w.ephemeral);
    const persistentWsIds = new Set(persistentWorkspaces.map((w) => w.id));
    const safeActiveWsId = persistentWsIds.has(this.activeWorkspaceId)
      ? this.activeWorkspaceId
      : (persistentWorkspaces[0]?.id ?? this.activeWorkspaceId);

    return {
      version: 2,
      updatedAt: this.updatedAt,
      activeWorkspaceId: safeActiveWsId,
      workspaces: persistentWorkspaces,
      folders: this.folders.filter((f) => persistentWsIds.has(f.workspaceId)),
      tabs: this.tabs
        .filter((t) => persistentWsIds.has(t.workspaceId))
        .map((t) => ({
          id: t.id,
          workspaceId: t.workspaceId,
          title: t.title,
          url: t.url,
          pinned: t.pinned,
          essential: Boolean(t.essential),
          folderId: t.folderId ?? null,
          muted: t.muted,
          lastActiveAt: t.lastActiveAt,
        })),
      bookmarks: this.bookmarks.map((b) => ({
        id: b.id,
        workspaceId: b.workspaceId,
        folder: b.folder,
        title: b.title,
        url: b.url,
        createdAt: b.createdAt,
      })),
      themeTemplates: this.themeTemplates,
      closedTabs: this.closedTabStack.slice(-40).map((c) => ({
        id: c.id,
        workspaceId: c.workspaceId,
        title: c.title,
        url: c.url,
        pinned: c.pinned,
        closedAt: c.closedAt,
      })),
      settings: this.settings,
    };
  }

  private seedFaviconStoreFromLegacy(state: {
    tabs: PersistedTab[];
    bookmarks?: BookmarkItem[];
  }): void {
    for (const tab of state.tabs) {
      if (!tab.favicon || !isSafeInlineRasterDataUrl(tab.favicon)) continue;
      const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
      const scope = ws ? this.getWorkspaceHistoryScope(ws) : null;
      const host = tab.url ? extractHostname(tab.url) : null;
      if (scope && host && !this.faviconStore.get(scope, host)) {
        this.faviconStore.set(scope, host, tab.favicon);
      }
    }
    for (const bm of state.bookmarks ?? []) {
      if (!bm.favicon || !isSafeInlineRasterDataUrl(bm.favicon)) continue;
      const ws = bm.workspaceId ? this.workspaces.find((w) => w.id === bm.workspaceId) : undefined;
      const scope = ws ? this.getWorkspaceHistoryScope(ws) : 'shared';
      const host = extractHostname(bm.url);
      if (scope && host && !this.faviconStore.get(scope, host)) {
        this.faviconStore.set(scope, host, bm.favicon);
      }
    }
  }

  private hydrateTabFavicon(tab: Tab): void {
    if (tab.favicon && isSafeInlineRasterDataUrl(tab.favicon)) return;
    const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
    const scope = ws ? this.getWorkspaceHistoryScope(ws) : null;
    const host = tab.url ? extractHostname(tab.url) : null;
    if (scope && host) {
      tab.favicon = this.faviconStore.get(scope, host);
    } else {
      tab.favicon = undefined;
    }
  }

  replaceState(next: PersistedBrowserState): void {
    // Private workspaces are not part of any backup, so keep them open across a restore/import
    const keptWorkspaces = this.workspaces.filter((w) => w.ephemeral);
    const keptWsIds = new Set(keptWorkspaces.map((w) => w.id));
    const keptTabs = this.tabs.filter((t) => keptWsIds.has(t.workspaceId));
    for (const tab of this.tabs) {
      if (!keptWsIds.has(tab.workspaceId)) this.viewManager.destroyView(tab.id);
    }
    const keptFolders = this.folders.filter((f) => keptWsIds.has(f.workspaceId));
    const keptTabIds = new Set(keptTabs.map((t) => t.id));
    for (const ws of keptWorkspaces) {
      if (ws.splitTabIds?.some((id) => !keptTabIds.has(id))) ws.splitTabIds = null;
      if (!ws.activeTabId || !keptTabIds.has(ws.activeTabId)) {
        ws.activeTabId = keptTabs.find((t) => t.workspaceId === ws.id)?.id ?? null;
      }
    }

    this.workspaces = [...next.workspaces, ...keptWorkspaces];
    this.folders = [...next.folders, ...keptFolders];
    this.bookmarks = next.bookmarks ?? [];
    this.bookmarksVersion++;
    this.activeWorkspaceId = next.activeWorkspaceId;
    this.themeTemplates = next.themeTemplates;
    const adblockWasOn = this.settings.adBlockerEnabled;
    // Where files go belongs to this computer: a file from elsewhere must not choose a folder or stop the question
    const { downloadDirectory, askDownloadLocation } = this.settings;
    this.settings = { ...next.settings, downloadDirectory, askDownloadLocation };
    if (!adblockWasOn) this.sessionPolicy.updateAdblockLists();
    this.sessionPolicy.applySpellcheck();
    this.closedTabStack = (next.closedTabs ?? []).map((c) => ({
      ...c,
      pinned: Boolean(c.pinned),
    }));
    this.updatedAt = Date.now();

    this.seedFaviconStoreFromLegacy(next);
    const activeWs = this.getActiveWorkspace();
    const restoredTabs = next.tabs.map((t) => {
      const runtime = hydrateRuntimeTab(
        t,
        Boolean(activeWs && t.id === activeWs.activeTabId),
        this.settings
      );
      this.hydrateTabFavicon(runtime);
      return runtime;
    });
    this.tabs = [...restoredTabs, ...keptTabs];
    this.applyZoomSettings();

    this.storage.saveStateImmediate(this.toPersistedState());
    this.syncActiveView();
    this.broadcastImmediate();
  }

  /** `syncBackup`: the user removed data, so it must leave state.json.bak too (implies immediate). */
  private persist(immediate: boolean, syncBackup = false): void {
    if (this.metadataPersistTimer) {
      clearTimeout(this.metadataPersistTimer);
      this.metadataPersistTimer = null;
    }
    this.updatedAt = Date.now();
    const persisted = this.toPersistedState();
    if (immediate || syncBackup) {
      this.storage.saveStateImmediate(persisted, true, syncBackup);
    } else {
      this.storage.scheduleSave(persisted);
    }
  }

  private scheduleLazyPersist(): void {
    if (this.metadataPersistTimer) return;
    this.metadataPersistTimer = setTimeout(() => {
      this.metadataPersistTimer = null;
      this.persist(false);
    }, BrowserController.METADATA_PERSIST_MS);
  }

  private flushLazyPersistIfPending(): void {
    if (!this.metadataPersistTimer) return;
    clearTimeout(this.metadataPersistTimer);
    this.metadataPersistTimer = null;
    this.persist(false);
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.emitState();
    }, 16);
  }

  private broadcastImmediate(): void {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    this.emitState();
  }

  private getWorkspacePartition(ws: Workspace): string {
    if (ws.ephemeral) {
      // No `persist:` prefix => RAM-only Electron session cleared on delete/exit
      return `ephemeral-ws-${ws.id}`;
    }
    return ws.isolated ? `persist:ws-${ws.id}` : 'persist:shared-default';
  }

  private getTabPartition(tabId: string): string {
    const tab = this.tabs.find((t) => t.id === tabId);
    const ws =
      (tab && this.workspaces.find((w) => w.id === tab.workspaceId)) || this.getActiveWorkspace();
    return this.getWorkspacePartition(ws);
  }

  private getWorkspaceHistoryScope(ws: Workspace): string | null {
    if (ws.ephemeral) return null;
    return ws.isolated ? ws.id : 'shared';
  }

  private getTabHistoryScope(tabId: string): string | null {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return null;
    const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
    return ws ? this.getWorkspaceHistoryScope(ws) : null;
  }

  private getActiveWorkspace(): Workspace {
    return (
      this.workspaces.find((w) => w.id === this.activeWorkspaceId) || this.workspaces[0]
    );
  }

  private getActiveTab(): Tab | null {
    const ws = this.getActiveWorkspace();
    if (!ws) return null;
    return this.tabs.find((t) => t.id === ws.activeTabId) || null;
  }

  /** Visual order in sidebar: pinned tabs first, then foldered/regular non-essential tabs. */
  private getVisualWorkspaceTabs(workspaceId: string): Tab[] {
    const wsTabs = this.tabs.filter((t) => t.workspaceId === workspaceId && !t.essential);
    return [...wsTabs.filter((t) => t.pinned), ...wsTabs.filter((t) => !t.pinned)];
  }

  private getActiveSplitPair(ws: Workspace): SplitPair | null {
    return resolveActiveSplitPair(ws, this.tabs);
  }

  /** Ends the split if this tab is in it; its partner takes over as the active tab when needed. */
  private leaveSplit(ws: Workspace, tabId: string): void {
    if (!ws.splitTabIds?.includes(tabId)) return;
    const [a, b] = ws.splitTabIds;
    ws.splitTabIds = null;
    if (ws.activeTabId === tabId) ws.activeTabId = a === tabId ? b : a;
  }

  private stampTabDeactivated(tab: Tab | null): void {
    if (tab) {
      tab.lastActiveAt = Date.now();
    }
  }

  private createRuntimeTab(
    workspaceId: string,
    opts?: { id?: string; url?: string; title?: string; activate?: boolean; now?: number }
  ): Tab {
    const safeUrl = opts?.url ?? '';
    const host = safeUrl ? extractHostname(safeUrl) : null;
    const activate = opts?.activate ?? true;
    const now = opts?.now ?? Date.now();
    return {
      id: opts?.id ?? createId('tab'),
      workspaceId,
      title: opts?.title ?? (host || 'Yeni Sekme'),
      url: safeUrl,
      pinned: false,
      essential: false,
      folderId: null,
      sleeping: !activate,
      explicitlySlept: false,
      loading: Boolean(safeUrl && activate),
      canGoBack: false,
      canGoForward: false,
      muted: false,
      audible: false,
      zoomFactor: zoomForHost(this.settings, host),
      error: null,
      lastActiveAt: now,
    };
  }

  private getProtectedVisibleTabIds(): Set<string> {
    const protectedIds = new Set<string>();
    const activeTab = this.getActiveTab();
    if (activeTab) {
      protectedIds.add(activeTab.id);
    }
    const activeWs = this.getActiveWorkspace();
    if (activeWs && this.getActiveSplitPair(activeWs) && activeWs.splitTabIds) {
      protectedIds.add(activeWs.splitTabIds[0]);
      protectedIds.add(activeWs.splitTabIds[1]);
    }
    return protectedIds;
  }

  private rebindTabPartitionIfChanged(
    tab: Tab,
    prevPartition: string,
    nextPartition: string
  ): boolean {
    if (prevPartition === nextPartition) return false;
    this.viewManager.destroyView(tab.id);
    tab.sleeping = true;
    tab.loading = false;
    tab.canGoBack = false;
    tab.canGoForward = false;
    return true;
  }

  setViewportBounds(bounds: ViewportBounds): void {
    this.viewManager.setViewportBounds(bounds);
  }

  /** Allows pinch-to-zoom on shell UI (modals, settings, new tab) only while no WebContentsView is attached. */
  syncShellVisualZoom(): void {
    if (!this.onShellVisualZoomLimits) return;
    const [min, max] = this.viewManager.hasAttachedViews()
      ? [1, 1]
      : [VISUAL_ZOOM_MIN, VISUAL_ZOOM_MAX];
    this.shellVisualZoomChain = this.shellVisualZoomChain
      .then(() => this.onShellVisualZoomLimits?.(min, max))
      .catch(() => {});
  }

  /** Clamps shell visual scale back to 1x, then re-applies the active shell visual-zoom limits. */
  private resetShellVisualZoom(): void {
    if (!this.onShellVisualZoomLimits) return;
    this.shellVisualZoomChain = this.shellVisualZoomChain
      .then(async () => {
        await this.onShellVisualZoomLimits?.(1, 1);
        if (!this.viewManager.hasAttachedViews()) {
          await this.onShellVisualZoomLimits?.(VISUAL_ZOOM_MIN, VISUAL_ZOOM_MAX);
        }
      })
      .catch(() => {});
  }

  setOverlayOpen(open: boolean, keepShellFocus = false): void {
    const wasOpen = this.viewManager.isOverlayOpen();
    const hadAttached = this.viewManager.hasAttachedViews();
    this.viewManager.setOverlayOpen(open);
    if (open) {
      if (!wasOpen && !hadAttached) this.resetShellVisualZoom();
      this.onFocusShell();
      return;
    }
    this.syncActiveView();
    if (wasOpen && !this.viewManager.hasAttachedViews()) this.resetShellVisualZoom();
    if (wasOpen && !keepShellFocus) this.focusActivePage();
  }

  /** The shell renderer was (re)loaded, so any overlay or login prompt it was showing is gone. */
  handleShellReloaded(): void {
    this.viewManager.cancelAllPendingAuth();
    this.screenShare.cancel();
    if (this.viewManager.isOverlayOpen()) this.setOverlayOpen(false);
  }

  private focusActivePage(): void {
    const tab = this.getActiveTab();
    if (tab) this.viewManager.focusView(tab.id);
  }

  private syncActiveView(): void {
    const ws = this.getActiveWorkspace();
    const activeTab = this.getActiveTab();
    const split = ws ? this.getActiveSplitPair(ws) : null;

    if (split) {
      for (const t of [split.left, split.right]) {
        if (t.url && !t.explicitlySlept && !t.error) {
          t.sleeping = false;
          t.lastActiveAt = Date.now();
        }
      }
    } else if (activeTab && activeTab.url && !activeTab.explicitlySlept && !activeTab.error) {
      activeTab.sleeping = false;
      activeTab.lastActiveAt = Date.now();
    }

    this.viewManager.showLayout(activeTab, split);
  }

  // --- Workspaces ---

  createWorkspace(input: CreateWorkspaceInput): Workspace {
    this.stampTabDeactivated(this.getActiveTab());
    const wsId = createId('ws');
    const tabId = createId('tab');
    const now = Date.now();
    const isEphemeral = Boolean(input.ephemeral);

    const ws: Workspace = {
      id: wsId,
      name: input.name.trim().slice(0, 48) || (isEphemeral ? 'Gizli Alan' : 'Yeni Alan'),
      iconType: input.iconType === 'emoji' ? 'emoji' : 'lucide',
      icon: toStoredIcon(input.icon, input.iconType) || (isEphemeral ? 'eye-off' : 'compass'),
      iconColor: isValidHex(input.iconColor) ? input.iconColor.toLowerCase() : null,
      isolated: isEphemeral ? true : input.isolated,
      ephemeral: isEphemeral || undefined,
      appearance: normalizeAppearance(input.appearance),
      shortcuts: isEphemeral ? [] : DEFAULT_SHORTCUTS.map((s) => ({ ...s, id: createId('sc') })),
      activeTabId: tabId,
      createdAt: now,
    };

    const tab = this.createRuntimeTab(wsId, { id: tabId, activate: true, now });

    this.workspaces.push(ws);
    this.tabs.push(tab);
    this.activeWorkspaceId = wsId;

    if (!isEphemeral) {
      this.persist(true);
    }
    this.syncActiveView();
    this.broadcastImmediate();
    return ws;
  }

  createEphemeralWorkspace(): Workspace {
    const existingCount = this.workspaces.filter((w) => w.ephemeral).length;
    const name = existingCount > 0 ? `Gizli Alan ${existingCount + 1}` : 'Gizli Alan';
    return this.createWorkspace({
      name,
      iconType: 'lucide',
      icon: 'eye-off',
      iconColor: null,
      isolated: true,
      ephemeral: true,
      appearance: createDefaultAppearance('night', 'dark'),
    });
  }

  /** Same as updateWorkspace, but asks before dropping unsaved input or leaving an isolated session. */
  async updateWorkspaceWithPrompt(input: UpdateWorkspaceInput): Promise<Workspace | null> {
    const ws = this.workspaces.find((w) => w.id === input.id);
    if (!ws) return null;
    const isolationChanged = !ws.ephemeral && typeof input.isolated === 'boolean' && input.isolated !== ws.isolated;
    if (!isolationChanged) return this.updateWorkspace(input);

    const edited = this.tabs.filter((t) => t.workspaceId === ws.id && this.viewManager.hasUnsavedInput(t.id));

    if (input.isolated === true) {
      if (edited.length > 0) {
        const res = await dialog.showMessageBox(this.window, {
          type: 'question',
          title: 'İzole Oturuma Geç',
          message: `"${ws.name}" artık izole oturumu kullanacak. Bu alandaki açık sayfalar yeniden yüklenir.`,
          detail: this.formatUnsavedTabLines(edited).join('\n'),
          buttons: ['Geç', 'Kal'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (res.response !== 0) return null;
      }
      return this.updateWorkspace(input);
    }

    const baseDetail =
      'Çerezler, site izinleri ve geçmiş bu alana özeldi. Saklarsanız yalnızca alanı yeniden izole yaptığınızda geri gelir. Bu alandaki açık sayfalar yeniden yüklenir.';
    const detail =
      edited.length > 0 ? `${baseDetail}\n\n${this.formatUnsavedTabLines(edited).join('\n')}` : baseDetail;
    const res = await dialog.showMessageBox(this.window, {
      type: 'question',
      title: 'Ortak Oturuma Geç',
      message: `"${ws.name}" artık ortak oturumu kullanacak. Bu alana özel eski veriler silinsin mi?`,
      detail,
      buttons: ['Sil ve Geç', 'Sakla ve Geç', edited.length > 0 ? 'Kal' : 'İptal'],
      defaultId: edited.length > 0 ? 2 : 1,
      cancelId: 2,
      noLink: true,
    });
    if (res.response === 2) return null;
    if (res.response === 1) return this.updateWorkspace(input);

    // Clear first: if that fails the workspace stays isolated, so the user can try again
    const cleared = await this.clearSessionData(`persist:ws-${ws.id}`);
    if (this.shuttingDown) return null;
    if (!cleared) {
      this.syncActiveView();
      this.broadcastImmediate();
      this.onToast('Eski verilerin tamamı silinemedi, alan izole kaldı. Lütfen yeniden deneyin.');
      return null;
    }
    this.forgetIsolatedRecords(ws.id);
    const updated = this.updateWorkspace(input);
    this.persist(true, true);
    return updated;
  }

  /**
   * Remove cookies, site storage, cache and saved HTTP logins of one session; resolves false when
   * something may be left. Its open pages are put to sleep, so the caller must run syncActiveView()
   * afterwards to load the visible ones again.
   */
  private clearSessionData(partition: string): Promise<boolean> {
    const running = this.sessionClears.get(partition);
    if (running) return running;
    const run = this.runSessionClear(partition).finally(() => this.sessionClears.delete(partition));
    this.sessionClears.set(partition, run);
    return run;
  }

  private async runSessionClear(partition: string): Promise<boolean> {
    // A live page would write its data back
    const sleepPages = () => {
      for (const tab of this.tabs) {
        if (!tab.url || this.getTabPartition(tab.id) !== partition) continue;
        if (this.viewManager.hasView(tab.id)) this.viewManager.sleepView(tab.id);
        tab.sleeping = true;
        tab.loading = false;
        tab.audible = false;
      }
    };
    sleepPages();
    this.scheduleBroadcast();
    const pagesClosed = await this.viewManager.whenPagesClosed(partition);

    const ses = session.fromPartition(partition);
    const results = await Promise.allSettled([
      ses.clearStorageData(),
      ses.clearCache(),
      ses.clearAuthCache(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('[BrowserController] Failed to clear session data:', result.reason);
      }
    }
    sleepPages(); // tabs used meanwhile did not get a page: show them as asleep
    return pagesClosed && results.every((r) => r.status === 'fulfilled');
  }

  /** Remove what Orbit itself stored about an isolated workspace, outside its web session. */
  private forgetIsolatedRecords(workspaceId: string): void {
    const partition = `persist:ws-${workspaceId}`;
    this.sessionPolicy.clearPartitionPermissions(partition);
    this.viewManager.clearPartitionFaviconCache(partition);
    this.history.clearScope(workspaceId);
    this.faviconStore.clearScope(workspaceId);
    this.closedTabStack = this.closedTabStack.filter((c) => c.workspaceId !== workspaceId);
  }

  /** True when a workspace that now uses the shared session still has data from when it was isolated. */
  private hasLeftoverIsolatedData(workspaceId: string): boolean {
    return (
      this.history.hasScope(workspaceId) ||
      fs.existsSync(path.join(app.getPath('userData'), 'Partitions', `ws-${workspaceId}`))
    );
  }

  updateWorkspace(input: UpdateWorkspaceInput): Workspace | null {
    const ws = this.workspaces.find((w) => w.id === input.id);
    if (!ws) return null;

    const isolationChanged = typeof input.isolated === 'boolean' && input.isolated !== ws.isolated;

    if (typeof input.name === 'string' && input.name.trim()) {
      ws.name = input.name.trim().slice(0, 48);
    }
    if (input.iconType === 'lucide' || input.iconType === 'emoji') {
      ws.iconType = input.iconType;
    }
    if (typeof input.icon === 'string' && input.icon) {
      ws.icon = toStoredIcon(input.icon, input.iconType ?? ws.iconType) || ws.icon;
    }
    if (input.iconColor !== undefined) {
      ws.iconColor = isValidHex(input.iconColor) ? input.iconColor.toLowerCase() : null;
    }
    if (typeof input.isolated === 'boolean') {
      ws.isolated = input.isolated;
    }
    if (input.appearance) {
      ws.appearance = normalizeAppearance(input.appearance);
    }
    if (Array.isArray(input.shortcuts)) {
      ws.shortcuts = input.shortcuts
        .slice(0, MAX_SHORTCUTS)
        .filter((s) => Boolean(s && s.url && sanitizePageUrl(s.url)))
        .map((s) => ({
          id: s.id || createId('sc'),
          title: (s.title || 'Bağlantı').trim().slice(0, 32),
          url: sanitizePageUrl(s.url)!,
        }));
    }

    if (isolationChanged) {
      for (const tab of this.tabs) {
        if (tab.workspaceId === ws.id) {
          this.viewManager.destroyView(tab.id);
          tab.sleeping = true;
          tab.loading = false;
        }
      }
      this.syncActiveView();
    }

    this.persist(true);
    this.broadcastImmediate();
    return ws;
  }

  deleteWorkspace(workspaceId: string, clearIsolatedData = false): boolean {
    return this.removeWorkspace(workspaceId, clearIsolatedData) !== null;
  }

  /**
   * Returns null when the workspace was not deleted; otherwise a promise that tells whether its
   * private data is gone (also true when there was nothing to clear).
   */
  private removeWorkspace(workspaceId: string, clearIsolatedData: boolean): Promise<boolean> | null {
    const idx = this.workspaces.findIndex((w) => w.id === workspaceId);
    if (idx === -1) return null;
    const deletedWs = this.workspaces[idx];
    const nonEphemeralCount = this.workspaces.filter((w) => !w.ephemeral).length;
    if (!deletedWs.ephemeral && nonEphemeralCount <= 1) return null;

    const deletedPartition = this.getWorkspacePartition(deletedWs);
    if (!deletedWs.ephemeral) {
      // Protected snapshot before deleting persistent workspace
      const snapshot = this.storage.createSnapshot(
        this.toPersistedState(),
        'before-delete-workspace'
      );
      if (!snapshot) {
        this.onToast('Güvenlik yedeği alınamadığı için alan silinmedi.');
        return null;
      }
    }

    for (const tab of this.tabs) {
      if (tab.workspaceId === workspaceId && !tab.essential) {
        this.viewManager.destroyView(tab.id);
      }
    }

    this.ephemeralZoomFactors.delete(workspaceId);
    this.ephemeralAdblockOverrides.delete(deletedPartition);

    // Data from when a shared workspace was isolated would be unreachable from now on
    const purgeIsolated =
      !deletedWs.ephemeral &&
      (shouldClearWorkspaceDataOnDelete(deletedWs, deletedPartition, clearIsolatedData) ||
        (!deletedWs.isolated && this.hasLeftoverIsolatedData(deletedWs.id)));
    if (deletedWs.ephemeral) {
      this.sessionPolicy.closePrivatePartition(deletedPartition);
      this.sessionPolicy.clearPartitionPermissions(deletedPartition);
      this.viewManager.clearPartitionFaviconCache(deletedPartition);
    } else if (purgeIsolated) {
      this.forgetIsolatedRecords(deletedWs.id);
    }

    this.tabs = this.tabs.filter((t) => t.workspaceId !== workspaceId || t.essential);
    this.folders = this.folders.filter((f) => f.workspaceId !== workspaceId);
    this.workspaces.splice(idx, 1);

    // Re-home any essential tabs that belonged to the deleted workspace onto the first surviving persistent workspace
    const fallbackWs = this.workspaces.find((w) => !w.ephemeral) || this.workspaces[0];
    if (fallbackWs) {
      const fallbackPartition = this.getWorkspacePartition(fallbackWs);
      for (const tab of this.tabs) {
        if (tab.workspaceId === workspaceId && tab.essential) {
          tab.workspaceId = fallbackWs.id;
          this.rebindTabPartitionIfChanged(tab, deletedPartition, fallbackPartition);
        }
      }
    }

    if (this.activeWorkspaceId === workspaceId) {
      const nextWs = this.workspaces[Math.max(0, idx - 1)] || this.workspaces[0];
      this.activeWorkspaceId = nextWs.id;
    }

    // Only now: every page of the deleted session, Essentials included, has been told to close
    const cleared = deletedWs.ephemeral
      ? this.clearSessionData(deletedPartition)
      : purgeIsolated
        ? this.clearSessionData(`persist:ws-${deletedWs.id}`)
        : Promise.resolve(true);

    this.persist(true, purgeIsolated);
    this.syncActiveView();
    this.broadcastImmediate();
    return cleared;
  }

  switchWorkspace(workspaceId: string): void {
    const target = this.workspaces.find((w) => w.id === workspaceId);
    if (!target || target.id === this.activeWorkspaceId) return;

    const prevWsId = this.activeWorkspaceId;
    this.stampTabDeactivated(this.getActiveTab());
    this.activeWorkspaceId = target.id;

    if (this.settings.sleepOnWorkspaceSwitch) {
      this.sleepEligibleTabs((tab) => tab.workspaceId === prevWsId);
    }

    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  reorderWorkspace(draggedWorkspaceId: string, targetWorkspaceId: string): void {
    if (draggedWorkspaceId === targetWorkspaceId) return;
    const fromIdx = this.workspaces.findIndex((w) => w.id === draggedWorkspaceId);
    const toIdx = this.workspaces.findIndex((w) => w.id === targetWorkspaceId);
    if (fromIdx === -1 || toIdx === -1) return;

    const [moved] = this.workspaces.splice(fromIdx, 1);
    const insertAt = this.workspaces.findIndex((w) => w.id === targetWorkspaceId);
    if (insertAt === -1) {
      this.workspaces.push(moved);
    } else {
      this.workspaces.splice(fromIdx < toIdx ? insertAt + 1 : insertAt, 0, moved);
    }

    this.persist(true);
    this.broadcastImmediate();
  }

  async clearWorkspaceSession(workspaceId: string): Promise<void> {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;

    const confirmRes = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: 'Oturum ve Çerezleri Temizle',
      message: ws.isolated
        ? `"${ws.name}" alanının oturumu temizlensin mi?`
        : 'Ortak oturum çerezleri temizlensin mi?',
      detail: ws.isolated
        ? 'Bu alandaki tüm hesap girişleri, çerezler ve site izinleri kalıcı olarak silinir. Geçmiş korunur, diğer alanlar etkilenmez.\n\nBu alandaki açık sayfalar yeniden yüklenir; kaydedilmemiş form verileri kaybolur.'
        : 'Bu alan "Ortak Oturum" kullandığı için ortak oturumu paylaşan TÜM alanlardaki girişler, çerezler ve site izinleri temizlenir. Geçmiş korunur.\n\nOrtak oturumdaki açık sayfalar yeniden yüklenir; kaydedilmemiş form verileri kaybolur.',
      buttons: ['Evet, Temizle', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });

    if (confirmRes.response !== 0) return;

    const partition = this.getWorkspacePartition(ws);
    const cleared = await this.clearSessionData(partition);
    if (this.shuttingDown) return;
    this.sessionPolicy.clearPartitionPermissions(partition);
    this.viewManager.clearPartitionFaviconCache(partition);
    this.syncActiveView();
    this.broadcastImmediate();
    this.onToast(
      cleared
        ? 'Oturum ve çerezler temizlendi.'
        : 'Oturum verilerinin tamamı silinemedi. Lütfen yeniden deneyin.'
    );
  }

  getSitePermissions(workspaceId: string): SitePermission[] {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    return ws ? this.sessionPolicy.listPermissions(this.getWorkspacePartition(ws)) : [];
  }

  removeSitePermission(workspaceId: string, permissionId: string): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const partition = this.getWorkspacePartition(ws);
    const origin = this.sessionPolicy.removePermission(partition, permissionId);
    if (!origin) return;
    // As in clearWorkspacePermissions: only a reload stops a running camera or microphone
    for (const tab of this.tabs) {
      if (this.getTabPartition(tab.id) === partition && tab.mediaGrants?.some((g) => g.origin === origin)) {
        this.reload(tab.id);
      }
    }
  }

  clearWorkspacePermissions(workspaceId: string): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const partition = this.getWorkspacePartition(ws);
    this.sessionPolicy.clearPartitionPermissions(partition);
    // Only a reload stops a running stream. It also clears the grants (did-navigate), so the badge
    // stays while the user keeps a page with unsaved changes open and its camera is still on.
    for (const tab of this.tabs) {
      if (tab.mediaGrants?.length && this.getTabPartition(tab.id) === partition) this.reload(tab.id);
    }
    this.onToast(`"${ws.name}" site izinleri sıfırlandı.`);
  }

  // --- Theme Templates ---

  saveThemeTemplate(
    rawName: string,
    appearance: WorkspaceAppearance
  ): { ok: boolean; error?: string } {
    const name = rawName.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!name) return { ok: false, error: 'Şablon için bir ad yazın.' };

    const clean = normalizeAppearance(appearance);
    const idx = this.themeTemplates.findIndex(
      (t) => t.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr')
    );

    if (idx >= 0) {
      this.themeTemplates[idx] = { ...this.themeTemplates[idx], name, appearance: clean };
    } else {
      if (this.themeTemplates.length >= MAX_THEME_TEMPLATES) {
        // Templates must never be lost silently, so refuse instead of dropping the oldest one
        return {
          ok: false,
          error: `En fazla ${MAX_THEME_TEMPLATES} şablon saklanabilir. Önce birini silin.`,
        };
      }
      this.themeTemplates.unshift({
        id: createId('tpl'),
        name,
        appearance: clean,
        createdAt: Date.now(),
      });
    }

    this.persist(true);
    this.broadcastImmediate();
    return { ok: true };
  }

  deleteThemeTemplate(templateId: string): SavedThemeTemplate[] {
    this.themeTemplates = this.themeTemplates.filter((t) => t.id !== templateId);
    this.persist(true);
    this.broadcastImmediate();
    return this.themeTemplates;
  }

  // --- Tabs ---

  createTab(workspaceId?: string, rawUrl = '', activate = true): Tab {
    const ws =
      (workspaceId && this.workspaces.find((w) => w.id === workspaceId)) ||
      this.getActiveWorkspace();

    let safeUrl = '';
    if (rawUrl) {
      const intent = resolveUserNavigation(rawUrl, this.settings.searchEngine);
      if (intent.kind === 'web') safeUrl = intent.url;
      else if (intent.kind === 'external') {
        void this.sessionPolicy.openExternalWithPrompt('Adres Çubuğu', intent.url, true);
      } else if (intent.kind === 'blocked') {
        this.onToast(intent.reason);
      }
    }

    return this.createTabFromSafeUrl(ws.id, safeUrl, activate);
  }

  /**
   * Open validated http(s) or browser-safe file:// URLs passed by the OS (startup or second-instance).
   * Keeps external links out of ephemeral private workspaces so they do not mix into private state.
   */
  openExternalLaunchUrls(urls: string[]): void {
    if (this.shuttingDown || urls.length === 0) return;
    const activeWs = this.getActiveWorkspace();
    const targetWs = activeWs.ephemeral
      ? this.workspaces.find((w) => !w.ephemeral) ?? activeWs
      : activeWs;

    for (const raw of urls) {
      if (!isAllowedLaunchUrl(raw)) continue;
      this.createTabFromSafeUrl(targetWs.id, raw, true);
    }
  }

  /**
   * An Essential is used from every workspace, so what it opens stays in the active one. Only when that one has
   * another session does the new tab go to the Essential's own workspace, or the site would be signed out.
   */
  private workspaceForNewTabFrom(tab: Tab): Workspace {
    const active = this.getActiveWorkspace();
    const owner = this.workspaces.find((w) => w.id === tab.workspaceId) ?? active;
    if (!tab.essential) return owner;
    return this.getWorkspacePartition(active) === this.getWorkspacePartition(owner) ? active : owner;
  }

  private createTabFromSafeUrl(
    workspaceId: string,
    safeUrl: string,
    activate: boolean,
    request?: PageRequest
  ): Tab {
    const ws = this.workspaces.find((w) => w.id === workspaceId) || this.getActiveWorkspace();
    if (activate) {
      this.stampTabDeactivated(this.getActiveTab());
    }

    const storedUrl = stripUrlCredentials(safeUrl);
    const tab = this.createRuntimeTab(ws.id, { url: storedUrl, activate });

    this.tabs.push(tab);

    // The tab keeps no credentials, so load the full address before anything loads `tab.url`
    if (request || storedUrl !== safeUrl) this.viewManager.loadUrlInTab(tab, safeUrl, request);
    if (activate) {
      this.activeWorkspaceId = ws.id;
      ws.activeTabId = tab.id;
      this.syncActiveView();
    } else if (safeUrl) {
      this.viewManager.ensureViewForTab(tab, true);
    }

    this.persist(false);
    this.broadcastImmediate();
    return tab;
  }

  /** An Essential runs in a normal session, so its visits would be recorded despite the private workspace. */
  private refuseEssentialInPrivate(...tabs: Array<Tab | undefined>): boolean {
    if (!this.getActiveWorkspace().ephemeral || !tabs.some((t) => t?.essential)) return false;
    this.onToast('Essentials sekmeleri gizli alanda açılamaz. Önce normal bir alana geçin.');
    return true;
  }

  activateTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || this.refuseEssentialInPrivate(tab)) return;

    const prev = this.getActiveTab();
    if (prev && prev.id !== tab.id) {
      this.stampTabDeactivated(prev);
    }

    if (tab.essential) {
      // Essential tabs stay inside whatever workspace you're currently in!
      const currentWs = this.getActiveWorkspace();
      currentWs.activeTabId = tab.id;
    } else {
      const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
      if (!ws) return;
      this.activeWorkspaceId = ws.id;
      ws.activeTabId = tab.id;
    }

    tab.explicitlySlept = false;
    tab.lastActiveAt = Date.now();
    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  /** Lets the page object first (unsaved changes), then removes the tab. */
  closeTab(tabId: string): void {
    if (this.viewManager.requestClose(tabId)) return; // continues in onPageClosed
    this.finalizeCloseTab(tabId);
  }

  private finalizeCloseTab(tabId: string): void {
    const tabIdx = this.tabs.findIndex((t) => t.id === tabId);
    if (tabIdx === -1) return;

    const tab = this.tabs[tabIdx];
    const ws = tab.essential
      ? this.getActiveWorkspace()
      : this.workspaces.find((w) => w.id === tab.workspaceId);

    // Capture visual neighbor BEFORE removing
    const visualBefore = ws ? this.getVisualWorkspaceTabs(ws.id) : [];
    const visualIdx = visualBefore.findIndex((t) => t.id === tabId);

    const ownerWs = this.workspaces.find((w) => w.id === tab.workspaceId);
    if (tab.url && !ownerWs?.ephemeral) {
      this.closedTabStack.push({
        id: createId('closed'),
        workspaceId: tab.workspaceId,
        title: tab.title,
        url: tab.url,
        favicon: tab.favicon,
        pinned: tab.pinned,
        closedAt: Date.now(),
      });
      if (this.closedTabStack.length > 40) {
        this.closedTabStack.shift();
      }
    }

    // Clear any split view referencing this tab
    for (const w of this.workspaces) this.leaveSplit(w, tabId);

    this.viewManager.destroyView(tabId);
    this.tabs.splice(tabIdx, 1);

    if (ws) {
      const visualRemaining = this.getVisualWorkspaceTabs(ws.id);
      if (visualRemaining.length === 0) {
        const fresh = this.createRuntimeTab(ws.id, { activate: true });
        this.tabs.push(fresh);
        ws.activeTabId = fresh.id;
      } else if (ws.activeTabId === tabId) {
        const nextIdx = Math.min(Math.max(0, visualIdx), visualRemaining.length - 1);
        ws.activeTabId = visualRemaining[nextIdx].id;
      }
    }

    // Also fix any other workspace whose activeTabId pointed to a closed essential tab
    for (const w of this.workspaces) {
      if (w.activeTabId === tabId) {
        const rem = this.getVisualWorkspaceTabs(w.id);
        w.activeTabId = rem[0]?.id ?? null;
      }
    }

    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  reopenClosedTab(closedTabId?: string): Tab | null {
    const idx = closedTabId
      ? this.closedTabStack.findIndex((c) => c.id === closedTabId)
      : this.closedTabStack.length - 1;
    if (idx < 0) return null;
    const [last] = this.closedTabStack.splice(idx, 1);
    const wsExists = this.workspaces.some((w) => w.id === last.workspaceId);
    // Never move a tab from a normal workspace into a private one
    const activeWs = this.getActiveWorkspace();
    const fallbackWs = activeWs.ephemeral
      ? (this.workspaces.find((w) => !w.ephemeral) ?? activeWs)
      : activeWs;
    const wsId = wsExists ? last.workspaceId : fallbackWs.id;
    const safeUrl = sanitizeStoredTabUrl(last.url, { allowFile: true });
    const tab = this.createTabFromSafeUrl(wsId, safeUrl, true);
    tab.title = last.title;
    const targetWs = this.workspaces.find((w) => w.id === wsId);
    const scope = targetWs ? this.getWorkspaceHistoryScope(targetWs) : null;
    const host = safeUrl ? extractHostname(safeUrl) : null;
    tab.favicon = (scope && host ? this.faviconStore.get(scope, host) : undefined) ?? last.favicon;
    tab.pinned = last.pinned;
    this.persist(false);
    this.broadcastImmediate();
    return tab;
  }

  togglePinTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || tab.essential) return;
    tab.pinned = !tab.pinned;
    if (tab.pinned) tab.folderId = null;
    this.persist(false);
    this.broadcastImmediate();
  }

  toggleEssentialTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const ownerWs = this.workspaces.find((w) => w.id === tab.workspaceId);
    if (ownerWs?.ephemeral) {
      this.onToast('Gizli alandaki sekmeler Essentials\'a eklenemez.');
      return;
    }
    // Taking it out of Essentials would move it into the active private workspace
    if (this.refuseEssentialInPrivate(tab)) return;
    const nextEssential = !tab.essential;
    if (!nextEssential) {
      const nextWs = this.getActiveWorkspace();
      const prevPartition = ownerWs ? this.getWorkspacePartition(ownerWs) : '';
      const nextPartition = this.getWorkspacePartition(nextWs);
      if (prevPartition !== nextPartition && this.viewManager.hasUnsavedInput(tab.id)) {
        if (!this.confirmSessionChangeWithInput(tab, 'Essentials\'tan çıkarılsın mı?', 'Çıkar')) return;
      }
    }
    tab.essential = nextEssential;
    if (nextEssential) {
      tab.pinned = false;
      tab.folderId = null;
      // Ensure its source workspace still has at least one normal tab
      const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
      if (ws && this.getVisualWorkspaceTabs(ws.id).length === 0) {
        this.createTabFromSafeUrl(ws.id, '', false);
      }
    } else {
      // Return essential tab into the currently active workspace (and rebind its WebContents partition if isolated!)
      const prevWs = this.workspaces.find((w) => w.id === tab.workspaceId);
      const nextWs = this.getActiveWorkspace();
      const prevPartition = prevWs ? this.getWorkspacePartition(prevWs) : '';
      const nextPartition = this.getWorkspacePartition(nextWs);

      tab.workspaceId = nextWs.id;
      this.rebindTabPartitionIfChanged(tab, prevPartition, nextPartition);

      // Clear references to this tab from any other workspace's active/split state
      for (const w of this.workspaces) {
        if (w.id === nextWs.id) continue;
        this.leaveSplit(w, tab.id);
        if (w.activeTabId === tab.id) {
          const rem = this.getVisualWorkspaceTabs(w.id);
          w.activeTabId = rem[0]?.id ?? null;
        }
      }
      this.syncActiveView();
    }
    this.persist(true);
    this.broadcastImmediate();
  }

  // --- Tab Folders ---

  createFolder(workspaceId: string, rawName: string): TabFolder {
    const ws = this.workspaces.find((w) => w.id === workspaceId) || this.getActiveWorkspace();
    const folder: TabFolder = {
      id: createId('fld'),
      workspaceId: ws.id,
      name: rawName.trim().slice(0, 36) || 'Yeni Klasör',
      collapsed: false,
    };
    this.folders.push(folder);
    this.persist(true);
    this.broadcastImmediate();
    return folder;
  }

  updateFolder(folderId: string, patch: { name?: string; collapsed?: boolean }): void {
    const f = this.folders.find((item) => item.id === folderId);
    if (!f) return;
    if (typeof patch.name === 'string' && patch.name.trim()) {
      f.name = patch.name.trim().slice(0, 36);
    }
    if (typeof patch.collapsed === 'boolean') {
      f.collapsed = patch.collapsed;
    }
    this.persist(false);
    this.broadcastImmediate();
  }

  deleteFolder(folderId: string): void {
    const idx = this.folders.findIndex((f) => f.id === folderId);
    if (idx === -1) return;
    this.folders.splice(idx, 1);
    // Keep all tabs inside the folder safely at root level (never lose tabs!)
    for (const tab of this.tabs) {
      if (tab.folderId === folderId) {
        tab.folderId = null;
      }
    }
    this.persist(true);
    this.broadcastImmediate();
  }

  setTabFolder(tabId: string, folderId: string | null): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || tab.essential || tab.pinned) return;
    if (folderId === null) {
      tab.folderId = null;
    } else {
      const folder = this.folders.find((f) => f.id === folderId && f.workspaceId === tab.workspaceId);
      if (!folder) return;
      tab.folderId = folder.id;
      folder.collapsed = false;
    }
    this.persist(false);
    this.broadcastImmediate();
  }

  // --- Split View ---

  openSplitView(tabIdA: string, tabIdB?: string): void {
    const ws = this.getActiveWorkspace();
    // Only this workspace's own tabs and Essentials: another workspace may use another session
    const usable = (t: Tab) => t.essential || t.workspaceId === ws.id;
    const tabA = this.tabs.find((t) => t.id === tabIdA);
    if (!tabA || !usable(tabA)) return;

    let tabB = tabIdB ? this.tabs.find((t) => t.id === tabIdB && t.id !== tabA.id) : undefined;
    if (tabB && !usable(tabB)) return;
    if (this.refuseEssentialInPrivate(tabA, tabB)) return;
    if (!tabB) {
      // Pick another tab in the workspace or create a fresh right-pane New Tab
      const other = this.getVisualWorkspaceTabs(ws.id).find((t) => t.id !== tabA.id);
      tabB = other || this.createTabFromSafeUrl(ws.id, '', false);
    }

    ws.splitTabIds = [tabA.id, tabB.id];
    ws.splitRatio = ws.splitRatio ?? 0.5;
    ws.activeTabId = tabA.id;
    tabA.explicitlySlept = false;
    tabB.explicitlySlept = false;

    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  closeSplitView(keepTabId?: string): void {
    const ws = this.getActiveWorkspace();
    if (!ws.splitTabIds) return;
    const [a, b] = ws.splitTabIds;
    ws.splitTabIds = null;
    if (keepTabId && (keepTabId === a || keepTabId === b)) {
      ws.activeTabId = keepTabId;
    }
    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  setSplitRatio(ratio: number): void {
    const ws = this.getActiveWorkspace();
    if (!ws.splitTabIds || !isFiniteNumber(ratio)) return;
    const clamped = Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
    ws.splitRatio = Math.round(clamped * 1000) / 1000;
    this.syncActiveView();
    this.persist(false);
    this.scheduleBroadcast();
  }

  swapSplitPanes(): void {
    const ws = this.getActiveWorkspace();
    if (!ws.splitTabIds) return;
    ws.splitTabIds = [ws.splitTabIds[1], ws.splitTabIds[0]];
    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  // --- History & Closed Tabs ---

  getHistory(query = '', workspaceId?: string, limit?: number): HistoryItem[] {
    const ws =
      (workspaceId && this.workspaces.find((w) => w.id === workspaceId)) ||
      this.getActiveWorkspace();
    const scope = this.getWorkspaceHistoryScope(ws);
    if (!scope) return [];
    const safeLimit = resolveHistoryLimit(limit);
    return this.history.query(scope, query, safeLimit).map((h) => ({
      url: h.url,
      title: h.title,
      favicon: this.faviconStore.get(scope, extractHostname(h.url)),
      visitCount: h.visitCount,
      lastVisitedAt: h.lastVisitedAt,
    }));
  }

  getClosedTabs(): ClosedTabItem[] {
    return [...this.closedTabStack]
      .reverse()
      .map((c) => {
        const ws = this.workspaces.find((w) => w.id === c.workspaceId);
        const scope = ws ? this.getWorkspaceHistoryScope(ws) : null;
        return {
          id: c.id,
          workspaceId: c.workspaceId,
          title: c.title,
          url: c.url,
          favicon: (scope ? this.faviconStore.get(scope, extractHostname(c.url)) : undefined) ?? c.favicon,
          closedAt: c.closedAt,
        };
      });
  }

  async confirmAndClearWorkspaceHistory(workspaceId?: string): Promise<boolean> {
    const ws =
      (workspaceId && this.workspaces.find((w) => w.id === workspaceId)) ||
      this.getActiveWorkspace();
    if (ws.ephemeral) {
      this.onToast('Gizli alanda geçmiş tutulmaz.');
      return false;
    }
    const sharedNames = this.workspaces
      .filter((w) => !w.ephemeral && !w.isolated)
      .map((w) => w.name)
      .join(', ');
    const res = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: 'Geçmişi Temizle',
      message: ws.isolated
        ? `"${ws.name}" geçmişi temizlensin mi?`
        : 'Ortak oturumun geçmişi temizlensin mi?',
      detail: ws.isolated
        ? 'Bu alanın geçmişi ve kapatılan sekme listesi kalıcı olarak silinir. Daha önce alınmış yedekler değişmez; onları Yedekleme ekranından tek tek silebilirsiniz.'
        : `Ortak oturum kullanan TÜM alanların (${sharedNames}) geçmişi ve kapatılan sekme listesi kalıcı olarak silinir. Daha önce alınmış yedekler değişmez; onları Yedekleme ekranından tek tek silebilirsiniz.`,
      buttons: ['Evet, Temizle', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return false;
    this.clearWorkspaceHistory(ws.id);
    return true;
  }

  deleteHistoryEntry(url: string, workspaceId?: string): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId) ?? this.getActiveWorkspace();
    const scope = this.getWorkspaceHistoryScope(ws);
    if (scope) this.history.deleteEntry(scope, url);
  }

  clearWorkspaceHistory(workspaceId?: string): void {
    const ws =
      (workspaceId && this.workspaces.find((w) => w.id === workspaceId)) ||
      this.getActiveWorkspace();
    const scope = this.getWorkspaceHistoryScope(ws);
    if (scope) {
      this.history.clearScope(scope);
      this.faviconStore.clearScope(scope);
      // Recently closed tabs are history too (tabs of deleted workspaces belong to the shared list)
      this.closedTabStack = this.closedTabStack.filter((c) => {
        const owner = this.workspaces.find((w) => w.id === c.workspaceId);
        return (owner ? this.getWorkspaceHistoryScope(owner) : 'shared') !== scope;
      });
      this.persist(true, true);
    }
    this.onToast(ws.isolated ? `"${ws.name}" geçmişi temizlendi.` : 'Ortak geçmiş temizlendi.');
  }

  // --- Bookmarks & Import ---

  toggleBookmark(input?: {
    url?: string;
    title?: string;
    favicon?: string;
    workspaceId?: string | null;
    folder?: string;
  }): { added: boolean; bookmark?: BookmarkItem } {
    const active = this.getActiveTab();
    const rawUrl = input?.url ?? active?.url ?? '';
    const safeUrl = sanitizePageUrl(rawUrl);
    if (!safeUrl) {
      this.onToast('Yer imi eklemek için geçerli bir web sayfası açın.');
      return { added: false };
    }

    const norm = bookmarkUrlKey(safeUrl);
    const targetWsId = input?.workspaceId !== undefined ? input.workspaceId : null;
    const existingIdx = this.bookmarks.findIndex(
      (b) =>
        bookmarkUrlKey(b.url) === norm &&
        (b.workspaceId === targetWsId || b.workspaceId === null)
    );

    if (existingIdx >= 0) {
      this.bookmarks.splice(existingIdx, 1);
      this.bookmarksVersion++;
      this.persist(true);
      this.broadcastImmediate();
      this.onToast('Yer iminden kaldırıldı.');
      return { added: false };
    }

    if (this.bookmarks.length >= MAX_BOOKMARKS) {
      this.onToast(`Maksimum yer imi sınırına (${MAX_BOOKMARKS}) ulaşıldı.`);
      return { added: false };
    }

    const title = (input?.title ?? active?.title ?? safeUrl).trim().slice(0, 200) || safeUrl;
    const bookmark: BookmarkItem = {
      id: createId('bm'),
      workspaceId: targetWsId,
      folder: input?.folder?.trim().slice(0, 64) || undefined,
      title,
      url: safeUrl,
      favicon: input?.favicon ?? active?.favicon,
      createdAt: Date.now(),
    };
    this.bookmarks.unshift(bookmark);
    this.bookmarksVersion++;
    this.persist(true);
    this.broadcastImmediate();
    this.onToast('Yer imlerine eklendi.');
    return { added: true, bookmark };
  }

  deleteBookmark(bookmarkId: string): void {
    const before = this.bookmarks.length;
    this.bookmarks = this.bookmarks.filter((b) => b.id !== bookmarkId);
    if (this.bookmarks.length !== before) {
      this.bookmarksVersion++;
      this.persist(true);
      this.broadcastImmediate();
    }
  }

  importBookmarksFromList(
    items: Array<{ title: string; url: string; folder?: string; createdAt?: number }>,
    workspaceId: string | null = null
  ): { added: number; skipped: number; limitReached: boolean } {
    const { nextBookmarks, added, skipped, limitReached } = mergeBookmarksWithLimit(
      this.bookmarks,
      items,
      workspaceId,
      MAX_BOOKMARKS,
      () => createId('bm')
    );

    if (added > 0) {
      this.bookmarks = nextBookmarks;
      this.bookmarksVersion++;
      this.persist(true);
      this.broadcastImmediate();
    }
    return { added, skipped, limitReached };
  }

  resolveAuthRequest(
    requestId: string,
    credentials: { username: string; password: string } | null
  ): void {
    this.viewManager.resolveAuthRequest(requestId, credentials);
  }

  answerScreenShare(requestId: string, answer: ScreenShareAnswer | null): void {
    this.screenShare.answer(requestId, answer);
  }

  duplicateTab(tabId: string): Tab | null {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return null;
    return this.createTabFromSafeUrl(this.workspaceForNewTabFrom(tab).id, tab.url, true);
  }

  moveTabToWorkspace(tabId: string, targetWorkspaceId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    const targetWs = this.workspaces.find((w) => w.id === targetWorkspaceId);
    if (!tab || !targetWs || tab.workspaceId === targetWorkspaceId) return;
    if (tab.essential) {
      // Shown in every workspace; a move would only switch its session and sign it out
      this.onToast('Essentials sekmeleri taşınamaz. Önce Essentials\'tan çıkarın.');
      return;
    }

    const sourceWs = this.workspaces.find((w) => w.id === tab.workspaceId);
    if (sourceWs?.ephemeral || targetWs.ephemeral) {
      this.onToast('Gizli alan ile diğer alanlar arasında sekme taşınamaz.');
      return;
    }
    const sourcePartition = sourceWs ? this.getWorkspacePartition(sourceWs) : '';
    const targetPartition = this.getWorkspacePartition(targetWs);
    if (sourcePartition !== targetPartition && this.viewManager.hasUnsavedInput(tab.id)) {
      if (!this.confirmSessionChangeWithInput(tab, 'Sekme taşınsın mı?', 'Taşı')) return;
    }

    this.rebindTabPartitionIfChanged(tab, sourcePartition, targetPartition);

    tab.workspaceId = targetWorkspaceId;
    tab.folderId = null;

    if (sourceWs) {
      this.leaveSplit(sourceWs, tab.id);
      const remaining = this.getVisualWorkspaceTabs(sourceWs.id);
      if (remaining.length === 0) {
        const fresh = this.createRuntimeTab(sourceWs.id, { activate: true });
        this.tabs.push(fresh);
        sourceWs.activeTabId = fresh.id;
      } else if (sourceWs.activeTabId === tab.id) {
        sourceWs.activeTabId = remaining[0].id;
      }
    }

    targetWs.activeTabId = tab.id;
    this.syncActiveView();
    this.persist(true);
    this.broadcastImmediate();
  }

  reorderTab(draggedTabId: string, targetTabId: string): void {
    if (draggedTabId === targetTabId) return;
    const fromIdx = this.tabs.findIndex((t) => t.id === draggedTabId);
    const toIdx = this.tabs.findIndex((t) => t.id === targetTabId);
    if (fromIdx === -1 || toIdx === -1) return;

    const dragged = this.tabs[fromIdx];
    const target = this.tabs[toIdx];
    if (dragged.workspaceId !== target.workspaceId || dragged.pinned !== target.pinned) return;

    const [moved] = this.tabs.splice(fromIdx, 1);
    const adjustedToIdx = this.tabs.findIndex((t) => t.id === targetTabId);
    if (adjustedToIdx === -1) {
      this.tabs.push(moved);
    } else {
      const insertAt = fromIdx < toIdx ? adjustedToIdx + 1 : adjustedToIdx;
      this.tabs.splice(insertAt, 0, moved);
    }

    this.persist(false);
    this.broadcastImmediate();
  }

  sleepTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || !tab.url) return;
    if (this.viewManager.hasUnsavedInput(tab.id) && !this.confirmSleepWithInput(tab)) return;

    this.viewManager.sleepView(tab.id);
    tab.sleeping = true;
    tab.explicitlySlept = true;
    tab.loading = false;
    tab.audible = false;

    // A sleeping pane would leave half of the split empty
    for (const w of this.workspaces) this.leaveSplit(w, tab.id);

    const activeTab = this.getActiveTab();
    if (activeTab && activeTab.id === tab.id) {
      // An Essential tab may belong to another workspace: stay inside the active one
      const ws = this.getActiveWorkspace();
      const other = this.getVisualWorkspaceTabs(ws.id).find((t) => t.id !== tab.id);
      if (other) {
        ws.activeTabId = other.id;
      }
      // If it is the ONLY tab in the workspace, leave it parked with `explicitlySlept = true`
      // so the UI renders a calm "Sekme uykuda — Uyandır" card instead of immediately reloading it!
    }

    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  wakeTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.explicitlySlept = false;
    tab.error = null;
    this.activateTab(tab.id);
  }

  sleepInactiveTabs(): number {
    const count = this.sleepEligibleTabs(() => true);
    if (count > 0) this.broadcastImmediate();
    return count;
  }

  /** The one place that puts tabs to sleep without asking. Returns how many went to sleep. */
  private sleepEligibleTabs(matches: (tab: Tab) => boolean): number {
    const protectedTabIds = this.getProtectedVisibleTabIds();
    let count = 0;
    for (const tab of this.tabs) {
      const eligible =
        matches(tab) &&
        isTabEligibleForAutoSleep(tab, {
          protectedTabIds,
          hasLiveView: this.viewManager.hasView(tab.id),
          isProtected: this.viewManager.isTabProtectedFromSleep(tab.id),
        });
      if (!eligible) continue;
      this.viewManager.sleepView(tab.id);
      tab.sleeping = true;
      tab.loading = false;
      count++;
    }
    return count;
  }

  toggleMuteTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    tab.muted = !tab.muted;
    const view = this.viewManager.getView(tab.id);
    if (view) {
      view.webContents.setAudioMuted(tab.muted);
    }
    this.persist(false);
    this.broadcastImmediate();
  }

  /** Forget the camera, microphone and screen access of the open page and reload it, which also ends a capture. */
  async confirmAndRevokeMediaAccess(tabId: string): Promise<boolean> {
    const tab = this.tabs.find((t) => t.id === tabId);
    const grants = tab?.mediaGrants;
    if (!tab || !grants?.length) return false;
    const partition = this.getTabPartition(tabId);
    const sites = Array.from(new Set(grants.map((g) => formatSiteForPrompt(g.origin)))).join(', ');
    const label = describeMediaGrants(grants);
    const res = await dialog.showMessageBox(this.window, {
      type: 'question',
      title: grants.some((g) => g.kind === 'screen') ? 'Ekran Erişimi' : 'Kamera / Mikrofon Erişimi',
      message: `${label} erişimi kaldırılsın mı?`,
      detail: `Erişim verilen site: ${sites}\n\nİzin unutulur ve sekme yeniden yüklenir. Site bir sonraki kullanımda yeniden sorar.`,
      buttons: ['Kaldır ve Yenile', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return false;
    this.sessionPolicy.forgetMediaGrants(partition, grants, tab.url);
    this.reload(tabId);
    return true;
  }

  // --- Navigation, Zoom & Find ---

  navigate(rawInput: string, tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab) return;

    const intent = resolveUserNavigation(rawInput, this.settings.searchEngine);
    if (intent.kind === 'blocked') {
      this.onToast(intent.reason);
      return;
    }
    if (intent.kind === 'external') {
      void this.sessionPolicy.openExternalWithPrompt('Adres Çubuğu', intent.url, true);
      return;
    }
    if (intent.kind === 'newtab') {
      this.viewManager.destroyView(tab.id);
      tab.url = '';
      tab.title = 'Yeni Sekme';
      tab.favicon = undefined;
      tab.loading = false;
      tab.error = null;
      tab.explicitlySlept = false;
      this.syncActiveView();
      this.persist(false);
      this.broadcastImmediate();
      return;
    }

    tab.url = stripUrlCredentials(intent.url);
    tab.sleeping = false;
    tab.explicitlySlept = false;
    tab.error = null;
    tab.lastActiveAt = Date.now();
    this.viewManager.loadUrlInTab(tab, intent.url);
    this.syncActiveView();
    this.persist(false);
    this.broadcastImmediate();
  }

  goBack(tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab) return;
    const view = this.viewManager.getView(tab.id);
    if (view && view.webContents.navigationHistory.canGoBack()) {
      view.webContents.navigationHistory.goBack();
    }
  }

  goForward(tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab) return;
    const view = this.viewManager.getView(tab.id);
    if (view && view.webContents.navigationHistory.canGoForward()) {
      view.webContents.navigationHistory.goForward();
    }
  }

  reload(tabId?: string, ignoreCache = false): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab || !tab.url) return;
    const prevErrorKind = tab.error?.kind ?? null;
    tab.error = null;
    tab.explicitlySlept = false;
    const view = this.viewManager.getView(tab.id);
    if (view) {
      if (ignoreCache) {
        view.webContents.reloadIgnoringCache();
      } else {
        view.webContents.reload();
      }
    } else if (!prevErrorKind || (prevErrorKind === 'crashed' && this.viewManager.hasSavedHistoryForUrl(tab.id, tab.url))) {
      // Sleeping tab or crashed tab with matching saved history: restore back/forward stack cleanly
      this.viewManager.ensureViewForTab(tab, true);
    } else {
      this.viewManager.loadUrlInTab(tab, tab.url);
    }
    this.syncActiveView();
    this.broadcastImmediate();
  }

  printActiveTab(tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab || !tab.url) return;
    const view = this.viewManager.getView(tab.id);
    if (!view) return;
    view.webContents.print({ silent: false, printBackground: true });
  }

  stop(tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab) return;
    this.viewManager.getView(tab.id)?.webContents.stop();
  }

  openDevTools(tabId?: string): void {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab) return;
    const view = this.viewManager.getView(tab.id);
    if (!view) return;
    if (view.webContents.isDevToolsOpened()) {
      view.webContents.closeDevTools();
    } else {
      view.webContents.openDevTools({ mode: 'detach' });
    }
  }

  setZoom(action: 'in' | 'out' | 'reset', tabId?: string): number {
    const tab = tabId ? this.tabs.find((t) => t.id === tabId) : this.getActiveTab();
    if (!tab || !tab.url) return 1.0;

    const current = tab.zoomFactor || 1.0;
    const host = extractHostname(tab.url);
    const home = host ? this.settings.defaultZoom : 1.0;
    let next = home;
    if (action === 'in') {
      next = ZOOM_STEPS.find((z) => z > current + 0.01) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    } else if (action === 'out') {
      const lower = [...ZOOM_STEPS].reverse().find((z) => z < current - 0.01);
      next = lower ?? ZOOM_STEPS[0];
    }

    if (action === 'reset') {
      this.viewManager.resetVisualZoom(tab.id);
    } else if (Math.abs(next - current) < 0.001) {
      return next;
    }

    tab.zoomFactor = next;
    const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
    if (ws?.ephemeral) {
      if (host) {
        let map = this.ephemeralZoomFactors.get(ws.id);
        if (!map) {
          map = new Map<string, number>();
          this.ephemeralZoomFactors.set(ws.id, map);
        }
        if (isSameZoom(next, home)) {
          map.delete(host);
          if (map.size === 0) this.ephemeralZoomFactors.delete(ws.id);
        } else {
          map.set(host, next);
        }
        // Apply only to open tabs on the same host within this ephemeral workspace (never persisted)
        for (const t of this.tabs) {
          if (t.workspaceId === ws.id && t.url && extractHostname(t.url) === host) {
            t.zoomFactor = next;
            this.viewManager.getView(t.id)?.webContents.setZoomFactor(next);
          }
        }
      } else {
        this.viewManager.getView(tab.id)?.webContents.setZoomFactor(next);
      }
    } else if (host) {
      const nextMap = { ...this.settings.siteZoomFactors };
      if (isSameZoom(next, home)) {
        delete nextMap[host];
      } else {
        nextMap[host] = next;
      }
      this.settings = { ...this.settings, siteZoomFactors: nextMap };
      // Apply to open persistent tabs on the same host (never leak into ephemeral workspaces)
      for (const t of this.tabs) {
        const tWs = this.workspaces.find((w) => w.id === t.workspaceId);
        if (!tWs?.ephemeral && t.url && extractHostname(t.url) === host) {
          t.zoomFactor = next;
          this.viewManager.getView(t.id)?.webContents.setZoomFactor(next);
        }
      }
      this.persist(false);
    } else {
      this.viewManager.getView(tab.id)?.webContents.setZoomFactor(next);
    }

    this.broadcastImmediate();
    return next;
  }

  findInPage(text: string, forward = true, newSession = false): void {
    const tab = this.getActiveTab();
    if (!tab || !tab.url) return;
    this.viewManager.findInPage(tab.id, text, forward, newSession);
  }

  stopFindInPage(tabId?: string): void {
    const id = tabId ?? this.getActiveTab()?.id;
    if (id) this.viewManager.stopFindInPage(id);
    this.focusActivePage();
  }

  async getSuggestions(
    query: string,
    workspaceId?: string,
    includeRemote = true
  ): Promise<SuggestionItem[]> {
    // A newer query makes the previous remote request useless
    this.suggestionAbort?.abort();
    const abort = new AbortController();
    this.suggestionAbort = abort;
    const ws =
      (workspaceId && this.workspaces.find((w) => w.id === workspaceId)) ||
      this.getActiveWorkspace();
    const scope = this.getWorkspaceHistoryScope(ws);
    const historyMatches = scope
      ? this.history.query(scope, query, 6).map((h) => ({
          ...h,
          favicon: this.faviconStore.get(scope, extractHostname(h.url)),
        }))
      : [];
    const wsTabs = this.tabs.filter((t) => t.workspaceId === ws.id);

    const remoteQueries =
      includeRemote &&
      shouldFetchRemoteSuggestions(this.settings.searchSuggestionsEnabled, ws.ephemeral)
        ? await fetchRemoteSearchSuggestions(
            query,
            this.settings.searchEngine,
            (url, signal) => net.fetch(url, { signal }),
            abort.signal
          )
        : [];

    return buildMergedSuggestions({
      query,
      workspace: ws,
      workspaceTabs: wsTabs,
      activeTabId: ws.activeTabId,
      bookmarks: this.getHydratedBookmarks(),
      historyMatches,
      remoteQueries,
    });
  }

  async captureActivePage(): Promise<string | null> {
    const tab = this.getActiveTab();
    if (!tab || !tab.url) return null;
    return this.viewManager.captureTabPage(tab.id);
  }

  // --- Downloads ---

  async openDownload(id: string): Promise<void> {
    const opened = await this.sessionPolicy.openDownload(id);
    if (!opened) this.onToast('Dosya açılamadı. Taşınmış veya silinmiş olabilir.');
  }

  retryDownload(id: string): void {
    if (!this.sessionPolicy.retryDownload(id)) {
      this.onToast('Bu indirme sürdürülemiyor. Dosyayı sayfasından yeniden indirin.');
    }
  }

  showDownloadInFolder(id: string): void {
    this.sessionPolicy.showDownloadInFolder(id);
  }

  cancelDownload(id: string): void {
    this.sessionPolicy.cancelDownload(id);
  }

  clearDownloads(): void {
    this.sessionPolicy.clearFinishedDownloads(this.getWorkspacePartition(this.getActiveWorkspace()));
  }

  // --- Snapshots ---

  async confirmAndDeleteSnapshot(filename: string): Promise<{ ok: boolean; error?: string }> {
    const snapshot = this.storage.listSnapshots().find((s) => s.filename === filename);
    if (!snapshot) return { ok: false, error: 'Yedek bulunamadı.' };
    const res = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: 'Yedeği Sil',
      message: `${new Date(snapshot.timestamp).toLocaleString('tr-TR')} tarihli yedek silinsin mi?`,
      detail: `Bu yedekte ${snapshot.workspaceCount} alan ve ${snapshot.tabCount} sekme var. Silinen yedek geri getirilemez.`,
      buttons: ['Sil', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return { ok: false };
    return this.storage.deleteSnapshot(filename)
      ? { ok: true }
      : { ok: false, error: 'Dosya silinemedi. Başka bir program kullanıyor olabilir.' };
  }

  // --- Saved passwords ---

  getPasswords(): { entries: PasswordSummary[]; neverOrigins: string[] } {
    return { entries: this.passwordStore.list(), neverOrigins: this.passwordStore.getNeverOrigins() };
  }

  async confirmAndDeletePassword(id: string): Promise<boolean> {
    const entry = this.passwordStore.list().find((e) => e.id === id);
    if (!entry) return false;
    const res = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: 'Şifreyi Sil',
      message: `${formatSiteForPrompt(entry.origin)} için kayıtlı şifre silinsin mi?`,
      detail: `Kullanıcı adı: ${entry.username || 'yok'}\nSilinen şifre geri getirilemez; yedeklerde de bulunmaz.`,
      buttons: ['Sil', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return false;
    if (!this.passwordStore.delete(id)) throw new Error('Dosya yazılamadı. Disk alanını ve izinleri kontrol edin.');
    this.totpVerifiedUntil.delete(id);
    this.scheduleBroadcast();
    return true;
  }

  /**
   * Asks for the Windows PIN or fingerprint first, so that someone at an unlocked PC cannot collect the
   * passwords. The password goes straight to the clipboard; the shell never sees it.
   */
  async copyPassword(id: string): Promise<PasswordCopyResult> {
    if (this.verifyingUser) return 'cancelled';
    this.verifyingUser = true;
    try {
      const verification = await this.verifyUser(this.window);
      if (verification !== 'verified') return verification;
      const password = await this.passwordStore.reveal(id);
      if (password === null) return 'undecryptable';
      await this.secretClipboard.copy(password);
      return 'copied';
    } finally {
      this.verifyingUser = false;
    }
  }

  allowPasswordSite(origin: string): boolean {
    return this.passwordStore.setNever(origin, false);
  }

  private getActiveTabPasswordCount(): number {
    const activeTab = this.getActiveTab();
    return activeTab ? this.passwords.getAccounts(activeTab.id).length : 0;
  }

  /** Asks for Windows Hello before returning a plaintext password (and encrypted note) for short-lived display in Settings. */
  async revealPassword(id: string): Promise<PasswordRevealResult> {
    if (this.verifyingUser) return { status: 'cancelled' };
    this.verifyingUser = true;
    try {
      const verification = await this.verifyUser(this.window);
      if (verification !== 'verified') return { status: verification };
      const password = await this.passwordStore.reveal(id);
      if (password === null) return { status: 'undecryptable' };
      const note = await this.passwordStore.revealNote(id);
      return { status: 'revealed', password, ...(note ? { note } : {}) };
    } finally {
      this.verifyingUser = false;
    }
  }

  /** Adds a new saved login manually or edits an existing entry. Confirms before overwriting an existing login. */
  async savePasswordManual(
    input: PasswordUpsertInput
  ): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> {
    const rawOrigin = input.origin.trim();
    const candidateUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawOrigin) ? rawOrigin : `https://${rawOrigin}`;
    const origin = toLoginOrigin(candidateUrl);
    if (!origin) {
      return {
        ok: false,
        error: 'Geçersiz adres (yalnızca HTTPS veya yerel ağ adresleri desteklenir).',
      };
    }

    const username = input.username.trim();
    const conflict = this.passwordStore
      .list(origin)
      .find((e) => e.username === username && (!input.id || e.id !== input.id));

    if (conflict) {
      const confirm = await dialog.showMessageBox(this.window, {
        type: 'warning',
        title: 'Kayıtlı Şifre Çakışması',
        message: `${formatSiteForPrompt(origin)} için "${username || 'Kullanıcı adı yok'}" hesabı zaten kayıtlı.`,
        detail: input.id
          ? 'Üzerine yazarsanız mevcut hesap şifresi, notu ve 2FA anahtarıyla birlikte silinir; yerine düzenlediğiniz kayıt geçer.'
          : 'Üzerine yazarsanız mevcut hesabın şifresi yenisiyle değiştirilir. Boş bıraktığınız not ve 2FA anahtarı korunur.',
        buttons: ['Üzerine Yaz', 'İptal'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (confirm.response !== 0) {
        return { ok: false, cancelled: true };
      }
    }

    if (input.id) {
      const res = await this.passwordStore.update(
        input.id,
        {
          origin,
          username,
          password: input.password || undefined,
          note: input.note,
          totp: input.totp,
        },
        { overwrite: Boolean(conflict) }
      );
      if (res.ok) this.scheduleBroadcast();
      return res;
    }

    const password = input.password ?? '';
    if (!password) {
      return { ok: false, error: 'Şifre alanı boş bırakılamaz.' };
    }
    const totp = input.totp?.trim();
    if (totp && !normalizeTotpInput(totp)) {
      return { ok: false, error: 'Geçersiz 2FA (TOTP) anahtarı veya otpauth:// adresi.' };
    }
    const saved = await this.passwordStore.save(origin, username, password, {
      // Blank fields keep what the overwritten login has: it may be the only copy of a 2FA secret
      note: input.note?.trim() || undefined,
      totp: totp || undefined,
      allowOverwrite: Boolean(conflict),
    });
    if (!saved) {
      return { ok: false, error: 'Şifre kaydedilemedi. Disk alanını ve izinleri kontrol edin.' };
    }
    this.scheduleBroadcast();
    return { ok: true };
  }

  generatePassword(options?: PasswordGenerateOptions): string {
    return generateStrongPassword(options);
  }

  async copyGeneratedPassword(password: string): Promise<boolean> {
    if (!password || password.length > 256) return false;
    await this.secretClipboard.copy(password);
    return true;
  }

  async generateAndCopyPassword(options?: PasswordGenerateOptions): Promise<boolean> {
    const password = generateStrongPassword(options);
    await this.secretClipboard.copy(password);
    return true;
  }

  generateAndFillPassword(pageId: string): void {
    const password = generateStrongPassword();
    const sent = this.passwords.fillGenerated(pageId, password, (filled) => {
      this.onToast(
        filled
          ? 'Güçlü şifre oluşturuldu, alana dolduruldu ve 1 dakikalığına panoya kopyalandı.'
          : 'Güçlü şifre oluşturuldu ve 1 dakikalığına panoya kopyalandı (uygun yeni şifre alanı bulunamadı).'
      );
    });
    if (sent) {
      void this.secretClipboard.copy(password).catch(() => {});
    }
  }

  private static readonly TOTP_VERIFICATION_TTL_MS = 2 * 60 * 1000;

  private async ensureTotpVerified(
    id: string,
    prompt: boolean
  ): Promise<'verified' | 'cancelled' | 'unavailable' | 'failed' | 'expired'> {
    const until = this.totpVerifiedUntil.get(id);
    if (until !== undefined && Date.now() < until) return 'verified';
    this.totpVerifiedUntil.delete(id);
    if (!prompt) return 'expired';
    if (this.verifyingUser) return 'cancelled';
    this.verifyingUser = true;
    try {
      const verification = await this.verifyUser(this.window);
      if (verification !== 'verified') return verification;
      this.totpVerifiedUntil.set(id, Date.now() + BrowserController.TOTP_VERIFICATION_TTL_MS);
      return 'verified';
    } finally {
      this.verifyingUser = false;
    }
  }

  async getPasswordTotp(id: string, prompt = true): Promise<PasswordTotpResult> {
    const verified = await this.ensureTotpVerified(id, prompt);
    if (verified !== 'verified') return { status: verified };
    const secret = await this.passwordStore.revealTotp(id);
    const totp = secret ? generateTotpCode(secret) : null;
    if (!totp) return { status: 'undecryptable' };
    return { status: 'ok', totp };
  }

  async copyPasswordTotp(id: string): Promise<PasswordCopyResult> {
    const verified = await this.ensureTotpVerified(id, true);
    if (verified !== 'verified') return verified === 'expired' ? 'cancelled' : verified;
    const secret = await this.passwordStore.revealTotp(id);
    const totp = secret ? generateTotpCode(secret) : null;
    if (!totp) return 'undecryptable';
    await this.secretClipboard.copy(totp.code);
    return 'copied';
  }

  /** Verifies the user via Windows Hello, confirms plaintext risk, then exports Chrome-compatible CSV. */
  async exportPasswordsToCsv(filePath: string): Promise<PasswordExportResult> {
    if (this.verifyingUser) return { ok: false, cancelled: true };
    this.verifyingUser = true;
    try {
      const verification = await this.verifyUser(this.window);
      if (verification === 'cancelled') return { ok: false, cancelled: true };
      if (verification === 'unavailable') {
        return {
          ok: false,
          error:
            'Windows Hello kurulu değil. Dışa aktarma için Windows Ayarları > Hesaplar > Oturum açma seçeneklerinden bir PIN ekleyin.',
        };
      }
      if (verification !== 'verified') {
        return { ok: false, error: 'Windows doğrulaması yapılamadı.' };
      }
    } finally {
      this.verifyingUser = false;
    }

    const { entries, skipped, skippedTotp, skippedNotes } = await this.passwordStore.revealAll();
    if (entries.length === 0) {
      return {
        ok: false,
        ...(skipped > 0 ? { skipped } : {}),
        error:
          skipped > 0
            ? `${skipped} kayıtlı şifre Windows tarafından çözülemediği için dışa aktarılamadı.`
            : 'Dışa aktarılacak kayıtlı şifre yok.',
      };
    }

    const detailLines = [
      'Bu dosyadaki şifreler şifrelenmemiş olacaktır. Dosyayı yalnızca güvenli bir yerde tutun ve işiniz bitince silin.',
    ];
    if (skipped > 0) {
      detailLines.push(`Uyarı: ${skipped} şifre Windows tarafından çözülemediği için dışa aktarıma dahil edilmeyecek.`);
    }
    if (skippedTotp > 0) {
      detailLines.push(`Uyarı: ${skippedTotp} kaydın 2FA (TOTP) anahtarı çözülemediği için dahil edilmeyecek.`);
    }
    if (skippedNotes > 0) {
      detailLines.push(`Uyarı: ${skippedNotes} kaydın notu çözülemediği için dahil edilmeyecek.`);
    }

    const confirm = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: 'Şifreleri CSV Olarak Dışa Aktar',
      message: `${entries.length} şifre düz metin CSV olarak dışa aktarılsın mı?`,
      detail: detailLines.join('\n'),
      buttons: ['Dışa Aktar', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (confirm.response !== 0) return { ok: false, cancelled: true };

    try {
      writeFileAtomicSync(filePath, serializePasswordsCsv(entries));
      return {
        ok: true,
        count: entries.length,
        ...(skipped > 0 ? { skipped } : {}),
        ...(skippedTotp > 0 ? { skippedTotp } : {}),
        ...(skippedNotes > 0 ? { skippedNotes } : {}),
      };
    } catch (err) {
      console.error('[PasswordExport] Failed to write CSV:', err);
      return { ok: false, error: 'CSV dosyası yazılamadı. Klasör iznini ve disk alanını kontrol edin.' };
    }
  }

  /** Verifies Windows Hello, then writes a portable AES-256-GCM + scrypt encrypted backup. */
  async exportPasswordsToEncryptedFile(
    filePath: string,
    passphrase: string
  ): Promise<PasswordExportResult> {
    if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
      return {
        ok: false,
        error: `Yedek parolası en az ${MIN_BACKUP_PASSPHRASE_LENGTH} karakter olmalıdır.`,
      };
    }
    if (this.verifyingUser) return { ok: false, cancelled: true };
    this.verifyingUser = true;
    try {
      const verification = await this.verifyUser(this.window);
      if (verification === 'cancelled') return { ok: false, cancelled: true };
      if (verification === 'unavailable') {
        return {
          ok: false,
          error:
            'Windows Hello kurulu değil. Dışa aktarma için Windows Ayarları > Hesaplar > Oturum açma seçeneklerinden bir PIN ekleyin.',
        };
      }
      if (verification !== 'verified') {
        return { ok: false, error: 'Windows doğrulaması yapılamadı.' };
      }
    } finally {
      this.verifyingUser = false;
    }

    const { entries, skipped, skippedTotp, skippedNotes } = await this.passwordStore.revealAll();
    if (entries.length === 0) {
      return {
        ok: false,
        ...(skipped > 0 ? { skipped } : {}),
        error:
          skipped > 0
            ? `${skipped} kayıtlı şifre Windows tarafından çözülemediği için dışa aktarılamadı.`
            : 'Dışa aktarılacak kayıtlı şifre yok.',
      };
    }

    try {
      const encrypted = await encryptPasswordBackup(entries, passphrase);
      writeFileAtomicSync(filePath, encrypted);
      return {
        ok: true,
        count: entries.length,
        ...(skipped > 0 ? { skipped } : {}),
        ...(skippedTotp > 0 ? { skippedTotp } : {}),
        ...(skippedNotes > 0 ? { skippedNotes } : {}),
      };
    } catch (err) {
      console.error('[PasswordExport] Failed to write encrypted backup:', err);
      return { ok: false, error: 'Şifreli yedek dosyası yazılamadı.' };
    }
  }

  /** Audits saved logins locally (weak + reused), plus optional HIBP k-anonymity check. */
  async auditPasswords(
    checkBreaches = false,
    hibpFetcher?: HibpFetcher
  ): Promise<{ ok: boolean; report?: PasswordHealthReport; error?: string }> {
    try {
      const { entries } = await this.passwordStore.revealAll();
      const report = await auditPasswords(entries, { checkBreaches, hibpFetcher });
      return { ok: true, report };
    } catch (err) {
      console.error('[PasswordAudit] Audit failed:', err);
      return { ok: false, error: 'Şifre sağlığı taraması tamamlanamadı.' };
    }
  }

  /** Re-displays the fill offer banner for the active tab if it has matching saved logins. */
  showActiveTabPasswords(): void {
    const activeTab = this.getActiveTab();
    if (!activeTab) return;
    if (!this.passwords.reopenFillOffer(activeTab.id)) {
      this.onToast('Bu site için kayıtlı şifre bulunamadı.');
    }
  }

  /** Shared confirmation + conflict-resolution flow for CSV and encrypted password imports. */
  private async confirmAndImportPasswords(
    items: readonly ImportedPassword[],
    preSkipped: number,
    remindDeletePlaintext: boolean
  ): Promise<PasswordImportResult> {
    const existingKeys = new Set(
      this.passwordStore.list().map((e) => `${e.origin}\0${e.username}`)
    );
    let conflictCount = 0;
    for (const item of items) {
      if (existingKeys.has(`${item.origin}\0${item.username}`)) conflictCount++;
    }
    const newCount = items.length - conflictCount;

    const detailLines = [
      'Şifreler bu Windows hesabına bağlı olarak şifrelenip kaydedilir.',
    ];
    if (preSkipped > 0) {
      detailLines.push(
        `${preSkipped} satır (desteklenmeyen adres, boş şifre veya yineleme) atlanacak.`
      );
    }
    if (remindDeletePlaintext) {
      detailLines.push(
        'Aktarım tamamlandıktan sonra şifresiz CSV dosyasını bilgisayarınızdan silmeniz önerilir.'
      );
    }
    const detail = detailLines.join('\n');

    let overwrite = false;
    if (conflictCount === 0) {
      const res = await dialog.showMessageBox(this.window, {
        type: 'question',
        title: 'Şifreleri İçe Aktar',
        message: `${newCount} şifre Orbit'e içe aktarılsın mı?`,
        detail,
        buttons: ['İçe Aktar', 'İptal'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (res.response !== 0) return { ok: false, added: 0, updated: 0, skipped: 0 };
    } else if (newCount > 0) {
      const res = await dialog.showMessageBox(this.window, {
        type: 'question',
        title: 'Şifreleri İçe Aktar',
        message: `${newCount} yeni şifre ve zaten kayıtlı ${conflictCount} hesap bulundu.`,
        detail,
        buttons: ['Yalnızca Yenileri Aktar', 'Üzerine Yaz ve Aktar', 'İptal'],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
      });
      if (res.response === 1) overwrite = true;
      else if (res.response !== 0) return { ok: false, added: 0, updated: 0, skipped: 0 };
    } else {
      const res = await dialog.showMessageBox(this.window, {
        type: 'question',
        title: 'Şifreleri İçe Aktar',
        message: `Dosyadaki ${conflictCount} hesap zaten Orbit'te kayıtlı.`,
        detail,
        buttons: ['Mevcutların Üzerine Yaz', 'İptal'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (res.response !== 0) return { ok: false, added: 0, updated: 0, skipped: 0 };
      overwrite = true;
    }

    const write = await this.passwordStore.importMany(items, { overwrite });
    if (!write.ok) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        error: write.error ?? 'Şifreler kaydedilemedi.',
      };
    }

    this.scheduleBroadcast();
    return {
      ok: true,
      added: write.added,
      updated: write.updated,
      skipped: write.skipped + preSkipped,
      limitReached: write.limitReached,
    };
  }

  /**
   * Imports saved logins from a browser/password-manager CSV file after asking the user to confirm.
   * Only HTTPS and local/LAN HTTP origins are accepted, encrypted via DPAPI in one atomic write.
   */
  async importPasswordsFromCsv(filePath: string): Promise<PasswordImportResult> {
    if (this.importingPasswords) {
      return { ok: false, added: 0, updated: 0, skipped: 0 };
    }
    this.importingPasswords = true;
    try {
      let parsed: ReturnType<typeof readPasswordCsvFile>;
      try {
        parsed = readPasswordCsvFile(filePath);
      } catch (err) {
        console.error('[PasswordImport] Could not read CSV file:', err);
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          error: 'CSV dosyası okunamadı. Dosya izinlerini kontrol edin.',
        };
      }

      if (parsed.tooLarge) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          error: 'CSV dosyası çok büyük (en fazla 16 MB).',
        };
      }
      if (!parsed.recognizedFormat) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          error:
            'Desteklenen bir şifre CSV dosyası bulunamadı. Chrome, Edge, Brave, Firefox veya şifre yöneticilerinin dışa aktardığı CSV dosyasını seçin.',
        };
      }
      if (parsed.items.length === 0) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: parsed.invalid,
          error:
            parsed.invalid > 0
              ? 'Dosyada içe aktarılabilecek geçerli şifre bulunamadı (yalnızca HTTPS ve yerel ağ adresleri desteklenir).'
              : 'Dosyada içe aktarılacak şifre bulunamadı.',
        };
      }

      return await this.confirmAndImportPasswords(
        parsed.items,
        parsed.invalid + parsed.duplicates,
        true
      );
    } finally {
      this.importingPasswords = false;
    }
  }

  /** Decrypts a passphrase-protected `.orbitpw` backup and imports its entries after confirmation. */
  async importPasswordsFromEncryptedFile(
    filePath: string,
    passphrase: string
  ): Promise<PasswordImportResult> {
    if (this.importingPasswords) {
      return { ok: false, added: 0, updated: 0, skipped: 0 };
    }
    this.importingPasswords = true;
    try {
      let raw: string;
      try {
        if (fs.statSync(filePath).size > MAX_ENCRYPTED_BACKUP_BYTES) {
          return { ok: false, added: 0, updated: 0, skipped: 0, error: 'Yedek dosyası çok büyük (en fazla 16 MB).' };
        }
        raw = fs.readFileSync(filePath, 'utf-8');
      } catch (err) {
        console.error('[PasswordImport] Could not read encrypted backup:', err);
        return { ok: false, added: 0, updated: 0, skipped: 0, error: 'Şifreli yedek dosyası okunamadı.' };
      }

      const decrypted = await decryptPasswordBackup(raw, passphrase);
      if (!decrypted.ok) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          error:
            decrypted.reason === 'wrong-passphrase'
              ? 'Yedek parolası hatalı veya dosya değiştirilmiş.'
              : 'Geçerli bir şifreli Orbit şifre yedeği değil.',
        };
      }
      if (decrypted.entries.length === 0) {
        return { ok: false, added: 0, updated: 0, skipped: 0, error: 'Yedek dosyasında geçerli şifre bulunamadı.' };
      }
      return await this.confirmAndImportPasswords(decrypted.entries, 0, false);
    } finally {
      this.importingPasswords = false;
    }
  }

  async answerPasswordOffer(offerId: string, answer: PasswordAnswer): Promise<void> {
    await this.passwords.answer(offerId, answer);
    this.returnFocusToPage();
  }

  async fillPassword(tabId: string, entryId: string): Promise<boolean> {
    const filled = await this.passwords.fill(tabId, entryId);
    if (filled && !this.viewManager.isOverlayOpen()) this.viewManager.focusView(tabId);
    return filled;
  }

  /** After a click on a notice above the page, so that the user can go on typing there. */
  private returnFocusToPage(): void {
    if (!this.viewManager.isOverlayOpen()) this.focusActivePage();
  }

  // --- Settings, Adblock Allowlist & Metrics ---

  updateSettings(patch: Partial<BrowserSettings>): BrowserSettings {
    const allowed = { ...patch };
    // The shell may go back to the default folder, but only the native picker can name another one
    if (allowed.downloadDirectory !== null) delete allowed.downloadDirectory;
    return this.applySettings({ ...this.settings, ...allowed });
  }

  /** `dir` comes from the native folder picker. */
  setDownloadDirectory(dir: string): void {
    this.applySettings({ ...this.settings, downloadDirectory: dir });
  }

  getDownloadDirectory(): string {
    return this.sessionPolicy.getDownloadDirectory();
  }

  private applySettings(next: BrowserSettings): BrowserSettings {
    const before = this.settings;
    this.settings = sanitizeSettings(next);
    if (!before.adBlockerEnabled) this.sessionPolicy.updateAdblockLists();
    if (
      before.spellcheckEnabled !== this.settings.spellcheckEnabled ||
      before.spellcheckLanguages.join() !== this.settings.spellcheckLanguages.join()
    ) {
      this.sessionPolicy.applySpellcheck();
    }
    if (next.defaultZoom !== before.defaultZoom || next.siteZoomFactors !== before.siteZoomFactors) {
      this.applyZoomSettings();
    }
    this.persist(true);
    this.broadcastImmediate();
    return this.settings;
  }

  /** Brings open pages to the zoom that the settings give them now. */
  private applyZoomSettings(): void {
    for (const tab of this.tabs) {
      const host = tab.url ? extractHostname(tab.url) : null;
      if (!host) continue;
      const ws = this.workspaces.find((w) => w.id === tab.workspaceId);
      const zoom = ws?.ephemeral
        ? (this.ephemeralZoomFactors.get(ws.id)?.get(host) ?? this.settings.defaultZoom)
        : zoomForHost(this.settings, host);
      if (isSameZoom(tab.zoomFactor, zoom)) continue;
      tab.zoomFactor = zoom;
      this.viewManager.getView(tab.id)?.webContents.setZoomFactor(zoom);
    }
  }

  async confirmAndResetSettings(): Promise<boolean> {
    const res = await dialog.showMessageBox(this.window, {
      type: 'question',
      title: 'Ayarları Sıfırla',
      message: 'Ayarlar varsayılan değerlerine döndürülsün mü?',
      detail:
        'Alanlar, temalar, sekmeler, yer imleri, geçmiş, şifreler ve site izinleri değişmez. Reklam engelleyici istisnaları ve sitelere özel yakınlaştırmalar da korunur.',
      buttons: ['Sıfırla', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return false;
    const { adBlockAllowlist, siteZoomFactors } = this.settings;
    this.applySettings({ ...DEFAULT_SETTINGS, adBlockAllowlist, siteZoomFactors });
    return true;
  }

  toggleAdblockSite(rawHost: string): boolean {
    const host = rawHost.trim().toLowerCase();
    if (!host) return false;
    const activeWs = this.getActiveWorkspace();
    const partition = this.getWorkspacePartition(activeWs);
    const exists = this.isAdblockPaused(partition, host);

    if (activeWs.ephemeral) {
      // Hosts visited in a private workspace must never reach the disk
      const overrides = this.ephemeralAdblockOverrides.get(partition) ?? new Set<string>();
      if (!overrides.delete(host)) overrides.add(host);
      this.ephemeralAdblockOverrides.set(partition, overrides);
    } else {
      const nextList = exists
        ? this.settings.adBlockAllowlist.filter((h) => h !== host)
        : [...this.settings.adBlockAllowlist, host];
      this.settings = { ...this.settings, adBlockAllowlist: nextList };
      this.persist(true);
    }
    this.broadcastImmediate();

    // Reload active tab if on that host so change takes effect immediately
    const active = this.getActiveTab();
    if (active && active.url && extractHostname(active.url) === host) {
      this.reload(active.id);
    }
    return !exists; // true => now paused/allowlisted on this site
  }

  getMemoryStats(): MemoryStats {
    const metrics = app.getAppMetrics();
    // Prefer privateBytes on Windows (avoids double-counting shared Chromium pages)
    const totalKB = metrics.reduce(
      (sum, m) => sum + (m.memory?.privateBytes || m.memory?.workingSetSize || 0),
      0
    );
    const awakeTabs = this.viewManager.getAwakeCount();
    const totalTabs = this.tabs.length;
    const sleepingTabs = this.tabs.filter((t) => t.url && !this.viewManager.hasView(t.id)).length;

    return {
      awakeTabs,
      sleepingTabs,
      totalTabs,
      approxMemoryMB: Math.round(totalKB / 1024),
    };
  }

  // --- Context Menus ---

  showTabContextMenu(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    const ws = this.getActiveWorkspace();
    const ownerWs = this.workspaces.find((w) => w.id === tab.workspaceId);
    const others = ownerWs?.ephemeral
      ? []
      : this.workspaces.filter((w) => w.id !== tab.workspaceId && !w.ephemeral);
    const wsFolders = this.folders.filter((f) => f.workspaceId === tab.workspaceId);
    const inSplit = Boolean(ws.splitTabIds && ws.splitTabIds.includes(tab.id));

    showTabContextMenuPopup(tab, others, wsFolders, this.viewManager.hasView(tab.id), inSplit, {
      toggleSplit: () => {
        if (inSplit) {
          this.closeSplitView(tab.id);
        } else {
          const active = this.getActiveTab();
          if (active && active.id !== tab.id) {
            this.openSplitView(active.id, tab.id);
          } else {
            this.openSplitView(tab.id);
          }
        }
      },
      toggleEssential: () => this.toggleEssentialTab(tab.id),
      togglePin: () => this.togglePinTab(tab.id),
      duplicate: () => void this.duplicateTab(tab.id),
      toggleMute: () => this.toggleMuteTab(tab.id),
      sleep: () => this.sleepTab(tab.id),
      wake: () => this.wakeTab(tab.id),
      setFolder: (folderId) => this.setTabFolder(tab.id, folderId),
      moveToWorkspace: (wsId) => this.moveTabToWorkspace(tab.id, wsId),
      close: () => this.closeTab(tab.id),
    });
  }

  async confirmAndDeleteWorkspace(workspaceId: string): Promise<boolean> {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return false;
    const canDelete =
      Boolean(ws.ephemeral) || this.workspaces.filter((w) => !w.ephemeral).length > 1;
    if (!canDelete) return false;

    const isIsolatedPersistent = !ws.ephemeral && ws.isolated;
    const detail = ws.ephemeral
      ? 'Bu alandaki açık sekmeler ve geçici oturum verileri RAM\'den kalıcı olarak temizlenir. Süren indirmeler iptal edilir ve indirme listesi silinir; tamamlanan dosyalar diskte kalır.'
      : isIsolatedPersistent
        ? 'Alanın düzeni silinmeden önce yedeklenir. İşaretliyse bu izole alana ait çerez, oturum, izin ve geçmiş verileri kalıcı olarak temizlenir (ortak oturum etkilenmez).'
        : 'Alanın düzeni silinmeden önce yedeklenir. Bu alan ortak oturum kullandığı için ortak çerezler ve geçmiş korunur.';

    const res = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: ws.ephemeral ? 'Gizli Alanı Kapat' : 'Alanı Sil',
      message: ws.ephemeral
        ? `"${ws.name}" gizli alanı kapatılsın mı?`
        : `"${ws.name}" alanı silinsin mi?`,
      detail,
      ...(isIsolatedPersistent
        ? {
            checkboxLabel: 'Bu alanın oturum, çerez ve geçmiş verilerini de sil',
            checkboxChecked: true,
          }
        : {}),
      buttons: [ws.ephemeral ? 'Kapat' : 'Sil', 'İptal'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (res.response !== 0) return false;

    const clearIsolatedData = isIsolatedPersistent ? Boolean(res.checkboxChecked) : false;
    const dataCleared = this.removeWorkspace(workspaceId, clearIsolatedData);
    if (!dataCleared) return false;
    if (!(await dataCleared)) {
      this.onToast(
        ws.ephemeral
          ? 'Gizli alan kapatıldı ama geçici verilerinin tamamı silinemedi. Orbit kapanınca silinir.'
          : 'Alan silindi (öncesi yedeklendi) ama oturum verilerinin tamamı silinemedi.'
      );
      return true;
    }
    this.onToast(
      ws.ephemeral
        ? 'Gizli alan kapatıldı.'
        : clearIsolatedData
          ? 'Alan ve oturum verileri silindi (öncesi yedeklendi).'
          : 'Alan silindi (öncesi yedeklendi).'
    );
    return true;
  }

  showWorkspaceContextMenu(workspaceId: string): void {
    const ws = this.workspaces.find((w) => w.id === workspaceId);
    if (!ws) return;
    const canDelete =
      Boolean(ws.ephemeral) || this.workspaces.filter((w) => !w.ephemeral).length > 1;
    showWorkspaceContextMenuPopup(ws, canDelete, {
      edit: () => this.onShortcut(`edit-workspace:${ws.id}`),
      sleepWorkspaceTabs: () => {
        const count = this.sleepEligibleTabs((t) => t.workspaceId === ws.id);
        if (count > 0) {
          this.broadcastImmediate();
          this.onToast(`${count} sekme uyutuldu.`);
        }
      },
      clearPermissions: () => this.clearWorkspacePermissions(ws.id),
      clearSession: () => void this.clearWorkspaceSession(ws.id),
      deleteWorkspace: () => void this.confirmAndDeleteWorkspace(ws.id),
    });
  }

  // --- Keyboard Shortcuts ---

  /** Side buttons of the mouse. Like the shortcuts, they do nothing to a page hidden behind an overlay. */
  handleMouseNavigation(direction: 'back' | 'forward'): void {
    if (this.viewManager.isOverlayOpen()) return;
    if (direction === 'back') this.goBack();
    else this.goForward();
  }

  /** Shortcuts that open something with a text field: typing must go there, not to the page. */
  private sendShellShortcut(action: string): void {
    this.onFocusShell();
    this.onShortcut(action);
  }

  handleKeyboardInput(input: Input, source: 'shell' | 'page'): boolean {
    // The page is hidden behind an overlay: do not close or change tabs the user cannot see
    const whenVisible = (run: () => void) => () => {
      if (!this.viewManager.isOverlayOpen()) run();
    };
    return routeKeyboardInput(input, source, {
      newTab: whenVisible(() => {
        const active = this.getActiveTab();
        if (active?.url) {
          this.sendShellShortcut('open-new-tab-omnibar');
        } else {
          this.createTab(this.activeWorkspaceId, '', true);
          this.sendShellShortcut('focus-address');
        }
      }),
      closeActiveTab: whenVisible(() => {
        const active = this.getActiveTab();
        if (active) this.closeTab(active.id);
      }),
      reopenClosedTab: whenVisible(() => void this.reopenClosedTab()),
      focusAddress: () => this.sendShellShortcut('focus-address'),
      openCommandPalette: () => this.sendShellShortcut('open-command-palette'),
      openFind: whenVisible(() => this.sendShellShortcut('open-find')),
      openHistory: whenVisible(() => this.onShortcut('open-history')),
      openDownloads: whenVisible(() => this.onShortcut('open-downloads')),
      openBookmarks: whenVisible(() => this.onShortcut('open-bookmarks')),
      toggleBookmark: whenVisible(() => void this.toggleBookmark()),
      newEphemeralWorkspace: whenVisible(() => {
        this.createEphemeralWorkspace();
        this.onToast('Geçici gizli alan açıldı (çerez ve geçmiş diske yazılmaz).');
      }),
      reloadActiveTab: (ignoreCache) =>
        whenVisible(() => this.reload(undefined, Boolean(ignoreCache)))(),
      printPage: whenVisible(() => this.printActiveTab()),
      toggleSidebar: () =>
        void this.updateSettings({ sidebarCollapsed: !this.settings.sidebarCollapsed }),
      switchWorkspaceByIndex: (idx) => {
        if (this.workspaces[idx] && !this.viewManager.isOverlayOpen()) {
          this.switchWorkspace(this.workspaces[idx].id);
        }
      },
      cycleTab: (dir) => whenVisible(() => this.cycleTab(dir))(),
      goBack: whenVisible(() => this.goBack()),
      goForward: whenVisible(() => this.goForward()),
      zoom: (action) => {
        if (action === 'reset' && (this.viewManager.isOverlayOpen() || !this.viewManager.hasAttachedViews())) {
          this.resetShellVisualZoom();
          return;
        }
        whenVisible(() => void this.setZoom(action))();
      },
      toggleDevTools: () => this.openDevTools(),
    }, { leaveCtrlKToPages: this.settings.leaveCtrlKToPages });
  }

  private cycleTab(dir: 1 | -1): void {
    const ws = this.getActiveWorkspace();
    const visual = this.getVisualWorkspaceTabs(ws.id);
    const idx = visual.findIndex((t) => t.id === ws.activeTabId);
    // With an Essential in front, the first step enters the list at the end it comes from
    const next = idx === -1 ? visual.at(dir === 1 ? 0 : -1) : visual[(idx + dir + visual.length) % visual.length];
    if (next && next.id !== ws.activeTabId) this.activateTab(next.id);
  }

  private startHibernationWatcher(): void {
    this.hibernationTimer = setInterval(() => {
      const mins = this.settings.autoSleepMinutes;
      if (!mins || mins <= 0) return;

      const cutoff = Date.now() - mins * 60_000;
      if (this.sleepEligibleTabs((tab) => tab.lastActiveAt < cutoff) > 0) this.scheduleBroadcast();
    }, 30_000);
  }

  /** Last save before the window or the OS session goes away. */
  flushAndSave(): void {
    this.shuttingDown = true;
    if (this.metadataPersistTimer) {
      clearTimeout(this.metadataPersistTimer);
      this.metadataPersistTimer = null;
    }
    this.storage.saveStateImmediate(this.toPersistedState());
    this.history.saveImmediate();
    this.faviconStore.saveImmediate();
    this.passwordStore.flushBackup();
  }

  dispose(): void {
    this.shuttingDown = true;
    this.suggestionAbort?.abort();
    if (this.hibernationTimer) {
      clearInterval(this.hibernationTimer);
      this.hibernationTimer = null;
    }
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.metadataPersistTimer) {
      clearTimeout(this.metadataPersistTimer);
      this.metadataPersistTimer = null;
    }
    this.storage.saveStateImmediate(this.toPersistedState());
    this.storage.dispose();
    this.history.dispose();
    this.faviconStore.dispose();
    this.passwordStore.dispose();
    this.totpVerifiedUntil.clear();
    void this.secretClipboard.clear(); // best effort: the app may be gone before it finishes
    this.sessionPolicy.dispose();
    this.viewManager.destroyAll();
    this.ephemeralZoomFactors.clear();
    for (const ws of this.workspaces) {
      if (ws.ephemeral) {
        const ses = session.fromPartition(this.getWorkspacePartition(ws));
        void ses.clearStorageData().catch(() => {});
        void ses.clearCache().catch(() => {});
      }
    }
  }
}
