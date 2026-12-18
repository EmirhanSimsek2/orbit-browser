import {
  BaseWindow,
  nativeImage,
  session,
  WebContentsView,
  type Input,
  type NavigationEntry,
} from 'electron';
import type {
  AuthPromptRequest,
  FindResultState,
  Tab,
  TabErrorState,
  ViewportBounds,
} from '../shared/types';
import { SessionPolicy } from './sessionPolicy';
import { showWebPageContextMenu } from './menuFactory';
import { extractHostname, isAllowedExternalScheme, sanitizePageUrl } from './urlUtils';
import { formatAuthPopupWindowTitle, isTrustedAuthPopupUrl } from './tabPolicy';
import { encodeFaviconBufferWithNativeImage, FaviconCache } from './faviconService';

export interface SavedTabHistory {
  entries: NavigationEntry[];
  index: number;
}

export type TabPersistMode = 'none' | 'normal' | 'lazy' | 'flush-lazy';

export interface ViewManagerCallbacks {
  getTab: (tabId: string) => Tab | undefined;
  getTabPartition: (tabId: string) => string;
  getSiteZoom: (hostname: string, tabId: string) => number;
  onKeyboardInput: (input: Input) => boolean;
  onTabFocused: (tabId: string) => void;
  onOpenPageUrlInTab: (sourceTabId: string, url: string, activate: boolean) => void;
  onTabRuntimeChanged: (tabId: string, persist: TabPersistMode) => void;
  onPageVisited: (tabId: string, url: string, title?: string, favicon?: string) => void;
  onPageMetaUpdated: (tabId: string, url: string, patch: { title?: string; favicon?: string }) => void;
  onTabError: (tabId: string, error: TabErrorState | null) => void;
  onFindResult: (result: FindResultState) => void;
  onFullscreenChanged: (fullscreen: boolean) => void;
  onAuthRequired: (req: AuthPromptRequest) => void;
  onAuthCancelled: (requestId: string) => void;
  onToast: (message: string) => void;
}

export class ViewManager {
  private window: BaseWindow;
  private sessionPolicy: SessionPolicy;
  private callbacks: ViewManagerCallbacks;

  private views = new Map<string, WebContentsView>();
  private savedHistories = new Map<string, SavedTabHistory>();
  private faviconCache = new FaviconCache();
  private attachedViewIds = new Set<string>();
  private viewportBounds: ViewportBounds = { x: 266, y: 32, width: 1000, height: 780 };
  private activeSplit: { leftId: string; rightId: string; ratio: number } | null = null;
  private overlayOpen = false;
  private fullscreenTabId: string | null = null;
  private pendingAuth = new Map<
    string,
    { tabId: string; callback: (username?: string, password?: string) => void }
  >();

  constructor(
    window: BaseWindow,
    sessionPolicy: SessionPolicy,
    callbacks: ViewManagerCallbacks
  ) {
    this.window = window;
    this.sessionPolicy = sessionPolicy;
    this.callbacks = callbacks;

    this.window.on('resize', () => {
      if (this.fullscreenTabId) {
        this.applyBoundsToAttached();
      }
    });
  }

  getAwakeCount(): number {
    return this.views.size;
  }

  hasView(tabId: string): boolean {
    return this.views.has(tabId);
  }

  clearPartitionFaviconCache(partition: string): void {
    this.faviconCache.clearPartition(partition);
  }

  isHtmlFullscreen(): boolean {
    return this.fullscreenTabId !== null;
  }

  private enterFullscreenForTab(tabId: string): void {
    this.fullscreenTabId = tabId;
    if (!this.window.isDestroyed() && !this.window.isFullScreen()) {
      this.window.setFullScreen(true);
    }
    this.callbacks.onFullscreenChanged(true);
    this.applyBoundsToAttached();
  }

  private exitFullscreenIfNeeded(onlyForTabId?: string): void {
    if (!this.fullscreenTabId) return;
    if (onlyForTabId && this.fullscreenTabId !== onlyForTabId) return;
    const prevTabId = this.fullscreenTabId;
    this.fullscreenTabId = null;

    // Ensure background page exits DOM fullscreen if we switched away (e.g. Ctrl+Tab)
    const prevView = this.views.get(prevTabId);
    if (prevView && !prevView.webContents.isDestroyed()) {
      prevView.webContents
        .executeJavaScript('if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); }')
        .catch(() => {});
    }

    // Always exit OS fullscreen cleanly (Electron may enter OS fullscreen before our event runs)
    if (!this.window.isDestroyed() && this.window.isFullScreen()) {
      this.window.setFullScreen(false);
    }

    this.callbacks.onFullscreenChanged(false);
    this.applyBoundsToAttached();
  }

