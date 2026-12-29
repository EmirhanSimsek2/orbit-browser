import {
  app,
  BaseWindow,
  dialog,
  net,
  session,
  shell,
  webContents,
  type DisplayMediaRequestHandlerHandlerRequest,
  type DownloadItem,
  type Streams,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { intlLang, t, type MessageKey } from '../shared/i18n';
import type { BrowserSettings, DownloadItemState, MediaGrant, SitePermission, UiLanguage } from '../shared/types';
import { AdblockEngine } from './adblockEngine';
import { ScreenSharePrompt } from './screenShare';
import { freeDownloadPath, isDirectory, toSafeFilename } from './downloadPath';
import { asidePath, readFileWithRetrySync, writeFileAtomicSync } from './fileUtils';
import {
  buildChromeUserAgent,
  getMediaPermissionLabel,
  isRunnableFile,
  migratePermissionEntries,
  resolveMediaPermissionKeys,
  rewriteUserAgentHeader,
  SlidingWindowLimiter,
} from './tabPolicy';
import {
  extractHostname,
  formatExternalUrlForPrompt,
  formatSiteForPrompt,
  isAllowedExternalScheme,
  sanitizePageUrl,
} from './urlUtils';

export { buildChromeUserAgent };
export const CHROME_USER_AGENT = buildChromeUserAgent();
/** Electron's own User-Agent, read while this module loads: index.ts replaces the fallback afterwards. */
const NATIVE_USER_AGENT = app.userAgentFallback;

const AUTO_ALLOW_PERMISSIONS = new Set([
  'fullscreen',
  'pointerLock',
  'clipboard-sanitized-write',
]);

// Rememberable per-(partition, origin, permission) permissions (NEVER includes openExternal!)
const PROMPTABLE_PERMISSION_KEYS: Record<string, MessageKey> = {
  media: 'perm.media',
  mediaKeySystem: 'perm.mediaKeySystem',
  geolocation: 'perm.geolocation',
  notifications: 'perm.notifications',
  'clipboard-read': 'perm.clipboardRead',
  midi: 'perm.midi',
  midiSysex: 'perm.midiSysex',
};

/** Names for the settings page, where camera and microphone are separate decisions. */
const PERMISSION_LABEL_KEYS: Record<string, MessageKey> = {
  ...PROMPTABLE_PERMISSION_KEYS,
  'media:video': 'perm.mediaVideo',
  'media:audio': 'perm.mediaAudio',
};

type PermissionDecision = 'allow' | 'deny';

const MEDIA_GRANT_KINDS = { 'media:video': 'camera', 'media:audio': 'microphone' } as const;

/** Host a file came from; `blob:` downloads belong to the page that created them. */
function downloadSourceHost(url: string, lang: UiLanguage): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname || new URL(parsed.origin).hostname || t(lang, 'common.unknownSource');
  } catch {
    return t(lang, 'common.unknownSource');
  }
}

/** After "İptal", the same site cannot raise another external-app dialog for this long. */
const EXTERNAL_DENY_COOLDOWN_MS = 10_000;
/** After "Şimdi Değil", the same permission request is refused without a dialog for this long. */
const PERMISSION_DISMISS_COOLDOWN_MS = 60_000;
/** How often to look for new filter lists; the engine downloads them only when they are 7 days old. */
const ADBLOCK_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const ADBLOCK_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

/** Downloads saved without a question; a page that starts more of them gets the save dialog again. */
const MAX_SILENT_DOWNLOADS = 10;
const SILENT_DOWNLOADS_WINDOW_MS = 30_000;
/** Save dialogs a session may open in one window before further downloads are blocked. */
const MAX_SAVE_DIALOG_DOWNLOADS = 10;
const SAVE_DIALOG_DOWNLOADS_WINDOW_MS = 30_000;
/** How long a user-started download ("Yeniden dene", "Resmi Kaydet...") may bypass the save-dialog limit. */
const USER_INITIATED_DOWNLOAD_TTL_MS = 15_000;

const isPrivatePartition = (partition: string): boolean => !partition.startsWith('persist:');

