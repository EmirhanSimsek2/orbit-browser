/**
 * Minimal in-memory stand-in for the `electron` module, so main process code can be tested with
 * plain Node. `npm test` maps `electron` to this file (esbuild --alias).
 */
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

type BeforeSendHeadersListener = (
  details: { url: string; requestHeaders: Record<string, string> },
  callback: (response: { requestHeaders?: Record<string, string> }) => void
) => void;

type PermissionRequestHandler = (
  wc: StubWebContents,
  permission: string,
  callback: (allowed: boolean) => void,
  details: { requestingUrl?: string; mediaTypes?: string[]; isMainFrame?: boolean }
) => void;

type PermissionCheckHandler = (
  wc: StubWebContents | null,
  permission: string,
  requestingOrigin: string,
  details?: { isMainFrame?: boolean; embeddingOrigin?: string; mediaType?: string; requestingUrl?: string }
) => boolean;

type DisplayMediaHandler = (request: unknown, callback: (streams: unknown) => void) => void;

/** What a fake server answers to `net.request`. */
interface StubResponse {
  status?: number;
  redirect?: string;
  body?: Buffer;
}

/** Test controls: what native dialogs answer, and what the code under test did. */
export const stub = {
  userData: path.join(os.tmpdir(), 'orbit-stub-user-data'),
  dialogAnswers: [] as number[],
  dialogs: [] as Array<{
    parent?: unknown;
    title?: string;
    message?: string;
    detail?: string;
    buttons?: string[];
    defaultId?: number;
    cancelId?: number;
    noLink?: boolean;
  }>,
  clearedPartitions: [] as string[],
  views: [] as WebContentsView[],
  beforeSendHeaders: new Map<string, BeforeSendHeadersListener>(),
  beforeRequestFilters: new Map<string, { urls: string[] }>(),
  permissionChecks: new Map<string, PermissionCheckHandler>(),
  permissionRequests: new Map<string, PermissionRequestHandler>(),
  downloadListeners: new Map<string, (event: unknown, item: unknown) => void>(),
  displayMediaHandlers: new Map<string, DisplayMediaHandler>(),
  openedPaths: [] as string[],
  startedDownloads: [] as string[],
  /** Spell checker of each session. */
  spellcheck: new Map<string, { enabled: boolean; languages: string[] }>(),
  clearedAuthCaches: [] as string[],
  /** Makes clearing a session's cache fail. */
  failClearCache: false,
  /** Makes safeStorage unusable. */
  failEncryption: false,
  /** Makes safeStorage.decryptStringAsync request re-encryption. */
  shouldReEncrypt: false,
  /** Holds clearStorageData() back until it resolves. */
  clearGate: null as Promise<void> | null,
  /** Order of page closings and session clears. */
  timeline: [] as string[],
  /** Requests sent through `net.request`, each followed redirect included. */
  netRequests: [] as Array<{ url: string; credentials?: string }>,
  /** Answers of `net.request` by address; an address without one fails. */
  netResponses: new Map<string, StubResponse>(),
  abortedRequests: 0,
  /** Items of the last native menu. */
  menu: [] as Array<{ label?: string; type?: string }>,
  reset(): void {
    this.netRequests = [];
    this.netResponses.clear();
    this.abortedRequests = 0;
    this.menu = [];
    this.beforeRequestFilters.clear();
    this.permissionChecks.clear();
    this.permissionRequests.clear();
    this.downloadListeners.clear();
    this.displayMediaHandlers.clear();
    this.openedPaths = [];
    this.startedDownloads = [];
    this.spellcheck.clear();
    this.clearedAuthCaches = [];
    this.failClearCache = false;
    this.failEncryption = false;
    this.shouldReEncrypt = false;
    this.clearGate = null;
    this.timeline = [];
    this.dialogAnswers = [];
    this.dialogs = [];
    this.clearedPartitions = [];
    this.views = [];
    this.beforeSendHeaders.clear();
  },
};

function answerDialog(options: { title?: string; cancelId?: number }, parent?: unknown): number {
  stub.dialogs.push({ ...options, parent });
  return stub.dialogAnswers.shift() ?? options.cancelId ?? 0;
}

let nextWebContentsId = 1;

