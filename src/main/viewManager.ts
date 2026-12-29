import {
  BaseWindow,
  dialog,
  nativeImage,
  net,
  session,
  WebContentsView,
  type Input,
  type LoadURLOptions,
  type NavigationEntry,
  type PostBody,
  type Referrer,
  type WebContents,
  type WindowOpenHandlerResponse,
} from 'electron';
import path from 'node:path';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type {
  AuthPromptRequest,
  FindResultState,
  PasswordAccountOption,
  Tab,
  TabErrorState,
  UiLanguage,
  ViewportBounds,
} from '../shared/types';
import { MAX_SPLIT_RATIO, MIN_SPLIT_RATIO } from '../shared/splitView';
import { PAGE_IPC } from '../shared/ipc';
import { isFiniteNumber, isTopFrameOf } from './ipcSecurity';
import { SessionPolicy } from './sessionPolicy';
import { showWebPageContextMenu } from './menuFactory';
import {
  extractHostname,
  isAllowedExternalScheme,
  sanitizePageUrl,
  stripUrlCredentials,
} from './urlUtils';
import {
  formatAuthPopupWindowTitle,
  isTrustedAuthPopupUrl,
  SlidingWindowLimiter,
} from './tabPolicy';
import {
  createFaviconFetcher,
  encodeFaviconBufferWithNativeImage,
  FaviconCache,
  isFaviconUrlAllowed,
} from './faviconService';

export interface SavedTabHistory {
  entries: NavigationEntry[];
  index: number;
}

/** What a page sends along when it opens an address in a new tab. */
export type PageRequest = Pick<LoadURLOptions, 'httpReferrer' | 'postData' | 'extraHeaders'>;

export type TabPersistMode = 'none' | 'normal' | 'lazy' | 'flush-lazy';

export interface ViewManagerCallbacks {
  getTab: (tabId: string) => Tab | undefined;
  getTabPartition: (tabId: string) => string;
  getSiteZoom: (hostname: string, tabId: string) => number;
  onZoomChanged: (tabId: string, direction: 'in' | 'out') => void;
  onAttachedViewsChanged: (hasAttachedViews: boolean) => void;
  onKeyboardInput: (input: Input) => boolean;
  onTabFocused: (tabId: string) => void;
  onOpenPageUrlInTab: (sourceTabId: string, url: string, activate: boolean, request?: PageRequest) => void;
  onTabRuntimeChanged: (tabId: string, persist: TabPersistMode) => void;
  onPageVisited: (tabId: string, url: string, title?: string, favicon?: string) => void;
  onPageMetaUpdated: (tabId: string, url: string, patch: { title?: string; favicon?: string }) => void;
  onTabError: (tabId: string, error: TabErrorState | null) => void;
  onFindResult: (result: FindResultState) => void;
  onFullscreenChanged: (fullscreen: boolean) => void;
  /** The "who is in fullscreen" line appeared or its time is over (see getFullscreenHintHost). */
  onFullscreenHintChanged: () => void;
  /** The tab's session is being cleared: a page loaded now would write its data back. */
  isSessionClearing: (tabId: string) => boolean;
  onAuthRequired: (req: AuthPromptRequest) => void;
  onAuthCancelled: (requestId: string) => void;
  onToast: (message: string) => void;
  getLanguage?: () => UiLanguage;
  /** Ask the user whether to leave a page that has unsaved changes (true = leave). */
  confirmLeavePage: (tabId: string) => boolean;
  /** The page's WebContents is gone (close confirmed by the user, or window.close()). */
  onPageClosed: (tabId: string) => void;
  /** Known favicon for this URL inside the tab's own container, if any. */
  getStoredFavicon: (tabId: string, url: string) => string | undefined;
  /** A page was created and has not loaded anything yet. */
  onPageCreated: (tabId: string, wc: WebContents) => void;
  /** An OAuth/sign-in popup window was created by a tab. */
  onPopupCreated?: (popupId: string, ownerTabId: string, wc: WebContents) => void;
  /** Saved logins for the site now open in the tab or popup. */
  getSavedAccounts: (tabId: string) => PasswordAccountOption[];
  onFillAccount: (tabId: string, entryId: string) => void;
  onGeneratePassword?: (tabId: string) => void;
}