export class SessionPolicy {
  private window: BaseWindow;
  private permissionsPath: string;
  private getSettings: () => BrowserSettings;
  private isAdblockPaused: (partition: string, host: string) => boolean;
  private onDownloadsChanged: () => void;
  private configuredPartitions = new Set<string>();
  private permissionMemory = new Map<string, PermissionDecision>();
  /** Label for permissions.json when startup could not use it and it must be set aside before a save. */
  private setAsideBeforeSave: 'corrupt' | 'recovered' | null = null;
  private onMediaGrantsChanged: (webContentsId: number) => void;
  /** Camera, microphone and screen access given to the current page of each WebContents. */
  private mediaGrants = new Map<number, MediaGrant[]>();
  private downloads = new Map<
    string,
    { state: DownloadItemState; partition: string; item?: DownloadItem }
  >();
  /** Private sessions whose workspace is gone; a page that is still closing may start a download. */
  private closedPartitions = new Set<string>();
  private silentDownloads = new SlidingWindowLimiter(MAX_SILENT_DOWNLOADS, SILENT_DOWNLOADS_WINDOW_MS);
  private dialogDownloads = new SlidingWindowLimiter(MAX_SAVE_DIALOG_DOWNLOADS, SAVE_DIALOG_DOWNLOADS_WINDOW_MS);
  private dialogFloodToastUntil = new Map<string, number>();
  private userInitiatedDownloads: Array<{ partition: string; url: string; expiresAt: number }> = [];
  private externalPromptInFlight = false;
  private externalDeniedUntil = new Map<string, number>();
  private permissionPrompts = new Map<string, Promise<boolean>>();
  private permissionDismissedUntil = new Map<string, number>();
  private adblockEngine: AdblockEngine;
  private adblockTimer: NodeJS.Timeout;
  private adblockRetryTimer: NodeJS.Timeout | null = null;
  private failedAdblockUpdates = 0;
  private disposed = false;