export class StubWebContents extends EventEmitter {
  id = nextWebContentsId++;
  destroyed = false;
  focused = 0;
  url = '';
  title = '';
  /** Simulates a page whose `beforeunload` handler asks to stay. */
  hasUnsavedChanges = false;
  /** Simulates unload handlers that still run after close() returned. */
  closesSlowly = false;
  loadedUrls: string[] = [];
  loadOptions: unknown[] = [];
  reloads = 0;
  findCalls: Array<{ text: string; options: { forward?: boolean; findNext?: boolean } }> = [];
  /** Messages from the page's preload arrive here; `sent` holds those to it. */
  ipc = new EventEmitter();
  sent: Array<{ channel: string; args: unknown[] }> = [];
  send = (channel: string, ...args: unknown[]) => void this.sent.push({ channel, args });
  windowOpenHandler:
    | ((details: { url: string; disposition: string; referrer?: unknown; postBody?: unknown }) => unknown)
    | null = null;
  private zoom = 1;
  visualZoomLimits: [number, number] = [1, 1];
  visualZoomCalls: Array<[number, number]> = [];
  historyEntries: Array<{ url: string; title: string }> = [];
  historyIndex = -1;
  restoredHistories: Array<{ entries: Array<{ url: string; title: string }>; index: number }> = [];
  navigationHistory = {
    canGoBack: () => this.historyIndex > 0,
    canGoForward: () => this.historyIndex >= 0 && this.historyIndex < this.historyEntries.length - 1,
    goBack: () => {
      if (this.historyIndex <= 0) return;
      this.historyIndex--;
      const entry = this.historyEntries[this.historyIndex];
      this.url = entry.url;
      this.title = entry.title;
      this.emit('did-navigate', {}, entry.url);
    },
    goForward: () => {
      if (this.historyIndex < 0 || this.historyIndex >= this.historyEntries.length - 1) return;
      this.historyIndex++;
      const entry = this.historyEntries[this.historyIndex];
      this.url = entry.url;
      this.title = entry.title;
      this.emit('did-navigate', {}, entry.url);
    },
    getAllEntries: () =>
      this.historyEntries.length > 0
        ? this.historyEntries.map((e) => ({ ...e }))
        : this.url
          ? [{ url: this.url, title: this.title }]
          : [],
    getActiveIndex: () => (this.historyEntries.length > 0 ? this.historyIndex : this.url ? 0 : -1),
    getEntryAtIndex: (i: number) =>
      this.historyEntries[i] ?? (i === 0 && this.url ? { url: this.url, title: this.title } : null),
    restore: async (opts: { entries: Array<{ url: string; title: string }>; index: number }) => {
      this.restoredHistories.push({ entries: opts.entries.map((e) => ({ ...e })), index: opts.index });
      this.historyEntries = opts.entries.map((e) => ({ ...e }));
      this.historyIndex = opts.index;
      const active = this.historyEntries[this.historyIndex];
      if (active) {
        this.url = active.url;
        this.title = active.title;
        this.emit('did-navigate', {}, active.url);
      }
    },
  };

  /** Set by WebContentsView. */
  session: unknown = undefined;
  get mainFrame(): { url: string; origin: string } {
    return { url: this.url, origin: this.url ? new URL(this.url).origin : 'null' };
  }

  focusedFrame: { url: string } | null = null;

  isDestroyed = () => this.destroyed;
  getURL = () => this.url;
  getTitle = () => this.title;
  getZoomFactor = () => this.zoom;
  setZoomFactor = (z: number) => void (this.zoom = z);
  setVisualZoomLevelLimits = async (min: number, max: number) => {
    this.visualZoomLimits = [min, max];
    this.visualZoomCalls.push([min, max]);
  };
  setAudioMuted = () => undefined;
  isCurrentlyAudible = () => false;
  insertCSS = async () => '';
  executedScripts: string[] = [];
  executeJavaScript = async (code: string) => void this.executedScripts.push(code);
  /** Holds screenshots back until it resolves. */
  captureGate: Promise<void> | null = null;
  capturePage = async () => {
    await this.captureGate;
    return { isEmpty: () => false, toJPEG: () => Buffer.from('jpeg') };
  };
  stopFindInPage = () => undefined;
  reload = () => void this.reloads++;
  focus = () => void this.focused++;
  downloadURL = (url: string) => void stub.startedDownloads.push(url);
  setWindowOpenHandler = (h: typeof this.windowOpenHandler) => void (this.windowOpenHandler = h);
  findInPage = (text: string, options: { forward?: boolean; findNext?: boolean }) =>
    void this.findCalls.push({ text, options });