  isTabProtectedFromSleep(tabId: string): boolean {
    const view = this.views.get(tabId);
    if (!view || view.webContents.isDestroyed()) return false;
    if (view.webContents.isCurrentlyAudible()) return true;
    if (this.sessionPolicy.hasActiveMediaPermission(view.webContents.id)) return true;
    return false;
  }

  getView(tabId: string): WebContentsView | undefined {
    const v = this.views.get(tabId);
    if (!v || v.webContents.isDestroyed()) return undefined;
    return v;
  }

  setViewportBounds(bounds: ViewportBounds): void {
    this.viewportBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    };
    this.applyBoundsToAttached();
  }

  setOverlayOpen(open: boolean): void {
    if (this.overlayOpen === open) return;
    this.overlayOpen = open;
    if (open) {
      this.detachAll();
    }
  }

  isOverlayOpen(): boolean {
    return this.overlayOpen;
  }

  private applyBoundsToAttached(): void {
    if (this.overlayOpen) return;
    if (this.fullscreenTabId) {
      const content = this.window.getContentBounds();
      const view = this.views.get(this.fullscreenTabId);
      if (view && !view.webContents.isDestroyed() && content.width > 0 && content.height > 0) {
        view.setBounds({ x: 0, y: 0, width: content.width, height: content.height });
      }
      return;
    }

    const b = this.viewportBounds;
    if (b.width <= 0 || b.height <= 0) return;

    if (this.activeSplit) {
      const gap = 8;
      const ratio = Math.min(0.75, Math.max(0.25, this.activeSplit.ratio));
      const leftW = Math.max(120, Math.round((b.width - gap) * ratio));
      const rightX = b.x + leftW + gap;
      const rightW = Math.max(120, b.width - leftW - gap);

      const leftView = this.attachedViewIds.has(this.activeSplit.leftId)
        ? this.views.get(this.activeSplit.leftId)
        : undefined;
      if (leftView && !leftView.webContents.isDestroyed()) {
        leftView.setBounds({ x: b.x, y: b.y, width: leftW, height: b.height });
      }

      const rightView = this.attachedViewIds.has(this.activeSplit.rightId)
        ? this.views.get(this.activeSplit.rightId)
        : undefined;
      if (rightView && !rightView.webContents.isDestroyed()) {
        rightView.setBounds({ x: rightX, y: b.y, width: rightW, height: b.height });
      }
      return;
    }

    for (const tabId of this.attachedViewIds) {
      const view = this.views.get(tabId);
      if (view && !view.webContents.isDestroyed()) {
        view.setBounds(b);
      }
    }
  }

  detachAll(): void {
    for (const tabId of this.attachedViewIds) {
      const view = this.views.get(tabId);
      if (view) {
        try {
          this.window.contentView.removeChildView(view);
        } catch {
          // ignore
        }
      }
    }
    this.attachedViewIds.clear();
  }

  private isTabRenderable(tab: Tab | null): tab is Tab {
    return Boolean(tab && tab.url && !tab.explicitlySlept && !tab.error);
  }

  private syncAttachedSet(desiredIds: string[]): void {
    const desired = new Set(desiredIds);
    // Remove views no longer visible
    for (const tabId of Array.from(this.attachedViewIds)) {
      if (!desired.has(tabId)) {
        const view = this.views.get(tabId);
        if (view) {
          try {
            this.window.contentView.removeChildView(view);
          } catch {
            // ignore
          }
        }
        this.attachedViewIds.delete(tabId);
      }
    }
    // Add newly visible views
    for (const tabId of desiredIds) {
      if (!this.attachedViewIds.has(tabId)) {
        const view = this.views.get(tabId);
        if (view) {
          this.window.contentView.addChildView(view);
          this.attachedViewIds.add(tabId);
        }
      }
    }
  }

  showLayout(
    activeTab: Tab | null,
    split: { left: Tab; right: Tab; ratio: number } | null
  ): void {
    const visibleIds = split ? [split.left.id, split.right.id] : activeTab ? [activeTab.id] : [];
    if (this.fullscreenTabId && (!visibleIds.includes(this.fullscreenTabId) || this.overlayOpen)) {
      this.exitFullscreenIfNeeded();
    }

    if (this.overlayOpen) {
      this.activeSplit = split
        ? { leftId: split.left.id, rightId: split.right.id, ratio: split.ratio }
        : null;
      this.detachAll();
      return;
    }

    if (this.fullscreenTabId) {
      const fsTab = this.callbacks.getTab(this.fullscreenTabId) ?? null;
      if (this.isTabRenderable(fsTab)) {
        this.ensureViewForTab(fsTab);
        this.syncAttachedSet([fsTab.id]);
        this.applyBoundsToAttached();
        return;
      }
    }

    if (split) {
      this.activeSplit = { leftId: split.left.id, rightId: split.right.id, ratio: split.ratio };
      const desired: string[] = [];
      if (this.isTabRenderable(split.left)) {
        this.ensureViewForTab(split.left);
        desired.push(split.left.id);
      }
      if (this.isTabRenderable(split.right)) {
        this.ensureViewForTab(split.right);
        desired.push(split.right.id);
      }
      this.syncAttachedSet(desired);
      this.applyBoundsToAttached();
      return;
    }

    this.activeSplit = null;
    if (!this.isTabRenderable(activeTab)) {
      this.detachAll();
      return;
    }

    this.ensureViewForTab(activeTab);
    this.syncAttachedSet([activeTab.id]);
    this.applyBoundsToAttached();
  }

  /** Save back/forward history before destroying view so hibernation preserves history! */
  sleepView(tabId: string): void {
    const view = this.views.get(tabId);
    if (view && !view.webContents.isDestroyed()) {
      try {
        const entries = view.webContents.navigationHistory.getAllEntries();
        const index = view.webContents.navigationHistory.getActiveIndex();
        if (entries.length > 0 && index >= 0) {
          this.savedHistories.set(tabId, { entries, index });
        }
      } catch {
        // ignore
      }
    }
    this.destroyView(tabId, false);
  }

  resolveAuthRequest(
    requestId: string,
    credentials: { username: string; password: string } | null
  ): void {
    const entry = this.pendingAuth.get(requestId);
    if (!entry) return;
    this.pendingAuth.delete(requestId);
    try {
      if (credentials) {
        entry.callback(credentials.username, credentials.password);
      } else {
        entry.callback();
      }
    } catch {
      // ignore if webContents destroyed
    }
  }

  private cancelPendingAuthForTab(tabId: string): void {
    for (const [reqId, entry] of Array.from(this.pendingAuth.entries())) {
      if (entry.tabId === tabId) {
        this.pendingAuth.delete(reqId);
        this.callbacks.onAuthCancelled(reqId);
        try {
          entry.callback();
        } catch {
          // ignore
        }
      }
    }
  }

  destroyView(tabId: string, clearSavedHistory = true): void {
    this.cancelPendingAuthForTab(tabId);
    this.exitFullscreenIfNeeded(tabId);
    if (clearSavedHistory) {
      this.savedHistories.delete(tabId);
    }
    if (this.attachedViewIds.has(tabId)) {
      const attached = this.views.get(tabId);
      if (attached) {
        try {
          this.window.contentView.removeChildView(attached);
        } catch {
          // ignore
        }
      }
      this.attachedViewIds.delete(tabId);
    }
    const view = this.views.get(tabId);
    if (view) {
      this.views.delete(tabId);
      try {
        if (!view.webContents.isDestroyed()) {
          this.sessionPolicy.clearWebContentsTracking(view.webContents.id);
          view.webContents.close();
        }
      } catch {
        // ignore
      }
    }
  }

  destroyAll(): void {
    for (const [reqId, entry] of this.pendingAuth) {
      this.callbacks.onAuthCancelled(reqId);
      try {
        entry.callback();
      } catch {
        // ignore
      }
    }
    this.pendingAuth.clear();
    this.exitFullscreenIfNeeded();
    this.detachAll();
    for (const [, view] of this.views) {
      try {
        if (!view.webContents.isDestroyed()) {
          this.sessionPolicy.clearWebContentsTracking(view.webContents.id);
          view.webContents.close();
        }
      } catch {
        // ignore
      }
    }
    this.views.clear();
    this.savedHistories.clear();
  }

  ensureViewForTab(tab: Tab, loadCurrentUrl = true): WebContentsView {
    const existing = this.views.get(tab.id);
    if (existing && !existing.webContents.isDestroyed()) {
      return existing;
    }

    const partition = this.callbacks.getTabPartition(tab.id);
    this.sessionPolicy.ensurePartitionConfigured(partition);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        plugins: true,
      },
    });

    view.setBackgroundColor('#0f0f0f');
    const wc = view.webContents;
    wc.setAudioMuted(tab.muted);

    wc.on('before-input-event', (event, input) => {
      if (this.callbacks.onKeyboardInput(input)) {
        event.preventDefault();
      }
    });

    // Clicking inside a Split View pane automatically focuses that tab in the browser chrome
    wc.on('focus', () => {
      this.callbacks.onTabFocused(tab.id);
    });

    // Strict popup & protocol policy
    wc.setWindowOpenHandler(({ url, disposition }) => {
      if (!url || url === 'about:blank') {
        return { action: 'deny' };
      }

      // Safe OS external protocol handoff (always prompts user with target URL, never remembered)
      if (isAllowedExternalScheme(url)) {
        const origin = (!wc.isDestroyed() ? extractHostname(wc.getURL()) : null) || 'Bu sayfa';
        void this.sessionPolicy.openExternalWithPrompt(origin, url);
        return { action: 'deny' };
      }

      // Block non-http(s) protocols from pages (e.g. file://, javascript:)
      const safeUrl = sanitizePageUrl(url);
      if (!safeUrl) {
        return { action: 'deny' };
      }

      // Allow genuine OAuth/Sign-in popups in isolated partition
      if (isTrustedAuthPopupUrl(safeUrl, disposition)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 560,
            height: 700,
            autoHideMenuBar: true,
            webPreferences: {
              partition,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
            },
          },
        };
      }

      const activate = disposition !== 'background-tab';
      this.callbacks.onOpenPageUrlInTab(tab.id, safeUrl, activate);
      return { action: 'deny' };
    });

    // Harden spawned OAuth popup windows too (always display real origin in title bar)
    wc.on('did-create-window', (childWin, details) => {
      childWin.setMenuBarVisibility(false);
      const syncPopupTitle = (explicitUrl?: string, explicitTitle?: string) => {
        if (childWin.isDestroyed()) return;
        const navUrl = explicitUrl || childWin.webContents.getURL() || details.url || '';
        const title = explicitTitle ?? childWin.webContents.getTitle();
        childWin.setTitle(formatAuthPopupWindowTitle(navUrl, title));
      };
      syncPopupTitle(details.url, '');
      childWin.on('page-title-updated', (event, title) => {
        event.preventDefault();
        syncPopupTitle(undefined, title);
      });
      childWin.webContents.on('did-navigate', (_e, navUrl) => syncPopupTitle(navUrl));
      childWin.webContents.on('did-navigate-in-page', (_e, navUrl) => syncPopupTitle(navUrl));
      childWin.webContents.on('did-redirect-navigation', (_e, navUrl) => syncPopupTitle(navUrl));
      childWin.webContents.setWindowOpenHandler(({ url }) => {
        if (isAllowedExternalScheme(url)) {
          const origin =
            (!childWin.isDestroyed() ? extractHostname(childWin.webContents.getURL()) : null) ||
            'Bu sayfa';
          void this.sessionPolicy.openExternalWithPrompt(origin, url);
          return { action: 'deny' };
        }
        const safeUrl = sanitizePageUrl(url);
        if (safeUrl) {
          this.callbacks.onOpenPageUrlInTab(tab.id, safeUrl, true);
        }
        return { action: 'deny' };
      });
      childWin.webContents.on('will-navigate', (event, navUrl) => {
        if (isAllowedExternalScheme(navUrl)) {
          event.preventDefault();
          const origin =
            (!childWin.isDestroyed() ? extractHostname(childWin.webContents.getURL()) : null) ||
            'Bu sayfa';
          void this.sessionPolicy.openExternalWithPrompt(origin, navUrl);
          return;
        }
        if (/^file:\/\//i.test(navUrl)) {
          event.preventDefault();
          this.callbacks.onToast('Web sayfalarının yerel dosyalara yönlendirmesi engellendi.');
        }
      });
    });

    // Prevent web pages from navigating themselves to file://
    wc.on('will-navigate', (event, navUrl) => {
      if (isAllowedExternalScheme(navUrl)) {
        event.preventDefault();
        const origin = (!wc.isDestroyed() ? extractHostname(wc.getURL()) : null) || 'Bu sayfa';
        void this.sessionPolicy.openExternalWithPrompt(origin, navUrl);
        return;
      }
      if (/^file:\/\//i.test(navUrl)) {
        event.preventDefault();
        this.callbacks.onToast('Web sayfalarının yerel dosyalara yönlendirmesi engellendi.');
      }
    });

    const syncNavFlags = (persist: TabPersistMode) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current || wc.isDestroyed()) return;
      current.canGoBack = wc.navigationHistory.canGoBack();
      current.canGoForward = wc.navigationHistory.canGoForward();
      const wcUrl = wc.getURL();
      if (wcUrl && wcUrl !== 'about:blank') {
        current.url = wcUrl;
        const host = extractHostname(wcUrl);
        if (host) {
          const z = this.callbacks.getSiteZoom(host, tab.id);
          current.zoomFactor = z;
          if (Math.abs(wc.getZoomFactor() - z) >= 0.01) {
            wc.setZoomFactor(z);
          }
        }
      }
      this.callbacks.onTabRuntimeChanged(tab.id, persist);
    };

    wc.on('did-start-loading', () => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.loading = true;
      this.callbacks.onTabRuntimeChanged(tab.id, 'none');
    });

    wc.on('did-stop-loading', () => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.loading = false;
      syncNavFlags('flush-lazy');
    });

    // Inject cosmetic adblock CSS on DOM ready
    wc.on('dom-ready', () => {
      if (wc.isDestroyed()) return;
      const url = wc.getURL();
      if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return;
      const css = this.sessionPolicy.getCosmeticCssForPage(url);
      if (css) {
        void wc.insertCSS(css).catch(() => {});
      }
    });

    wc.on('page-title-updated', (_e, title) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      const next = title || current.url || 'Yeni Sekme';
      if (current.title !== next) {
        current.title = next;
        if (current.url) {
          this.callbacks.onPageMetaUpdated(tab.id, current.url, { title: next });
        }
        this.callbacks.onTabRuntimeChanged(tab.id, 'lazy');
      }
    });

    wc.on('page-favicon-updated', (_e, favicons) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current || !favicons.length) return;
      const expectedHost = current.url ? extractHostname(current.url) : null;
      const tabPartition = this.callbacks.getTabPartition(tab.id);
      const tabSes = session.fromPartition(tabPartition);
      void this.faviconCache
        .resolveFavicon(
          tabPartition,
          favicons,
          (url, signal) => tabSes.fetch(url, { signal, credentials: 'same-origin' }),
          (buf) => encodeFaviconBufferWithNativeImage(buf, (b) => nativeImage.createFromBuffer(b))
        )
        .then((dataUrl) => {
          const latest = this.callbacks.getTab(tab.id);
          if (!latest || !dataUrl) return;
          if (expectedHost) {
            const latestHost = latest.url ? extractHostname(latest.url) : null;
            if (latestHost !== expectedHost) return;
          }
          if (latest.favicon !== dataUrl) {
            latest.favicon = dataUrl;
            if (latest.url) {
              this.callbacks.onPageMetaUpdated(tab.id, latest.url, { favicon: dataUrl });
            }
            this.callbacks.onTabRuntimeChanged(tab.id, 'none');
          }
        });
    });

    wc.on('did-navigate', (_e, url) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      this.sessionPolicy.clearWebContentsTracking(wc.id);
      current.url = url;
      this.callbacks.onPageVisited(tab.id, url, current.title, current.favicon);
      if (current.error) {
        this.callbacks.onTabError(tab.id, null);
      }
      syncNavFlags('normal');
    });

    wc.on('did-navigate-in-page', (_e, url) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.url = url;
      this.callbacks.onPageVisited(tab.id, url, current.title, current.favicon);
      syncNavFlags('normal');
    });

    wc.on('media-started-playing', () => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.audible = true;
      this.callbacks.onTabRuntimeChanged(tab.id, 'none');
    });

    wc.on('media-paused', () => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.audible = false;
      this.callbacks.onTabRuntimeChanged(tab.id, 'none');
    });

    // HTML5 Fullscreen video support (YouTube, Vimeo, etc.)
    wc.on('enter-html-full-screen', () => {
      this.enterFullscreenForTab(tab.id);
    });

    wc.on('leave-html-full-screen', () => {
      this.exitFullscreenIfNeeded(tab.id);
    });

    // Find in page results
    wc.on('found-in-page', (_e, result) => {
      this.callbacks.onFindResult({
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        finalUpdate: result.finalUpdate,
      });
    });

    // Load errors (offline, DNS, cert failure, etc.)
    wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // Ignore ERR_ABORTED (-3)
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.loading = false;
      this.callbacks.onTabError(tab.id, {
        kind: 'load-failed',
        code: errorCode,
        description: errorDescription || 'Sayfa yüklenemedi',
        url: validatedURL || current.url,
      });
    });

    // Renderer crash recovery
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      this.destroyView(tab.id, false);
      current.loading = false;
      current.sleeping = true;
      this.callbacks.onTabError(tab.id, {
        kind: 'crashed',
        description: `Sekme işlemi beklenmedik şekilde sonlandı (${details.reason}).`,
        url: current.url,
      });
    });

    // HTTP Basic / Digest / Proxy authentication prompt
    wc.on('login', (event, details, authInfo, callback) => {
      event.preventDefault();
      const requestId = `auth-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      this.pendingAuth.set(requestId, { tabId: tab.id, callback });
      this.callbacks.onAuthRequired({
        requestId,
        host: authInfo.host,
        port: authInfo.port,
        realm: authInfo.realm || '',
        scheme: authInfo.scheme || 'basic',
        isProxy: Boolean(authInfo.isProxy),
        url: details.url,
      });
    });

    // Full editing + spellcheck + image + link context menu
    wc.on('context-menu', (_e, params) => {
      showWebPageContextMenu(
        wc,
        params,
        (url, activate) => {
          this.callbacks.onOpenPageUrlInTab(tab.id, url, activate);
        },
        (extUrl) => {
          const origin = (!wc.isDestroyed() ? extractHostname(wc.getURL()) : null) || 'Bu sayfa';
          void this.sessionPolicy.openExternalWithPrompt(origin, extUrl);
        }
      );
    });

    this.views.set(tab.id, view);
    tab.sleeping = false;
    tab.explicitlySlept = false;

    if (loadCurrentUrl && tab.url) {
      const savedHist = this.savedHistories.get(tab.id);
      if (savedHist && savedHist.entries.length > 0) {
        this.savedHistories.delete(tab.id);
        wc.navigationHistory
          .restore({
            entries: savedHist.entries,
            index: savedHist.index,
          })
          .catch(() => {
            wc.loadURL(tab.url).catch(() => {});
          });
      } else {
        wc.loadURL(tab.url).catch((err) => {
          if ((err as { code?: string })?.code !== 'ERR_ABORTED') {
            console.warn('[ViewManager] loadURL error:', err?.message || err);
          }
        });
      }
    }

    return view;
  }

  loadUrlInTab(tab: Tab, url: string): void {
    tab.error = null;
    tab.explicitlySlept = false;
    // Clear any saved sleeping history so explicit navigation loads the NEW URL instead of restoring the old page!
    this.savedHistories.delete(tab.id);
    const hadView = this.hasView(tab.id);
    const view = this.ensureViewForTab(tab, !hadView);
    if (hadView) {
      view.webContents.loadURL(url).catch((err) => {
        if ((err as { code?: string })?.code !== 'ERR_ABORTED') {
          console.warn('[ViewManager] navigate failed:', err?.message || err);
        }
      });
    }
  }

  findInPage(tabId: string, text: string, forward = true, findNext = false): void {
    const view = this.getView(tabId);
    if (!view) return;
    if (!text) {
      view.webContents.stopFindInPage('clearSelection');
      this.callbacks.onFindResult({ activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
      return;
    }
    view.webContents.findInPage(text, { forward, findNext });
  }

  stopFindInPage(tabId: string): void {
    const view = this.getView(tabId);
    if (!view) return;
    view.webContents.stopFindInPage('clearSelection');
  }

  async captureTabPage(tabId: string): Promise<string | null> {
    const view = this.getView(tabId);
    if (!view) return null;
    try {
      const img = await view.webContents.capturePage();
      if (img.isEmpty()) return null;
      return `data:image/jpeg;base64,${img.toJPEG(72).toString('base64')}`;
    } catch {
      return null;
    }
  }
}