const MAX_PAGE_OPENED_TABS = 6;
const PAGE_OPENED_TABS_WINDOW_MS = 3000;
/** Chromium desktop pinch-to-zoom scale range (1x–4x); Electron defaults to (1, 1) (disabled). */
export const VISUAL_ZOOM_MIN = 1;
export const VISUAL_ZOOM_MAX = 4;
/** A hung page must never keep its tab open forever. */
const CLOSE_TIMEOUT_MS = 3000;
/** A page that just went fullscreen leaves this strip to the shell, which names the site there. */
const FULLSCREEN_HINT_HEIGHT = 36;
const FULLSCREEN_HINT_MS = 4000;
/** Longest time an opening overlay leaves the page attached so that its screenshot can finish. */
const CAPTURE_WAIT_MS = 250;
/** The realm is free text chosen by the server: too short to imitate a whole message. */
const MAX_AUTH_REALM_LENGTH = 80;
/** Stop a hostile page from flooding the shell with 401 subresource prompts. */
const MAX_PENDING_AUTH_PER_TAB = 5;
/** Matches the shell until the first page arrives, so that a new tab does not flash. */
const EMPTY_VIEW_COLOR = '#0f0f0f';
/** Shows through pages that set no background; they expect the white canvas every browser gives them. */
const PAGE_BASE_COLOR = '#ffffff';
const SAFE_INTERNAL_NAV_RE = /^(about:blank|chrome-error:)/i;
const DANGEROUS_SUBFRAME_NAV_RE = /^(file|javascript|vbscript|view-source):/i;

/** A file or document that a web page made itself, e.g. a PDF or an export opened in the same tab. */
function isWebBlobUrl(url: string): boolean {
  try {
    const { protocol, origin } = new URL(url);
    return protocol === 'blob:' && /^https?:/.test(origin); // the origin of the page that made it
  } catch {
    return false;
  }
}

function allowPopup(
  partition: string,
  width: number,
  height: number,
  withPagePreload = false
): WindowOpenHandlerResponse {
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      width,
      height,
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        ...(withPagePreload ? { preload: path.join(__dirname, '../preload/page.js') } : {}),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    },
  };
}

/** Null when the form sends files: a page must not make main read a file from its path. */
function toPageRequest(referrer?: Referrer, body?: PostBody): PageRequest | undefined | null {
  if (body && !body.data.every((part) => part.type === 'rawData')) return null;
  if (!body && !referrer?.url) return undefined;
  return {
    ...(referrer?.url ? { httpReferrer: referrer } : {}),
    ...(body
      ? {
          postData: body.data,
          extraHeaders: `content-type: ${body.contentType}${body.boundary ? `; boundary=${body.boundary}` : ''}`,
        }
      : {}),
  };
}

/** AltGr characters (@, €, …) arrive with Ctrl and Alt set. */
function isTypedCharacter(input: Input): boolean {
  return input.type === 'keyDown' && input.key.length === 1 && !input.meta && input.control === input.alt;
}

/** `webContents` is undefined once a view's contents are destroyed (e.g. window.close()). */
function isLive(view: WebContentsView | undefined): view is WebContentsView {
  return Boolean(view?.webContents && !view.webContents.isDestroyed());
}

export class ViewManager {
  private window: BaseWindow;
  private sessionPolicy: SessionPolicy;
  private callbacks: ViewManagerCallbacks;

  private views = new Map<string, WebContentsView>();
  private viewPartitions = new WeakMap<WebContentsView, string>();
  /** Serializes visual-zoom resets per WebContents so rapid Ctrl+0 calls never leave limits at (1, 1). */
  private visualZoomResetChains = new WeakMap<WebContents, Promise<void>>();
  /** Pages told to close whose unload handlers may still run, by partition. */
  private closingPages = new Map<string, Set<WebContents>>();
  private savedHistories = new Map<string, SavedTabHistory>();
  /** Open popup windows by the tab that opened them; they close with its page. */
  private popupCounts = new Map<string, number>();
  private popupSeq = 0;
  /** Tabs whose open page holds text the user typed; going to sleep would lose it. */
  private editedTabs = new Set<string>();
  private faviconCache = new FaviconCache();
  private attachedViewIds = new Set<string>();
  private lastHasAttachedViews = false;
  private viewportBounds: ViewportBounds = { x: 266, y: 32, width: 1000, height: 780 };
  private activeSplit: { leftId: string; rightId: string; ratio: number } | null = null;
  private overlayOpen = false;
  /** The page screenshot being taken; it needs the view attached. */
  private pendingCapture: Promise<unknown> | null = null;
  private detachTimer: NodeJS.Timeout | null = null;
  private pendingCloses = new Map<string, NodeJS.Timeout>();
  private pageOpenLimiter = new SlidingWindowLimiter(
    MAX_PAGE_OPENED_TABS,
    PAGE_OPENED_TABS_WINDOW_MS
  );
  private fullscreenTabId: string | null = null;
  private fullscreenHintTimer: NodeJS.Timeout | null = null;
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

  /** Site to name while a page has just entered fullscreen, else null. */
  getFullscreenHintHost(): string | null {
    if (!this.fullscreenTabId || !this.fullscreenHintTimer) return null;
    const url = this.getView(this.fullscreenTabId)?.webContents.getURL();
    return (url && extractHostname(url)) || 'Bu sayfa';
  }

  private startFullscreenHint(): void {
    this.stopFullscreenHint();
    this.fullscreenHintTimer = setTimeout(() => {
      this.fullscreenHintTimer = null;
      this.applyBoundsToAttached();
      this.callbacks.onFullscreenHintChanged();
    }, FULLSCREEN_HINT_MS);
  }