  async loadURL(url: string, options?: unknown): Promise<void> {
    this.loadedUrls.push(url);
    this.loadOptions.push(options);
    this.commit(url);
  }

  /** Simulate a finished main-frame navigation. */
  commit(url: string): void {
    this.historyEntries = this.historyEntries.slice(0, this.historyIndex + 1);
    this.historyEntries.push({ url, title: this.title });
    this.historyIndex = this.historyEntries.length - 1;
    this.url = url;
    this.emit('did-navigate', {}, url);
  }

  close(opts?: { waitForBeforeUnload: boolean }): void {
    if (this.destroyed) return;
    if (opts?.waitForBeforeUnload && this.hasUnsavedChanges) {
      let leave = false;
      this.emit('will-prevent-unload', { preventDefault: () => (leave = true) });
      if (!leave) return;
    }
    if (this.closesSlowly) setTimeout(() => this.finishClose(), 5);
    else this.finishClose();
  }

  private finishClose(): void {
    this.destroyed = true;
    stub.timeline.push(`closed ${this.url}`);
    this.emit('destroyed');
  }
}

export class WebContentsView {
  webContents = new StubWebContents();
  constructor(public options?: { webPreferences?: { partition?: string } }) {
    this.webContents.session = session.fromPartition(options?.webPreferences?.partition ?? '');
    stub.views.push(this);
  }
  bounds: { x: number; y: number; width: number; height: number } | null = null;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    this.bounds = bounds;
  }
  setBackgroundColor(): void {}
}

export class BaseWindow extends EventEmitter {
  children = new Set<unknown>();
  contentView = {
    addChildView: (v: unknown) => void this.children.add(v),
    removeChildView: (v: unknown) => void this.children.delete(v),
  };
  destroyed = false;
  isDestroyed = () => this.destroyed;
  fullScreen = false;
  isFullScreen = () => this.fullScreen;
  setFullScreen = (on: boolean) => void (this.fullScreen = on);
  getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
}

export class BrowserWindow extends BaseWindow {
  webContents = new StubWebContents();
  private static owners = new WeakMap<StubWebContents, BrowserWindow>();
  constructor() {
    super();
    BrowserWindow.owners.set(this.webContents, this);
  }
  static fromWebContents(wc: StubWebContents): BrowserWindow | null {
    return BrowserWindow.owners.get(wc) ?? null;
  }
}

const sessions = new Map<string, unknown>();

export const session = {
  fromPartition(partition: string): unknown {
    if (!sessions.has(partition)) {
      sessions.set(partition, {
        isPersistent: () => partition.startsWith('persist:'),
        setUserAgent: () => undefined,
        setPermissionCheckHandler: (handler: PermissionCheckHandler) =>
          void stub.permissionChecks.set(partition, handler),
        setPermissionRequestHandler: (handler: PermissionRequestHandler) =>
          void stub.permissionRequests.set(partition, handler),
        setDisplayMediaRequestHandler: (handler: DisplayMediaHandler) =>
          void stub.displayMediaHandlers.set(partition, handler),
        on: (event: string, listener: (event: unknown, item: unknown) => void) => {
          if (event === 'will-download') stub.downloadListeners.set(partition, listener);
        },
        webRequest: {
          onBeforeRequest: (filter: { urls: string[] }) =>
            void stub.beforeRequestFilters.set(partition, filter),
          onBeforeSendHeaders: (_filter: unknown, listener: BeforeSendHeadersListener) =>
            void stub.beforeSendHeaders.set(partition, listener),
        },
        availableSpellCheckerLanguages: ['de', 'en-US', 'tr'],
        getSpellCheckerLanguages: () => stub.spellcheck.get(partition)?.languages ?? [],
        setSpellCheckerEnabled: (enabled: boolean) =>
          void stub.spellcheck.set(partition, { languages: [], ...stub.spellcheck.get(partition), enabled }),
        setSpellCheckerLanguages: (languages: string[]) =>
          void stub.spellcheck.set(partition, { enabled: true, ...stub.spellcheck.get(partition), languages }),
        downloadURL: (url: string) => void stub.startedDownloads.push(url),
        clearStorageData: async () => {
          stub.clearedPartitions.push(partition);
          stub.timeline.push(`cleared ${partition}`);
          await stub.clearGate;
        },
        clearCache: async () => {
          if (stub.failClearCache) throw new Error('simulated');
        },
        clearAuthCache: async () => void stub.clearedAuthCaches.push(partition),
        fetch: async () => Promise.reject(new Error('offline')),
      });
    }
    return sessions.get(partition);
  },
};