  constructor(
    window: BaseWindow,
    dataDir: string,
    getSettings: () => BrowserSettings,
    isAdblockPaused: (partition: string, host: string) => boolean,
    onDownloadsChanged: () => void,
    onMediaGrantsChanged: (webContentsId: number) => void,
    private screenShare: ScreenSharePrompt,
    /** The user can see this page, and nothing covers it. */
    private isPageInView: (webContentsId: number) => boolean,
    private onToast: (message: string) => void = () => undefined
  ) {
    this.window = window;
    this.permissionsPath = path.join(dataDir, 'permissions.json');
    this.getSettings = getSettings;
    this.isAdblockPaused = isAdblockPaused;
    this.onDownloadsChanged = onDownloadsChanged;
    this.onMediaGrantsChanged = onMediaGrantsChanged;
    this.adblockEngine = new AdblockEngine(dataDir);
    this.updateAdblockLists();
    this.adblockTimer = setInterval(() => this.updateAdblockLists(), ADBLOCK_CHECK_INTERVAL_MS);
    this.loadPermissions();
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.adblockTimer);
    if (this.adblockRetryTimer) clearTimeout(this.adblockRetryTimer);
  }

  /** Download newer filter lists if they are due. Nothing is requested while the blocker is off. */
  updateAdblockLists(): void {
    if (!this.getSettings().adBlockerEnabled) return;
    if (this.adblockRetryTimer) clearTimeout(this.adblockRetryTimer);
    this.adblockRetryTimer = null;
    void this.adblockEngine.ensureUpToDate((url) => net.fetch(url)).then((upToDate) => {
      if (upToDate !== false || this.disposed) {
        this.failedAdblockUpdates = 0;
        return;
      }
      // Typically the first start without a connection: do not leave the user on the short list for hours
      const delay = ADBLOCK_RETRY_DELAYS_MS[Math.min(this.failedAdblockUpdates++, ADBLOCK_RETRY_DELAYS_MS.length - 1)];
      this.adblockRetryTimer = setTimeout(() => this.updateAdblockLists(), delay);
      this.adblockRetryTimer.unref();
    });
  }

  private loadPermissions(): void {
    const file = readFileWithRetrySync(this.permissionsPath);
    if (file.status === 'missing') return;
    if (file.status === 'unreadable') {
      console.error('[SessionPolicy] Could not read permissions.json:', file.error);
      this.setAsideBeforeSave = 'recovered'; // only locked: its content may be fine
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(file.raw);
    } catch {
      raw = null;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      this.setAsideBeforeSave = 'corrupt';
      try {
        this.setPermissionsFileAside();
      } catch (err) {
        console.error('[SessionPolicy] Failed to quarantine permissions.json:', err);
      }
      return;
    }
    const { entries, migrated } = migratePermissionEntries(raw as Record<string, unknown>);
    for (const [key, val] of entries) {
      this.permissionMemory.set(key, val);
    }
    if (migrated) {
      this.savePermissions();
    }
  }

  /** Throws while the file cannot be moved, so the caller must not overwrite it. */
  private setPermissionsFileAside(): void {
    if (!this.setAsideBeforeSave) return;
    if (fs.existsSync(this.permissionsPath)) {
      fs.renameSync(this.permissionsPath, asidePath(this.permissionsPath, this.setAsideBeforeSave));
    }
    this.setAsideBeforeSave = null;
  }

  private savePermissions(): void {
    try {
      fs.mkdirSync(path.dirname(this.permissionsPath), { recursive: true });
      this.setPermissionsFileAside();
      const obj: Record<string, PermissionDecision> = {};
      for (const [k, v] of this.permissionMemory) {
        if (k.startsWith('persist:') && !k.endsWith('|openExternal')) {
          obj[k] = v;
        }
      }
      writeFileAtomicSync(this.permissionsPath, JSON.stringify(obj, null, 2));
    } catch (err) {
      // Non-fatal: the decisions stay in memory and the next save writes all of them again
      console.error('[SessionPolicy] Failed to save permissions:', err);
    }
  }

  getCosmeticCssForPage(url: string, partition: string): string {
    const settings = this.getSettings();
    if (!settings.adBlockerEnabled) return '';
    const host = extractHostname(url);
    if (!host || this.isAdblockPaused(partition, host)) return '';
    return this.adblockEngine.getCosmeticCss(url, host);
  }

  hasActiveMediaPermission(webContentsId: number): boolean {
    return this.mediaGrants.has(webContentsId);
  }

  getMediaGrants(webContentsId: number): MediaGrant[] {
    return this.mediaGrants.get(webContentsId) ?? [];
  }

  private recordMediaGrants(
    webContentsId: number,
    origin: string,
    kinds: ReadonlyArray<MediaGrant['kind']>
  ): void {
    const known = this.getMediaGrants(webContentsId);
    const added = kinds
      .map((kind) => ({ kind, origin }))
      .filter((g) => !known.some((k) => k.kind === g.kind && k.origin === g.origin));
    if (added.length === 0) return;
    this.mediaGrants.set(webContentsId, [...known, ...added]);
    this.onMediaGrantsChanged(webContentsId);
  }

  /** Forget the remembered decisions behind these grants, so the site has to ask again. */
  forgetMediaGrants(partition: string, grants: readonly MediaGrant[], pageUrl?: string): void {
    const topOrigin = pageUrl ? this.normalizeOrigin(pageUrl) : null;
    for (const { kind, origin } of grants) {
      if (kind === 'screen') continue; // asked every time, so nothing is remembered
      const key = kind === 'camera' ? 'media:video' : 'media:audio';
      this.permissionMemory.delete(this.permissionKey(partition, origin, key, topOrigin ?? origin));
      if (!topOrigin) {
        const suffix = `|${origin}|${key}`;
        for (const k of Array.from(this.permissionMemory.keys())) {
          if (k.startsWith(`${partition}|`) && k.endsWith(suffix)) {
            this.permissionMemory.delete(k);
          }
        }
      }
    }
    if (partition.startsWith('persist:')) this.savePermissions();
  }

  clearWebContentsTracking(webContentsId: number): void {
    if (this.mediaGrants.delete(webContentsId)) this.onMediaGrantsChanged(webContentsId);
  }

  /** Remembered answers of one session, sorted by site. */
  listPermissions(partition: string): SitePermission[] {
    const prefix = `${partition}|`;
    const lang = this.getSettings().language;
    const list: SitePermission[] = [];
    for (const [id, decision] of this.permissionMemory) {
      if (!id.startsWith(prefix)) continue;
      const parts = id.slice(prefix.length).split('|');
      const permission = parts.pop() ?? '';
      const origin = parts.pop();
      if (!origin) continue;
      const labelKey = PERMISSION_LABEL_KEYS[permission];
      list.push({
        id,
        origin,
        topOrigin: parts.pop(),
        label: labelKey ? t(lang, labelKey) : permission,
        allowed: decision === 'allow',
      });
    }
    return list.sort((a, b) => a.origin.localeCompare(b.origin) || a.label.localeCompare(b.label, intlLang(lang)));
  }

  /** Returns the site whose answer was forgotten, or null when this session has no such answer. */
  removePermission(partition: string, id: string): string | null {
    const entry = this.listPermissions(partition).find((p) => p.id === id);
    if (!entry) return null;
    this.permissionMemory.delete(id);
    if (partition.startsWith('persist:')) this.savePermissions();
    return entry.origin;
  }

  clearPartitionPermissions(partition: string): void {
    const prefix = `${partition}|`;
    for (const key of Array.from(this.permissionDismissedUntil.keys())) {
      if (key.startsWith(prefix)) this.permissionDismissedUntil.delete(key);
    }
    let changed = false;
    for (const key of Array.from(this.permissionMemory.keys())) {
      if (key.startsWith(prefix)) {
        this.permissionMemory.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.savePermissions();
    }
  }

  /** Brings the spell checker of every open session in line with the settings. */
  applySpellcheck(): void {
    for (const partition of this.configuredPartitions) this.applySpellcheckTo(partition);
  }

  private applySpellcheckTo(partition: string): void {
    const ses = session.fromPartition(partition);
    const { spellcheckEnabled, spellcheckLanguages } = this.getSettings();
    try {
      ses.setSpellCheckerEnabled(spellcheckEnabled);
      // Electron throws on a language it does not know, and remembers the last list after a restart
      const available = ses.availableSpellCheckerLanguages;
      const chosen = spellcheckLanguages.filter((l) => available.includes(l));
      const locale = app.getLocale();
      const systemLanguage = available.find((l) => l === locale) ?? available.find((l) => l.split('-')[0] === locale.split('-')[0]);
      const languages = chosen.length > 0 ? chosen : systemLanguage ? [systemLanguage] : [];
      if (spellcheckEnabled && languages.length > 0 && languages.join() !== ses.getSpellCheckerLanguages().join()) {
        ses.setSpellCheckerLanguages(languages);
      }
    } catch (err) {
      console.error('[SessionPolicy] Could not set up the spell checker:', err);
    }
  }

  /** The chosen folder while it exists (it may be on a removed drive), else the Windows downloads folder. */
  getDownloadDirectory(): string {
    const chosen = this.getSettings().downloadDirectory;
    return chosen && isDirectory(chosen) ? chosen : app.getPath('downloads');
  }

  /** Lets one user-started download ("Yeniden dene", "Resmi Kaydet...") bypass the save-dialog limit. */
  allowUserDownload(partition: string, url: string): void {
    const now = Date.now();
    this.pruneUserInitiatedDownloads(now);
    this.userInitiatedDownloads.push({
      partition,
      url,
      expiresAt: now + USER_INITIATED_DOWNLOAD_TTL_MS,
    });
  }

  private pruneUserInitiatedDownloads(now: number): void {
    if (this.userInitiatedDownloads.length === 0) return;
    this.userInitiatedDownloads = this.userInitiatedDownloads.filter((entry) => entry.expiresAt > now);
  }

  private consumeUserDownload(partition: string, item: DownloadItem): boolean {
    if (this.userInitiatedDownloads.length === 0) return false;
    const now = Date.now();
    this.pruneUserInitiatedDownloads(now);
    const urls = new Set<string>([item.getURL()]);
    if (typeof item.getURLChain === 'function') {
      for (const u of item.getURLChain()) urls.add(u);
    }
    const idx = this.userInitiatedDownloads.findIndex(
      (entry) => entry.partition === partition && urls.has(entry.url)
    );
    if (idx < 0) return false;
    this.userInitiatedDownloads.splice(idx, 1);
    return true;
  }

  /**
   * Without a call to `item` Electron asks where to save, and starts in the folder that was used last.
   * Returns false when the save-dialog flood limit refuses the download.
   */
  private chooseSavePath(partition: string, item: DownloadItem): boolean {
    const { askDownloadLocation, downloadDirectory } = this.getSettings();
    const dir = this.getDownloadDirectory();
    const userInitiated = this.consumeUserDownload(partition, item);
    if (!askDownloadLocation && this.silentDownloads.tryAcquire(partition)) {
      const inUse = new Set(
        Array.from(this.downloads.values(), (d) => (d.item ? d.state.savePath.toLowerCase() : ''))
      );
      item.setSavePath(
        freeDownloadPath(dir, item.getFilename(), (file) => inUse.has(file.toLowerCase()) || fs.existsSync(file))
      );
      return true;
    }
    if (!userInitiated && !this.dialogDownloads.tryAcquire(partition)) {
      const now = Date.now();
      if ((this.dialogFloodToastUntil.get(partition) ?? 0) <= now) {
        this.dialogFloodToastUntil.set(partition, now + SAVE_DIALOG_DOWNLOADS_WINDOW_MS);
        this.onToast(t(this.getSettings().language, 'download.tooMany'));
      }
      return false;
    }
    if (downloadDirectory) {
      item.setSaveDialogOptions({ defaultPath: path.join(dir, toSafeFilename(item.getFilename())) });
    }
    return true;
  }

  /** Downloads of a private workspace are listed only while that workspace is active. */
  getDownloads(activePartition: string): DownloadItemState[] {
    return Array.from(this.downloads.values())
      .filter((d) => !isPrivatePartition(d.partition) || d.partition === activePartition)
      .map((d) => ({ ...d.state }))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 30);
  }

  /** False when Windows could not open the file. */
  async openDownload(downloadId: string): Promise<boolean> {
    const download = this.downloads.get(downloadId)?.state;
    if (!download?.savePath || download.state !== 'completed') return false;
    // The saved name decides what Windows runs, not the name the site suggested
    if (isRunnableFile(download.savePath) && !(await this.confirmRunDownload(download))) return true;
    const error = await shell.openPath(download.savePath);
    if (error) console.error('[SessionPolicy] Could not open a download:', error);
    return !error;
  }

  private async confirmRunDownload(download: DownloadItemState): Promise<boolean> {
    const lang = this.getSettings().language;
    const res = await dialog.showMessageBox(this.window, {
      type: 'warning',
      title: t(lang, 'download.openTitle'),
      message: t(lang, 'download.openMessage', { filename: path.basename(download.savePath) }),
      detail: t(lang, 'download.openDetail', {
        source: formatSiteForPrompt(downloadSourceHost(download.url, lang)),
      }),
      buttons: [t(lang, 'common.open'), t(lang, 'common.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return res.response === 0;
  }

  showDownloadInFolder(downloadId: string): void {
    const entry = this.downloads.get(downloadId);
    if (entry?.state.savePath) {
      shell.showItemInFolder(entry.state.savePath);
    }
  }

  cancelDownload(downloadId: string): void {
    const entry = this.downloads.get(downloadId);
    if (entry?.item) {
      try {
        entry.item.cancel();
      } catch {
        // ignore
      }
    }
  }

  /** False when neither continuing nor starting again is possible. */
  retryDownload(downloadId: string): boolean {
    const entry = this.downloads.get(downloadId);
    if (!entry || entry.state.state !== 'interrupted' || this.closedPartitions.has(entry.partition)) return false;
    if (entry.item?.canResume()) {
      entry.item.resume();
      return true;
    }
    const url = sanitizePageUrl(entry.state.url);
    if (!url) return false; // e.g. blob: files exist only in the page that made them
    this.downloads.delete(downloadId);
    try {
      entry.item?.cancel();
    } catch {
      // already gone
    }
    this.allowUserDownload(entry.partition, url);
    session.fromPartition(entry.partition).downloadURL(url);
    this.onDownloadsChanged();
    return true;
  }

  countActiveDownloads(): number {
    return Array.from(this.downloads.values()).filter((entry) => entry.state.state === 'progressing').length;
  }

  /** Clears what getDownloads() lists: another private workspace's downloads are not touched. */
  clearFinishedDownloads(activePartition: string): void {
    for (const [id, entry] of this.downloads) {
      if (isPrivatePartition(entry.partition) && entry.partition !== activePartition) continue;
      if (entry.state.state !== 'progressing') {
        this.downloads.delete(id);
      }
    }
    this.onDownloadsChanged();
  }

  /** A private workspace was closed: stop its running downloads and forget all of them. */
  closePrivatePartition(partition: string): void {
    this.closedPartitions.add(partition);
    this.userInitiatedDownloads = this.userInitiatedDownloads.filter((entry) => entry.partition !== partition);
    for (const [id, entry] of this.downloads) {
      if (entry.partition !== partition) continue;
      this.downloads.delete(id);
      try {
        entry.item?.cancel(); // an interrupted one too: it could still be resumed
      } catch {
        // already gone
      }
    }
    this.onDownloadsChanged();
  }

  ensurePartitionConfigured(partition: string): void {
    if (this.configuredPartitions.has(partition)) return;
    this.configuredPartitions.add(partition);

    const ses = session.fromPartition(partition);
    ses.setUserAgent(CHROME_USER_AGENT);
    this.applySpellcheckTo(partition);

    // 1. EasyList + EasyPrivacy Network Ad & Tracker Blocker (with fallback domain list)
    const blockable = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
    ses.webRequest.onBeforeRequest(blockable, (details, callback) => {
      const settings = this.getSettings();
      if (!settings.adBlockerEnabled || details.resourceType === 'mainFrame') {
        callback({ cancel: false });
        return;
      }

      const pageUrl =
        details.webContents && !details.webContents.isDestroyed()
          ? details.webContents.getURL()
          : '';
      const pageHost =
        (pageUrl ? extractHostname(pageUrl) : null) ||
        (details.referrer ? extractHostname(details.referrer) : null);

      if (pageHost && this.isAdblockPaused(partition, pageHost)) {
        callback({ cancel: false });
        return;
      }

      const blocked = this.adblockEngine.shouldBlock({
        url: details.url,
        sourceUrl: pageUrl || details.referrer,
        resourceType: details.resourceType,
      });
      callback({ cancel: blocked });
    });

    // Google sign-in needs the native User-Agent (a session has one listener for this event)
    ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      const requestHeaders = rewriteUserAgentHeader(details.url, details.requestHeaders, {
        native: NATIVE_USER_AGENT,
        clean: CHROME_USER_AGENT,
      });
      callback(requestHeaders ? { requestHeaders } : {});
    });

    // 2. Deny-by-default Permission Check Handler (synchronous, double-keyed for cross-origin embeds)
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      if (AUTO_ALLOW_PERMISSIONS.has(permission)) return true;
      if (permission === 'openExternal') return false;
      const origin = this.normalizeOrigin(
        requestingOrigin || details?.securityOrigin || details?.requestingUrl || ''
      );
      if (!origin) return false;
      const topOrigin = this.resolveTopOriginForCheck(wc, origin, details);
      if (!topOrigin) return false;
      if (permission === 'media') {
        const mt = details?.mediaType;
        if (mt === 'video') {
          return this.permissionMemory.get(this.permissionKey(partition, origin, 'media:video', topOrigin)) === 'allow';
        }
        if (mt === 'audio') {
          return this.permissionMemory.get(this.permissionKey(partition, origin, 'media:audio', topOrigin)) === 'allow';
        }
        return (
          this.permissionMemory.get(this.permissionKey(partition, origin, 'media:video', topOrigin)) === 'allow' ||
          this.permissionMemory.get(this.permissionKey(partition, origin, 'media:audio', topOrigin)) === 'allow'
        );
      }
      return this.permissionMemory.get(this.permissionKey(partition, origin, permission, topOrigin)) === 'allow';
    });

    // 3. Deny-by-default Permission Request Handler
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      if (AUTO_ALLOW_PERMISSIONS.has(permission)) {
        callback(true);
        return;
      }

      const rawOrigin = details.requestingUrl || (!wc.isDestroyed() ? wc.getURL() : '');
      const origin = this.normalizeOrigin(rawOrigin);
      // The user knows the page in the address bar, not the frame inside it. mainFrame.url is the
      // loaded page; getURL() may already name the address the user is going to.
      const embedderHost =
        details.isMainFrame === false
          ? (!wc.isDestroyed() && extractHostname(wc.mainFrame.url)) || t(this.getSettings().language, 'common.unknownPage')
          : null;

      // Special strict handling for external protocol launches:
      // NEVER remembered permanently, blocks dangerous OS schemes, always shows exact target URL!
      if (permission === 'openExternal') {
        const extUrl = (details as { externalURL?: string }).externalURL || '';
        void this.promptForExternalUrl(origin || t(this.getSettings().language, 'common.unknownSite'), extUrl).then((allowed) => {
          callback(allowed);
        });
        return;
      }

      if (!origin) {
        callback(false);
        return;
      }
      const pageOrigin = !wc.isDestroyed()
        ? this.normalizeOrigin(wc.mainFrame?.origin ?? wc.getURL())
        : null;
      if (details.isMainFrame === false && !pageOrigin) {
        callback(false);
        return;
      }
      const topOrigin =
        details.isMainFrame === true ? origin : (pageOrigin ?? origin);

      if (permission === 'media') {
        const mediaTypes = (details as { mediaTypes?: Array<'video' | 'audio'> }).mediaTypes;
        const subkeys = resolveMediaPermissionKeys(mediaTypes);
        for (const subkey of subkeys) {
          if (this.permissionMemory.get(this.permissionKey(partition, origin, subkey, topOrigin)) === 'deny') {
            callback(false);
            return;
          }
        }
        const undecided = subkeys.filter(
          (subkey) =>
            this.permissionMemory.get(this.permissionKey(partition, origin, subkey, topOrigin)) !== 'allow'
        );
        if (undecided.length === 0) {
          if (!wc.isDestroyed()) this.recordMediaGrants(wc.id, origin, subkeys.map((k) => MEDIA_GRANT_KINDS[k]));
          callback(true);
          return;
        }
        const mediaLabel = getMediaPermissionLabel(undecided, this.getSettings().language);
        void this.promptForPermissionKeys(
          partition,
          topOrigin,
          origin,
          undecided,
          mediaLabel,
          embedderHost
        ).then((allowed) => {
          if (allowed && !wc.isDestroyed()) {
            this.recordMediaGrants(wc.id, origin, subkeys.map((k) => MEDIA_GRANT_KINDS[k]));
          }
          callback(allowed);
        });
        return;
      }

      if (permission === 'display-capture') {
        callback(true); // the screen picker below asks
        return;
      }

      const labelKey = PROMPTABLE_PERMISSION_KEYS[permission];
      if (!labelKey) {
        callback(false);
        return;
      }
      const label = t(this.getSettings().language, labelKey);

      const key = this.permissionKey(partition, origin, permission, topOrigin);
      const remembered = this.permissionMemory.get(key);
      if (remembered) {
        callback(remembered === 'allow');
        return;
      }

      void this.promptForPermissionKeys(
        partition,
        topOrigin,
        origin,
        [permission],
        label,
        embedderHost
      ).then((allowed) => {
        callback(allowed);
      });
    });

    // 4. Screen sharing: the picker is the question, and its answer is never remembered
    ses.setDisplayMediaRequestHandler((request, callback) => {
      void this.chooseScreen(request).then((streams) => callback(streams));
    });

    // 5. Download Manager (`will-download`)
    ses.on('will-download', (event, item) => {
      if (this.closedPartitions.has(partition)) {
        event.preventDefault();
        return;
      }
      if (!this.chooseSavePath(partition, item)) {
        event.preventDefault();
        return;
      }
      const id = `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const dlState: DownloadItemState = {
        id,
        filename: item.getFilename(),
        url: item.getURL(),
        savePath: item.getSavePath(),
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        state: 'progressing',
        startedAt: Date.now(),
      };

      this.downloads.set(id, { state: dlState, partition, item });
      this.onDownloadsChanged();

      let lastNotify = 0;
      item.on('updated', (_e, state) => {
        dlState.savePath = item.getSavePath() || dlState.savePath;
        dlState.receivedBytes = item.getReceivedBytes();
        dlState.totalBytes = item.getTotalBytes();
        dlState.state = state === 'interrupted' ? 'interrupted' : 'progressing';
        const now = Date.now();
        if (now - lastNotify > 200) {
          lastNotify = now;
          this.onDownloadsChanged();
        }
      });

      item.once('done', (_e, state) => {
        dlState.savePath = item.getSavePath() || dlState.savePath;
        dlState.receivedBytes = item.getReceivedBytes();
        dlState.totalBytes = item.getTotalBytes();
        dlState.state =
          state === 'completed'
            ? 'completed'
            : state === 'cancelled'
              ? 'cancelled'
              : 'interrupted';
        const entry = this.downloads.get(id);
        if (entry) {
          entry.item = undefined;
        }
        this.onDownloadsChanged();
      });
    });
  }

  private async chooseScreen(request: DisplayMediaRequestHandlerHandlerRequest): Promise<Streams | null> {
    const wc = request.frame && webContents.fromFrame(request.frame);
    const origin = this.normalizeOrigin(request.securityOrigin);
    if (!wc || !origin || !request.videoRequested || !request.userGesture || !this.isPageInView(wc.id)) return null;
    const choice = await this.screenShare.ask(wc, {
      host: extractHostname(origin) ?? origin,
      embedderHost: request.frame?.parent
        ? extractHostname(wc.mainFrame.url) || t(this.getSettings().language, 'common.unknownPage')
        : null,
      wantsAudio: request.audioRequested,
    });
    if (!choice) return null;
    this.recordMediaGrants(wc.id, origin, ['screen']);
    return { video: choice.source, ...(choice.systemAudio ? { audio: 'loopback' as const } : {}) };
  }

  private permissionKey(
    partition: string,
    origin: string,
    permKey: string,
    topOrigin: string = origin
  ): string {
    return topOrigin !== origin
      ? `${partition}|${topOrigin}|${origin}|${permKey}`
      : `${partition}|${origin}|${permKey}`;
  }

  private resolveTopOriginForCheck(
    wc: Electron.WebContents | null,
    origin: string,
    details?: { isMainFrame?: boolean; embeddingOrigin?: string }
  ): string | null {
    if (details?.isMainFrame === true) return origin;
    if (details?.embeddingOrigin) {
      return this.normalizeOrigin(details.embeddingOrigin);
    }
    const pageOrigin =
      wc && !wc.isDestroyed() ? this.normalizeOrigin(wc.mainFrame?.origin ?? wc.getURL()) : null;
    if (details?.isMainFrame === false) return pageOrigin;
    return pageOrigin ?? origin;
  }

  private normalizeOrigin(rawUrl: string): string | null {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
      return null;
    } catch {
      return null;
    }
  }

  async openExternalWithPrompt(
    origin: string,
    externalUrl: string,
    userInitiated = false
  ): Promise<boolean> {
    const allowed = await this.promptForExternalUrl(origin, externalUrl, userInitiated);
    if (!allowed) return false;
    try {
      await shell.openExternal(externalUrl);
      return true;
    } catch {
      return false;
    }
  }

  private async promptForExternalUrl(
    origin: string,
    externalUrl: string,
    userInitiated = false
  ): Promise<boolean> {
    if (!externalUrl || this.externalPromptInFlight) return false;
    // A page must not be able to trap the user in an endless loop of modal dialogs
    const cooldownKey = origin.replace(/^https?:\/\//, '');
    if (!userInitiated && Date.now() < (this.externalDeniedUntil.get(cooldownKey) ?? 0)) return false;
    if (!isAllowedExternalScheme(externalUrl)) {
      return false;
    }
    let scheme = '';
    try {
      scheme = new URL(externalUrl).protocol.toLowerCase();
    } catch {
      return false;
    }
    const lang = this.getSettings().language;
    this.externalPromptInFlight = true;
    try {
      const res = await dialog.showMessageBox(this.window, {
        type: 'warning',
        title: t(lang, 'external.title'),
        message: t(lang, 'external.message', { origin: formatSiteForPrompt(origin), scheme }),
        detail: t(lang, 'external.detail', { url: formatExternalUrlForPrompt(externalUrl, lang) }),
        buttons: [t(lang, 'common.open'), t(lang, 'common.cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      const allowed = res.response === 0;
      if (allowed) this.externalDeniedUntil.delete(cooldownKey);
      else this.externalDeniedUntil.set(cooldownKey, Date.now() + EXTERNAL_DENY_COOLDOWN_MS);
      return allowed;
    } catch {
      return false;
    } finally {
      this.externalPromptInFlight = false;
    }
  }

  /** Repeated requests for the same permission share one dialog instead of stacking up. */
  private promptForPermissionKeys(
    partition: string,
    topOrigin: string,
    origin: string,
    permissionKeys: string[],
    label: string,
    embedderHost: string | null
  ): Promise<boolean> {
    const promptKey = `${partition}|${topOrigin}|${origin}|${permissionKeys.join('+')}|${embedderHost ?? ''}`;
    const pending = this.permissionPrompts.get(promptKey);
    if (pending) return pending;
    // A page must not be able to bring the dialog back until the user gives in
    if (Date.now() < (this.permissionDismissedUntil.get(promptKey) ?? 0)) return Promise.resolve(false);
    const prompt = this.showPermissionPrompt(
      partition,
      topOrigin,
      origin,
      permissionKeys,
      label,
      embedderHost,
      promptKey
    ).finally(() => this.permissionPrompts.delete(promptKey));
    this.permissionPrompts.set(promptKey, prompt);
    return prompt;
  }

  private async showPermissionPrompt(
    partition: string,
    topOrigin: string,
    origin: string,
    permissionKeys: string[],
    label: string,
    embedderHost: string | null,
    promptKey: string
  ): Promise<boolean> {
    const lang = this.getSettings().language;
    try {
      const res = await dialog.showMessageBox(this.window, {
        type: 'question',
        title: t(lang, 'perm.dialogTitle'),
        message: embedderHost
          ? t(lang, 'perm.dialogMessageEmbedded', {
              origin: formatSiteForPrompt(origin),
              embedder: formatSiteForPrompt(embedderHost),
              label,
            })
          : t(lang, 'perm.dialogMessage', { origin: formatSiteForPrompt(origin), label }),
        detail: t(lang, 'perm.dialogDetail'),
        buttons: [t(lang, 'perm.allow'), t(lang, 'perm.deny'), t(lang, 'perm.notNow')],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
      });

      if (res.response === 2) {
        this.permissionDismissedUntil.set(promptKey, Date.now() + PERMISSION_DISMISS_COOLDOWN_MS);
        return false;
      }
      const allowed = res.response === 0;
      const decision: PermissionDecision = allowed ? 'allow' : 'deny';
      for (const permKey of permissionKeys) {
        this.permissionMemory.set(
          this.permissionKey(partition, origin, permKey, topOrigin),
          decision
        );
      }
      if (partition.startsWith('persist:')) {
        this.savePermissions();
      }
      return allowed;
    } catch {
      return false;
    }
  }
}