  private stopFullscreenHint(): void {
    if (this.fullscreenHintTimer) clearTimeout(this.fullscreenHintTimer);
    this.fullscreenHintTimer = null;
  }

  private enterFullscreenForTab(tabId: string): void {
    if (this.overlayOpen) {
      // The page asked just before the overlay opened: undo it, or an unseen page would own the screen
      this.fullscreenTabId = tabId;
      this.exitFullscreenIfNeeded();
      return;
    }
    if (this.fullscreenTabId !== tabId) this.startFullscreenHint();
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
    this.stopFullscreenHint();

    // Ensure background page exits DOM fullscreen if we switched away (e.g. Ctrl+Tab)
    const prevView = this.views.get(prevTabId);
    if (isLive(prevView)) {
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
    if (!isLive(view)) return false;
    if (view.webContents.isCurrentlyAudible()) return true;
    if (this.sessionPolicy.hasActiveMediaPermission(view.webContents.id)) return true;
    return this.popupCounts.has(tabId) || this.hasUnsavedInput(tabId);
  }

  isPageInView(webContentsId: number): boolean {
    if (this.overlayOpen) return false;
    return Array.from(this.attachedViewIds).some((id) => this.getView(id)?.webContents.id === webContentsId);
  }

  hasAttachedViews(): boolean {
    return this.attachedViewIds.size > 0;
  }

  private notifyAttachedViewsChanged(): void {
    const has = this.attachedViewIds.size > 0;
    if (has === this.lastHasAttachedViews) return;
    this.lastHasAttachedViews = has;
    this.callbacks.onAttachedViewsChanged(has);
  }

  hasUnsavedInput(tabId: string): boolean {
    return this.editedTabs.has(tabId) && this.getView(tabId) !== undefined;
  }

  getView(tabId: string): WebContentsView | undefined {
    const v = this.views.get(tabId);
    return isLive(v) ? v : undefined;
  }

  /** Clamps visual pinch scale back to 1x, then immediately restores the pinch-zoom range. */
  resetVisualZoom(tabId: string): void {
    const wc = this.getView(tabId)?.webContents;
    if (!wc || wc.isDestroyed()) return;
    const prev = this.visualZoomResetChains.get(wc) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        if (wc.isDestroyed()) return;
        await wc.setVisualZoomLevelLimits(1, 1);
        if (!wc.isDestroyed()) {
          await wc.setVisualZoomLevelLimits(VISUAL_ZOOM_MIN, VISUAL_ZOOM_MAX);
        }
      })
      .catch(() => {});
    this.visualZoomResetChains.set(wc, next);
  }

  setViewportBounds(bounds: ViewportBounds): void {
    // Math.max() keeps NaN, and native bounds must never get it
    if (![bounds?.x, bounds?.y, bounds?.width, bounds?.height].every(isFiniteNumber)) return;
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
    this.overlayOpen = open; // from here on shortcuts are swallowed and no view is attached
    this.cancelDeferredDetach();
    if (!open) return;
    if (this.fullscreenTabId) {
      this.exitFullscreenIfNeeded();
      this.detachAll();
    } else if (this.pendingCapture) {
      this.detachAfterCapture(this.pendingCapture);
    } else {
      this.detachAll();
    }
  }

  private detachAfterCapture(capture: Promise<unknown>): void {
    const timer = setTimeout(() => {
      this.detachTimer = null;
      this.detachAll();
    }, CAPTURE_WAIT_MS);
    this.detachTimer = timer;
    void capture.then(() => {
      if (this.detachTimer !== timer) return; // timed out, or the overlay has closed since
      this.cancelDeferredDetach();
      this.detachAll();
    });
  }

  private cancelDeferredDetach(): void {
    if (this.detachTimer) clearTimeout(this.detachTimer);
    this.detachTimer = null;
  }

  isOverlayOpen(): boolean {
    return this.overlayOpen;
  }

  private applyBoundsToAttached(): void {
    if (this.overlayOpen) return;
    if (this.fullscreenTabId) {
      const content = this.window.getContentBounds();
      const view = this.views.get(this.fullscreenTabId);
      if (isLive(view) && content.width > 0 && content.height > 0) {
        // Lower the page instead of drawing over it: native views always cover HTML
        const top = this.fullscreenHintTimer ? FULLSCREEN_HINT_HEIGHT : 0;
        view.setBounds({
          x: 0,
          y: top,
          width: content.width,
          height: Math.max(0, content.height - top),
        });
      }
      return;
    }

    const b = this.viewportBounds;
    if (b.width <= 0 || b.height <= 0) return;

    if (this.activeSplit) {
      const gap = 8;
      const ratio = Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, this.activeSplit.ratio));
      const leftW = Math.max(120, Math.round((b.width - gap) * ratio));
      const rightX = b.x + leftW + gap;
      const rightW = Math.max(120, b.width - leftW - gap);

      const leftView = this.attachedViewIds.has(this.activeSplit.leftId)
        ? this.views.get(this.activeSplit.leftId)
        : undefined;
      if (isLive(leftView)) {
        leftView.setBounds({ x: b.x, y: b.y, width: leftW, height: b.height });
      }

      const rightView = this.attachedViewIds.has(this.activeSplit.rightId)
        ? this.views.get(this.activeSplit.rightId)
        : undefined;
      if (isLive(rightView)) {
        rightView.setBounds({ x: rightX, y: b.y, width: rightW, height: b.height });
      }
      return;
    }

    for (const tabId of this.attachedViewIds) {
      const view = this.views.get(tabId);
      if (isLive(view)) {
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
    this.notifyAttachedViewsChanged();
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
    this.notifyAttachedViewsChanged();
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

  private saveNavigationHistory(tabId: string): void {
    const view = this.views.get(tabId);
    if (!isLive(view)) return;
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

  /** True when saved history exists and its active entry matches `expectedUrl` (ignoring credentials). */
  hasSavedHistoryForUrl(tabId: string, expectedUrl: string): boolean {
    const saved = this.savedHistories.get(tabId);
    if (!saved || saved.entries.length === 0) return false;
    const active = saved.entries[saved.index];
    if (!active?.url) return false;
    return stripUrlCredentials(active.url) === stripUrlCredentials(expectedUrl);
  }

  /** Save back/forward history before destroying view so hibernation preserves history! */
  sleepView(tabId: string): void {
    this.saveNavigationHistory(tabId);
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

  focusView(tabId: string): void {
    if (this.attachedViewIds.has(tabId)) {
      this.getView(tabId)?.webContents.focus();
    }
  }

  /**
   * Close a page the way a browser does: `beforeunload` runs first, so the user can keep a page
   * with unsaved changes. Returns false when there is no live page and the tab can go right away.
   */
  requestClose(tabId: string): boolean {
    const view = this.getView(tabId);
    if (!view) return false;
    if (this.pendingCloses.has(tabId)) return true;
    this.pendingCloses.set(
      tabId,
      setTimeout(() => {
        this.cancelPendingClose(tabId);
        this.callbacks.onPageClosed(tabId);
      }, CLOSE_TIMEOUT_MS)
    );
    view.webContents.close({ waitForBeforeUnload: true });
    return true;
  }

  private cancelPendingClose(tabId: string): void {
    const timer = this.pendingCloses.get(tabId);
    if (timer) clearTimeout(timer);
    this.pendingCloses.delete(tabId);
  }

  destroyView(tabId: string, clearSavedHistory = true): void {
    this.cancelPendingClose(tabId);
    this.editedTabs.delete(tabId);
    this.pageOpenLimiter.clear(tabId);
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
      this.notifyAttachedViewsChanged();
    }
    const view = this.views.get(tabId);
    if (view) {
      this.views.delete(tabId);
      if (isLive(view)) this.closePage(view);
    }
    const tab = this.callbacks.getTab(tabId);
    if (tab?.mediaGrants) tab.mediaGrants = undefined;
  }

  private closePage(view: WebContentsView): void {
    const wc = view.webContents;
    this.sessionPolicy.clearWebContentsTracking(wc.id);
    const partition = this.viewPartitions.get(view) ?? '';
    const closing = this.closingPages.get(partition) ?? new Set<WebContents>();
    this.closingPages.set(partition, closing);
    closing.add(wc);
    wc.once('destroyed', () => closing.delete(wc));
    try {
      wc.close();
    } catch {
      closing.delete(wc);
    }
  }

  /**
   * Wait until the pages already told to close in this partition are gone, because their unload
   * handlers can still write cookies and storage. Resolves false when one is still there.
   */
  whenPagesClosed(partition: string): Promise<boolean> {
    const closing = this.closingPages.get(partition);
    if (!closing?.size) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), CLOSE_TIMEOUT_MS);
      let left = closing.size;
      for (const wc of closing) {
        wc.once('destroyed', () => {
          if (--left > 0) return;
          clearTimeout(timer);
          resolve(true);
        });
      }
    });
  }

  /** Copy the camera, microphone and screen grants of a page to its tab (runtime state only). */
  syncMediaGrants(webContentsId: number): void {
    for (const [tabId, view] of this.views) {
      if (!isLive(view) || view.webContents.id !== webContentsId) continue;
      const tab = this.callbacks.getTab(tabId);
      if (!tab) return;
      const grants = this.sessionPolicy.getMediaGrants(webContentsId);
      tab.mediaGrants = grants.length > 0 ? grants : undefined;
      this.callbacks.onTabRuntimeChanged(tabId, 'none');
      return;
    }
  }

  cancelAllPendingAuth(): void {
    for (const [reqId, entry] of this.pendingAuth) {
      this.callbacks.onAuthCancelled(reqId);
      try {
        entry.callback();
      } catch {
        // ignore
      }
    }
    this.pendingAuth.clear();
  }

  destroyAll(): void {
    for (const tabId of Array.from(this.pendingCloses.keys())) {
      this.cancelPendingClose(tabId);
    }
    this.cancelAllPendingAuth();
    this.exitFullscreenIfNeeded();
    this.detachAll();
    for (const [, view] of this.views) {
      try {
        if (isLive(view)) {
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

  /** Returns null while the tab's session is being cleared; the tab then stays asleep. */
  ensureViewForTab(tab: Tab, loadCurrentUrl = true): WebContentsView | null {
    const existing = this.views.get(tab.id);
    if (isLive(existing)) {
      return existing;
    }
    if (this.callbacks.isSessionClearing(tab.id)) return null;

    const partition = this.callbacks.getTabPartition(tab.id);
    this.sessionPolicy.ensurePartitionConfigured(partition);

    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: path.join(__dirname, '../preload/page.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        plugins: true,
      },
    });

    this.viewPartitions.set(view, partition);
    view.setBackgroundColor(EMPTY_VIEW_COLOR);
    const wc = view.webContents;
    wc.setAudioMuted(tab.muted);
    // Enable Chrome-like smooth two-finger touchpad pinch-to-zoom on web pages
    wc.setVisualZoomLevelLimits(VISUAL_ZOOM_MIN, VISUAL_ZOOM_MAX).catch(() => {});
    this.callbacks.onPageCreated(tab.id, wc);

    // Ctrl + mouse wheel (and legacy touchpad drivers that send Ctrl+wheel for pinch)
    wc.on('zoom-changed', (_event, zoomDirection) => {
      if (!this.attachedViewIds.has(tab.id)) return;
      if (zoomDirection === 'in' || zoomDirection === 'out') {
        this.callbacks.onZoomChanged(tab.id, zoomDirection);
      }
    });

    wc.on('before-input-event', (event, input) => {
      if (this.callbacks.onKeyboardInput(input)) {
        event.preventDefault();
        return;
      }
      // The page preload watches the top frame only; text typed into an iframe is noticed here
      const frame = wc.focusedFrame;
      if (isTypedCharacter(input) && frame && frame !== wc.mainFrame) this.editedTabs.add(tab.id);
    });

    wc.ipc.on(PAGE_IPC.EDITED, (event, edited: unknown) => {
      if (!isTopFrameOf(event, wc)) return;
      if (edited === true) this.editedTabs.add(tab.id);
      else this.editedTabs.delete(tab.id);
    });

    // Clicking inside a Split View pane automatically focuses that tab in the browser chrome
    wc.on('focus', () => {
      if (!this.attachedViewIds.has(tab.id)) return;
      this.callbacks.onTabFocused(tab.id);
    });

    // Strict popup & protocol policy
    wc.setWindowOpenHandler(({ url, disposition, referrer, postBody }) => {
      // Payment and print pages open an empty window first and fill it or send it on afterwards. The page needs
      // that window itself, so it cannot become a tab; its navigations go through the same guards.
      if (!url || url === 'about:blank') {
        if (!this.attachedViewIds.has(tab.id)) return { action: 'deny' };
        if (!this.pageOpenLimiter.tryAcquire(tab.id)) {
          this.callbacks.onToast(t(this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE, 'view.tooManyTabs'));
          return { action: 'deny' };
        }
        return allowPopup(partition, 900, 700);
      }

      // Safe OS external protocol handoff (always prompts user with target URL, never remembered)
      if (isAllowedExternalScheme(url)) {
        const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
        const origin = (!wc.isDestroyed() ? extractHostname(wc.getURL()) : null) || t(lang, 'common.thisPage');
        void this.sessionPolicy.openExternalWithPrompt(origin, url);
        return { action: 'deny' };
      }

      // Block non-http(s) protocols from pages (e.g. file://, javascript:)
      const safeUrl = sanitizePageUrl(url);
      if (!safeUrl) {
        return { action: 'deny' };
      }

      // Sign-in popups count too: their URL is chosen by the page, so any site can ask for them
      if (!this.pageOpenLimiter.tryAcquire(tab.id)) {
        this.callbacks.onToast(t(this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE, 'view.tooManyTabs'));
        return { action: 'deny' };
      }

      // Allow genuine OAuth/Sign-in popups in isolated partition (with page preload for password fill/save)
      if (isTrustedAuthPopupUrl(safeUrl, disposition)) {
        return allowPopup(partition, 560, 700, true);
      }

      const request = toPageRequest(referrer, postBody);
      if (request === null) {
        this.callbacks.onToast(t(this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE, 'view.formFileNewTab'));
        return { action: 'deny' };
      }

      // Only a page the user is looking at may bring its new tab to the front
      const activate = disposition !== 'background-tab' && this.attachedViewIds.has(tab.id);
      this.callbacks.onOpenPageUrlInTab(tab.id, safeUrl, activate, request);
      return { action: 'deny' };
    });

    // Harden spawned OAuth popup windows too (always display real origin in title bar)
    wc.on('did-create-window', (childWin, details) => {
      childWin.setMenuBarVisibility(false);
      childWin.webContents.setVisualZoomLevelLimits(VISUAL_ZOOM_MIN, VISUAL_ZOOM_MAX).catch(() => {});
      const openerUrl = wc.getURL();
      this.popupCounts.set(tab.id, (this.popupCounts.get(tab.id) ?? 0) + 1);
      childWin.once('closed', () => {
        const left = (this.popupCounts.get(tab.id) ?? 1) - 1;
        if (left > 0) this.popupCounts.set(tab.id, left);
        else this.popupCounts.delete(tab.id);
      });
      // Always read the committed main-frame URL: navigation events also fire for iframes, and an
      // iframe's URL in this title would let a phishing popup claim a trusted origin.
      const syncPopupTitle = (explicitTitle?: string) => {
        if (childWin.isDestroyed()) return;
        // An empty window shows what its opener writes into it, so it carries the opener's name
        const committed = childWin.webContents.getURL();
        const navUrl = !committed || committed === 'about:blank' ? openerUrl : committed;
        const title = explicitTitle ?? childWin.webContents.getTitle();
        const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
        childWin.setTitle(formatAuthPopupWindowTitle(navUrl, title, lang));
      };
      syncPopupTitle('');
      childWin.on('page-title-updated', (event, title) => {
        event.preventDefault();
        syncPopupTitle(title);
      });
      childWin.webContents.on('did-navigate', () => syncPopupTitle());
      childWin.webContents.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
        if (isMainFrame) syncPopupTitle();
      });
      childWin.webContents.setWindowOpenHandler(({ url }) => {
        if (isAllowedExternalScheme(url)) {
          const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
          const origin =
            (!childWin.isDestroyed() ? extractHostname(childWin.webContents.getURL()) : null) ||
            t(lang, 'common.thisPage');
          void this.sessionPolicy.openExternalWithPrompt(origin, url);
          return { action: 'deny' };
        }
        const safeUrl = sanitizePageUrl(url);
        if (safeUrl && this.pageOpenLimiter.tryAcquire(tab.id)) {
          this.callbacks.onOpenPageUrlInTab(tab.id, safeUrl, true);
        }
        return { action: 'deny' };
      });
      this.attachNavigationGuards(childWin.webContents);
      childWin.webContents.on('will-prevent-unload', (event) => {
        if (childWin.isDestroyed()) return;
        const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
        const title = childWin.webContents.getTitle() || t(lang, 'common.thisPage');
        const choice = dialog.showMessageBoxSync(childWin, {
          type: 'question',
          title: t(lang, 'view.leaveTitle'),
          message: t(lang, 'view.leaveMessage', { title }),
          detail: t(lang, 'view.leaveDetail'),
          buttons: [t(lang, 'view.leaveConfirm'), t(lang, 'view.leaveStay')],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (choice === 0) event.preventDefault();
      });
      const hasPagePreload = details
        ? Boolean(details.url && details.url !== 'about:blank') &&
          (details.options?.webPreferences ? Boolean(details.options.webPreferences.preload) : true)
        : Boolean(childWin.webContents.getURL() && childWin.webContents.getURL() !== 'about:blank');
      const popupId = `popup-${tab.id}-${++this.popupSeq}`;
      if (hasPagePreload) {
        this.callbacks.onPopupCreated?.(popupId, tab.id, childWin.webContents);
      }
      childWin.webContents.on('context-menu', (_e, params) => {
        const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
        const isTopEditable = hasPagePreload && params.isEditable && !params.frame?.parent;
        const isTopPassword = isTopEditable && params.formControlType === 'input-password';
        showWebPageContextMenu(
          childWin.webContents,
          params,
          (url, activate) => this.callbacks.onOpenPageUrlInTab(tab.id, url, activate),
          (extUrl) => {
            const origin =
              (!childWin.isDestroyed() ? extractHostname(childWin.webContents.getURL()) : null) ||
              t(lang, 'common.thisPage');
            void this.sessionPolicy.openExternalWithPrompt(origin, extUrl, true);
          },
          isTopEditable ? this.callbacks.getSavedAccounts(popupId) : [],
          (entryId) => this.callbacks.onFillAccount(popupId, entryId),
          isTopPassword && this.callbacks.onGeneratePassword
            ? () => this.callbacks.onGeneratePassword?.(popupId)
            : undefined,
          (imgUrl) => {
            this.sessionPolicy.allowUserDownload(partition, imgUrl);
            if (!childWin.isDestroyed()) childWin.webContents.downloadURL(imgUrl);
          },
          lang
        );
      });
    });

    this.attachNavigationGuards(wc);

    // Unsaved form data: Electron silently blocks the navigation unless we ask the user
    wc.on('will-prevent-unload', (event) => {
      // The page answered, so it is not hung: never force-close it while the user is deciding
      this.cancelPendingClose(tab.id);
      if (this.callbacks.confirmLeavePage(tab.id)) {
        event.preventDefault(); // ignore the page's beforeunload handler and leave
        return;
      }
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      current.loading = false;
      // getURL() may still report the cancelled address, so put back the committed one
      const history = wc.navigationHistory;
      const committed = history.getEntryAtIndex(history.getActiveIndex())?.url;
      if (committed) current.url = stripUrlCredentials(committed);
      this.callbacks.onTabRuntimeChanged(tab.id, 'normal');
    });

    wc.once('destroyed', () => {
      setImmediate(() => {
        // destroyView() / destroyAll() already removed the view when we closed it ourselves
        if (this.views.get(tab.id) === view) this.callbacks.onPageClosed(tab.id);
      });
    });

    const syncNavFlags = (persist: TabPersistMode) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current || wc.isDestroyed()) return;
      current.canGoBack = wc.navigationHistory.canGoBack();
      current.canGoForward = wc.navigationHistory.canGoForward();
      const wcUrl = wc.getURL();
      if (wcUrl && wcUrl !== 'about:blank') {
        current.url = stripUrlCredentials(wcUrl);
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
      const css = this.sessionPolicy.getCosmeticCssForPage(url, partition);
      if (css) {
        void wc.insertCSS(css).catch(() => {});
      }
    });

    wc.on('page-title-updated', (_e, title) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      const next = title || current.url || t(lang, 'common.newTab');
      if (current.title !== next) {
        current.title = next;
        if (current.url) {
          this.callbacks.onPageMetaUpdated(tab.id, current.url, { title: next });
        }
        this.callbacks.onTabRuntimeChanged(tab.id, 'lazy');
      }
    });

    // The loaded page. tab.url and getURL() may already name the address the user is going to.
    let committedUrl = '';

    wc.on('page-favicon-updated', (_e, favicons) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current || !favicons.length) return;
      const pageUrl = committedUrl;
      const expectedHost = current.url ? extractHostname(current.url) : null;
      const tabPartition = this.callbacks.getTabPartition(tab.id);
      const tabSes = session.fromPartition(tabPartition);
      void this.faviconCache
        .resolveFavicon(
          tabPartition,
          // Refused here, so that a public page cannot put a failure in the cache for a private one
          favicons.filter((url) => /^data:/i.test(url.trim()) || isFaviconUrlAllowed(pageUrl, url)),
          createFaviconFetcher(pageUrl, (options) => net.request({ ...options, session: tabSes })),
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

    // Host of the page the current favicon belongs to
    let faviconHost = tab.url ? extractHostname(tab.url) : null;

    wc.on('did-navigate', (_e, rawUrl) => {
      committedUrl = rawUrl;
      this.editedTabs.delete(tab.id);
      view.setBackgroundColor(PAGE_BASE_COLOR);
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      const url = stripUrlCredentials(rawUrl);
      const host = extractHostname(url);
      if (host !== faviconHost) {
        // Never show the previous site's icon on a new site
        current.favicon = this.callbacks.getStoredFavicon(tab.id, url);
        faviconHost = host;
      }
      this.sessionPolicy.clearWebContentsTracking(wc.id);
      current.url = url;
      this.callbacks.onPageVisited(tab.id, url, current.title, current.favicon);
      if (current.error) {
        this.callbacks.onTabError(tab.id, null);
      }
      syncNavFlags('normal');
    });

    wc.on('did-navigate-in-page', (_e, rawUrl, isMainFrame) => {
      if (!isMainFrame) return; // iframes must not end up in history
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      const url = stripUrlCredentials(rawUrl);
      current.url = url;
      this.callbacks.onPageVisited(tab.id, url, current.title, current.favicon);
      syncNavFlags('normal');
    });

    // Real sound, not playback: a silent video is not audible, and one paused player may leave others running
    wc.on('audio-state-changed', ({ audible }) => {
      const current = this.callbacks.getTab(tab.id);
      if (!current || current.audible === audible) return;
      current.audible = audible;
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
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      this.callbacks.onTabError(tab.id, {
        kind: 'load-failed',
        code: errorCode,
        description: errorDescription || t(lang, 'view.loadFailed'),
        url: stripUrlCredentials(validatedURL || current.url),
      });
    });

    // Renderer crash recovery
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit') return;
      const current = this.callbacks.getTab(tab.id);
      if (!current) return;
      this.saveNavigationHistory(tab.id);
      this.destroyView(tab.id, false);
      current.loading = false;
      current.sleeping = true;
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      this.callbacks.onTabError(tab.id, {
        kind: 'crashed',
        description: t(lang, 'view.crashed', { reason: details.reason }),
        url: current.url,
      });
    });

    // HTTP Basic / Digest / Proxy authentication prompt
    wc.on('login', (event, details, authInfo, callback) => {
      event.preventDefault();
      let pendingForTab = 0;
      for (const entry of this.pendingAuth.values()) {
        if (entry.tabId === tab.id) pendingForTab++;
      }
      if (pendingForTab >= MAX_PENDING_AUTH_PER_TAB) {
        callback();
        return;
      }
      const requestId = `auth-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      this.pendingAuth.set(requestId, { tabId: tab.id, callback });
      this.callbacks.onAuthRequired({
        requestId,
        tabId: tab.id,
        pageHost: extractHostname(wc.getURL()) ?? extractHostname(tab.url) ?? '',
        host: authInfo.host,
        port: authInfo.port,
        realm: (authInfo.realm || '').replace(/\s+/g, ' ').trim().slice(0, MAX_AUTH_REALM_LENGTH),
        scheme: authInfo.scheme || 'basic',
        isProxy: Boolean(authInfo.isProxy),
        url: stripUrlCredentials(details.url),
      });
    });

    // Full editing + spellcheck + image + link context menu
    wc.on('context-menu', (_e, params) => {
      const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
      const isTopEditable = params.isEditable && !params.frame?.parent;
      const isTopPassword = isTopEditable && params.formControlType === 'input-password';
      showWebPageContextMenu(
        wc,
        params,
        (url, activate) => {
          this.callbacks.onOpenPageUrlInTab(tab.id, url, activate);
        },
        (extUrl) => {
          const origin = (!wc.isDestroyed() ? extractHostname(wc.getURL()) : null) || t(lang, 'common.thisPage');
          void this.sessionPolicy.openExternalWithPrompt(origin, extUrl, true);
        },
        // Logins are filled into the top frame only, so a field of an iframe gets no such items
        isTopEditable ? this.callbacks.getSavedAccounts(tab.id) : [],
        (entryId) => this.callbacks.onFillAccount(tab.id, entryId),
        isTopPassword && this.callbacks.onGeneratePassword
          ? () => this.callbacks.onGeneratePassword?.(tab.id)
          : undefined,
        (imgUrl) => {
          this.sessionPolicy.allowUserDownload(partition, imgUrl);
          if (!wc.isDestroyed()) wc.downloadURL(imgUrl);
        },
        lang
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

  /** Enforces protocol & external-app limits on both initial navigations and HTTP redirects. */
  private attachNavigationGuards(targetWc: WebContents): void {
    const guard = (event: { preventDefault: () => void; url?: string; isMainFrame?: boolean }, navUrl?: string) => {
      const targetUrl = (event.url || navUrl || '').trim();
      if (!targetUrl) return;
      if (isAllowedExternalScheme(targetUrl)) {
        event.preventDefault();
        const lang = this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE;
        const origin = (!targetWc.isDestroyed() ? extractHostname(targetWc.getURL()) : null) || t(lang, 'common.thisPage');
        void this.sessionPolicy.openExternalWithPrompt(origin, targetUrl);
        return;
      }
      const isMainFrame = event.isMainFrame ?? true;
      if (/^file:/i.test(targetUrl)) {
        event.preventDefault();
        this.callbacks.onToast(t(this.callbacks.getLanguage?.() ?? DEFAULT_UI_LANGUAGE, 'view.localFileBlocked'));
        return;
      }
      if (isMainFrame) {
        if (!sanitizePageUrl(targetUrl) && !isWebBlobUrl(targetUrl) && !SAFE_INTERNAL_NAV_RE.test(targetUrl)) {
          event.preventDefault();
        }
      } else if (DANGEROUS_SUBFRAME_NAV_RE.test(targetUrl)) {
        event.preventDefault();
      }
    };
    targetWc.on('will-navigate', guard as never);
    targetWc.on('will-redirect', guard as never);
  }

  /** Loads `url`, which may carry credentials that `tab.url` must not keep. */
  loadUrlInTab(tab: Tab, url: string, request?: PageRequest): void {
    tab.error = null;
    tab.explicitlySlept = false;
    // Clear any saved sleeping history so explicit navigation loads the NEW URL instead of restoring the old page!
    this.savedHistories.delete(tab.id);
    this.ensureViewForTab(tab, false)
      ?.webContents.loadURL(url, request)
      .catch((err) => {
        if ((err as { code?: string })?.code !== 'ERR_ABORTED') {
          console.warn('[ViewManager] navigate failed:', err?.message || err);
        }
      });
  }

  findInPage(tabId: string, text: string, forward = true, newSession = false): void {
    const view = this.getView(tabId);
    if (!view) return;
    if (!text) {
      view.webContents.stopFindInPage('clearSelection');
      this.callbacks.onFindResult({ activeMatchOrdinal: 0, matches: 0, finalUpdate: true });
      return;
    }
    view.webContents.findInPage(text, { forward, findNext: newSession });
  }

  stopFindInPage(tabId: string): void {
    const view = this.getView(tabId);
    if (!view) return;
    view.webContents.stopFindInPage('clearSelection');
  }

  captureTabPage(tabId: string): Promise<string | null> {
    const capture = this.takeScreenshot(tabId).finally(() => {
      if (this.pendingCapture === capture) this.pendingCapture = null;
    });
    this.pendingCapture = capture;
    return capture;
  }

  private async takeScreenshot(tabId: string): Promise<string | null> {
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