export const app = {
  userAgentFallback: 'Mozilla/5.0 orbit-browser/0.1.0 Chrome/150.0.0.0 Electron/45.8.0 Safari/537.36',
  getPath: () => stub.userData,
  getLocale: () => 'tr',
  getAppMetrics: () => [],
};

export const dialog = {
  showMessageBox: async (win: unknown, options: { title?: string; cancelId?: number }) => ({
    response: answerDialog(options, win),
  }),
  showMessageBoxSync: (win: unknown, options: { title?: string; cancelId?: number }) =>
    answerDialog(options, win),
};

/** Behaves like Electron's ClientRequest with `redirect: 'manual'`. */
class StubClientRequest extends EventEmitter {
  private url: string;
  private aborted = false;
  private followed = false;
  constructor(private options: { url: string; credentials?: string; redirect?: string }) {
    super();
    this.url = options.url;
  }
  end(): void {
    setImmediate(() => {
      this.emit('close'); // Electron's request closes when it is sent, before the response
      this.send();
    });
  }
  followRedirect(): void {
    this.followed = true;
  }
  abort(): void {
    if (this.aborted) return;
    this.aborted = true;
    stub.abortedRequests++;
    this.emit('abort');
  }
  private send(): void {
    if (this.aborted) return;
    stub.netRequests.push({ url: this.url, credentials: this.options.credentials });
    const answer = stub.netResponses.get(this.url);
    if (!answer) {
      this.emit('error', new Error('offline'));
      return;
    }
    if (answer.redirect) {
      if (this.options.redirect !== 'manual') throw new Error('redirects must be handled by hand');
      this.followed = false;
      this.emit('redirect', 302, 'GET', answer.redirect, {});
      if (this.aborted) return;
      if (!this.followed) {
        this.emit('error', new Error('Redirect was cancelled'));
        return;
      }
      this.url = answer.redirect;
      this.send();
      return;
    }
    this.emit('response', Object.assign(Readable.from([answer.body ?? Buffer.alloc(0)]), {
      statusCode: answer.status ?? 200,
      headers: { 'content-type': 'image/png' },
    }));
  }
}

/** The frame of a screen-share request is the fake page itself. */
export const webContents = { fromFrame: (frame: { wc?: StubWebContents }) => frame.wc };
export const desktopCapturer = {
  getSources: async () =>
    ['screen:0:0', 'window:7:0'].map((id) => ({ id, name: id, thumbnail: { isEmpty: () => true } })),
};

export const net = {
  fetch: async () => Promise.reject(new Error('offline')),
  request: (options: { url: string; credentials?: string; redirect?: string }) =>
    new StubClientRequest(options),
};
export const shell = { openExternal: async () => undefined, openPath: async (p: string) => (stub.openedPaths.push(p), '') };
export class ClipboardItem {
  constructor(public items: Record<string, string>) {}
}
export const clipboard = {
  text: '',
  writeText: (text: string) => void (clipboard.text = text),
  /** Formats of the last write(). */
  types: [] as string[],
  write: async ([item]: ClipboardItem[]) => {
    clipboard.text = item.items['text/plain'] ?? '';
    clipboard.types = Object.keys(item.items);
  },
  readText: async () => clipboard.text,
  clear: () => void (clipboard.text = ''),
};
/** Reversible, but like the real one its output does not contain the text. */
export const safeStorage = {
  isAsyncEncryptionAvailable: async () => !stub.failEncryption,
  encryptStringAsync: async (text: string) => Buffer.from(text).map((b) => b ^ 0x5a) as Buffer,
  decryptStringAsync: async (data: Buffer) => {
    if (stub.failEncryption) throw new Error('simulated');
    return { result: Buffer.from(data.map((b) => b ^ 0x5a)).toString(), shouldReEncrypt: stub.shouldReEncrypt };
  },
};
export const Menu = {
  buildFromTemplate: (items: typeof stub.menu) => {
    stub.menu = items;
    return { popup: () => undefined };
  },
};
/** For the preload of web pages: `emit()` plays main, `sent` holds what the preload told it. */
export const ipcRenderer = Object.assign(new EventEmitter(), {
  sent: [] as Array<{ channel: string; args: unknown[] }>,
  send: (channel: string, ...args: unknown[]) => void ipcRenderer.sent.push({ channel, args }),
});
export const nativeImage = { createFromBuffer: () => ({ isEmpty: () => true }) };
