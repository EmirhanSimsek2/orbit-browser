import './relaunch';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  powerMonitor,
  session,
  shell,
} from 'electron';
import path from 'node:path';
import type {
  BrowserSettings,
  CreateWorkspaceInput,
  PasswordAnswer,
  PasswordGenerateOptions,
  PasswordUpsertInput,
  ScreenShareAnswer,
  UpdateWorkspaceInput,
  ViewportBounds,
  WorkspaceAppearance,
} from '../shared/types';
import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import { IPC } from '../shared/ipc';
import { StorageEngine } from './storage';
import { BrowserController } from './browserController';
import { CHROME_USER_AGENT } from './sessionPolicy';
import { getDetectedBrowserBookmarkPaths, readBookmarkFiles } from './bookmarksImport';
import {
  createHandleSecure,
  isAllowedRendererUrl,
  isTrustedSender,
  requireString,
} from './ipcSecurity';
import { normalizeFilePathForCompare } from './fileUtils';
import { ErrorLog } from './errorLog';
import { createClientCertificateHandler } from './clientCertificate';
import { extractLaunchUrls } from './launchArgs';
import { withStartupPage } from './startupPage';
import { leaveRestoredFullscreen, rememberMaximizedBeforeFullscreen } from './windowState';
import {
  getDefaultBrowserStatus,
  registerAndOpenDefaultBrowserSettings,
  repairDefaultBrowser,
  repairRegistrationOnStartup,
} from './defaultBrowser';

// P0: Enforce single instance so two processes can NEVER corrupt state.json or Chromium profiles
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// Clean Chrome User-Agent globally: some sites refuse Electron's own one. Google sign-in is the
// opposite case and gets the native User-Agent in sessionPolicy.ts.
app.userAgentFallback = CHROME_USER_AGENT;

const errorLog = new ErrorLog(path.join(app.getPath('userData'), 'logs'));
errorLog.captureConsoleErrors();

function currentLang() {
  return controller?.getLanguage() ?? DEFAULT_UI_LANGUAGE;
}

/** Without this a failed start leaves a process with no window and no message. */
function failStartup(err: unknown): void {
  console.error('[Startup] Orbit could not start:', err);
  const lang = currentLang();
  dialog.showErrorBox(
    t(lang, 'main.startupErrorTitle'),
    t(lang, 'main.startupErrorBody', {
      detail: err instanceof Error ? err.message : String(err),
      logPath: errorLog.filePath,
    })
  );
  app.exit(1);
}

process.on('uncaughtException', (err) => {
  if (!startupFinished) {
    failStartup(err);
    return;
  }
  // The state is saved after every change, so keep the user's pages open instead of quitting
  console.error('[Main] Uncaught exception:', err);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC.TOAST_EVENT, t(currentLang(), 'main.unexpectedErrorToast'));
  }
});
process.on('unhandledRejection', (reason) => console.error('[Main] Unhandled rejection:', reason));

let startupFinished = false;
let mainWindow: BrowserWindow | null = null;
let storage: StorageEngine | null = null;
let controller: BrowserController | null = null;
let allowedRendererPath = '';
let pendingLaunchUrls: string[] = [];
let closeWithoutAsking = false;

/** A shell that keeps crashing must not reload forever. */
const MAX_SHELL_RELOADS = 3;
const SHELL_RELOAD_WINDOW_MS = 60_000;
/** After this time a Windows shutdown that did not happen was cancelled by the user or another app. */
const CANCELLED_SHUTDOWN_MS = 60_000;

const handleSecure = createHandleSecure(ipcMain, (event) =>
  isTrustedSender(
    event,
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
    allowedRendererPath
  )
);

function hardenDefaultSession(): void {
  const def = session.defaultSession;
  def.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders };
    for (const key of Object.keys(requestHeaders)) {
      const lower = key.toLowerCase();
      if (lower === 'cookie' || lower === 'referer' || lower === 'origin') {
        delete requestHeaders[key];
      }
    }
    callback({ requestHeaders });
  });
  def.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const responseHeaders = details.responseHeaders ? { ...details.responseHeaders } : {};
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase() === 'set-cookie') {
        delete responseHeaders[key];
      }
    }
    callback({ responseHeaders });
  });
  // Only the shell runs in this session and it needs no web permission
  def.setPermissionCheckHandler(() => false);
  def.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  void def.clearStorageData({ storages: ['cookies'] }).catch(() => {});
}

function createWindow(): void {
  // Remove Electron's default application menu (prevents Ctrl+Shift+R UI reload & Ctrl+= UI zoom bugs)
  Menu.setApplicationMenu(null);
  hardenDefaultSession();

  const dataDir = path.join(app.getPath('userData'), 'orbit-data');
  storage = new StorageEngine(
    dataDir,
    (errorMsg) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.TOAST_EVENT, errorMsg);
      }
    },
    () => controller?.notifyStateChanged()
  );
  const savedState = storage.loadState();
  // A link that started Orbit is the page to show
  const initialState = pendingLaunchUrls.length > 0 ? savedState : withStartupPage(savedState);

  const rendererPath = path.join(__dirname, '../renderer/index.html');
  allowedRendererPath = normalizeFilePathForCompare(rendererPath);

  mainWindow = new BrowserWindow({
    // Electron 45 experimental option: persists window bounds and maximized state across restarts
    name: 'orbit-main',
    windowStatePersistence: true,
    width: 1380,
    height: 860,
    minWidth: 920,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0f0f0f',
    title: 'Orbit Browser',
    icon: path.join(__dirname, '../../assets/orbit.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Closing Orbit during a fullscreen video saves fullscreen=true; always leave fullscreen at start
  const maximizedMarker = path.join(app.getPath('userData'), 'maximized-before-fullscreen');
  leaveRestoredFullscreen(mainWindow, maximizedMarker);

  // P0: Lock main UI window so external links/files can NEVER navigate it and gain window.orbit access
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedRendererUrl(targetUrl, allowedRendererPath)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Fires for reloads too: whatever overlay the old document had open is gone
  mainWindow.webContents.on('did-navigate', () => controller?.handleShellReloaded());

  // Without this a crashed UI leaves a dead window that cannot even be closed (frameless)
  let shellCrashes: number[] = [];
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || !mainWindow || mainWindow.isDestroyed()) return;
    console.error(`Shell renderer gone: ${details.reason}`);
    const now = Date.now();
    shellCrashes = [...shellCrashes.filter((t) => now - t < SHELL_RELOAD_WINDOW_MS), now];
    if (shellCrashes.length <= MAX_SHELL_RELOADS) {
      mainWindow.webContents.reload();
      return;
    }
    const lang = currentLang();
    dialog.showErrorBox(t(lang, 'main.uiCrashTitle'), t(lang, 'main.uiCrashBody'));
    closeWithoutAsking = true;
    mainWindow.close();
  });

  // Keep layout zoom at 100% so WebContentsView bounds never drift; pinch zoom unlocks when no page view is attached
  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow?.webContents.setZoomFactor(1.0);
    controller?.syncShellVisualZoom();
  });

  controller = new BrowserController(mainWindow, storage, initialState, {
    onStateBroadcast: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.STATE_CHANGED, state);
      }
    },
    onBookmarksChanged: (bookmarks) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.BOOKMARKS_CHANGED, bookmarks);
      }
    },
    onFocusShell: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.focus();
    },
    onShellVisualZoomLimits: (min, max) =>
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.setVisualZoomLevelLimits(min, max).catch(() => {})
        : undefined,
    onShortcut: (action) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.SHORTCUT_ACTION, action);
      }
    },
    onToast: (message) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.TOAST_EVENT, message);
      }
    },
    onFindResult: (result) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.FIND_RESULT, result);
      }
    },
    onAuthRequired: (req) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.AUTH_REQUIRED, req);
      }
    },
    onAuthCancelled: (requestId) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.AUTH_CANCELLED, requestId);
      }
    },
    onScreenShareRequested: (req) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.SCREEN_SHARE_REQUESTED, req);
      }
    },
    onScreenShareCancelled: (requestId) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.SCREEN_SHARE_CANCELLED, requestId);
      }
    },
  });

  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (controller?.handleKeyboardInput(input, 'shell')) {
      event.preventDefault();
    }
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send(IPC.WINDOW_MAXIMIZED, true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send(IPC.WINDOW_MAXIMIZED, false);
  });

  // Mouse side buttons (Back / Forward) on Windows
  mainWindow.on('app-command', (_event, cmd) => {
    if (cmd === 'browser-backward') {
      controller?.handleMouseNavigation('back');
    } else if (cmd === 'browser-forward') {
      controller?.handleMouseNavigation('forward');
    }
  });

  mainWindow.on('close', (event) => {
    if (!closeWithoutAsking && controller && !controller.confirmQuit()) {
      event.preventDefault();
      return;
    }
    controller?.flushAndSave();
    if (mainWindow) rememberMaximizedBeforeFullscreen(mainWindow, maximizedMarker);
  });

  // Windows is shutting down: a question would only hold it up, and nobody may be there to answer
  mainWindow.on('query-session-end', () => {
    closeWithoutAsking = true;
    setTimeout(() => (closeWithoutAsking = false), CANCELLED_SHUTDOWN_MS).unref();
  });

  // Windows-specific OS shutdown / logoff persistence hook
  mainWindow.on('session-end', () => {
    controller?.flushAndSave();
    if (mainWindow) rememberMaximizedBeforeFullscreen(mainWindow, maximizedMarker);
  });

  mainWindow.on('closed', () => {
    controller?.dispose();
    controller = null;
    mainWindow = null;
  });

  void mainWindow.loadFile(rendererPath);

  if (pendingLaunchUrls.length > 0) {
    controller.openExternalLaunchUrls(pendingLaunchUrls);
    pendingLaunchUrls = [];
  }
}

function safetySnapshotError(): string {
  return t(currentLang(), 'main.safetyBackupFailed');
}

/** For handlers that only take the id of something: anything but a string is refused. */
function handleById<Result>(channel: string, handler: (id: string) => Result): void {
  handleSecure(channel, (id: unknown) => handler(requireString(id, 'id')));
}

function registerIpc(): void {
  handleSecure(IPC.GET_STATE, () => controller?.getState());
  handleSecure(IPC.GET_BOOKMARKS, () => controller?.getBookmarks() ?? []);

  handleSecure(IPC.SET_VIEWPORT_BOUNDS, (bounds: ViewportBounds) => {
    controller?.setViewportBounds(bounds);
  });

  handleSecure(IPC.SET_OVERLAY_OPEN, (open: boolean, keepShellFocus?: boolean) => {
    controller?.setOverlayOpen(Boolean(open), Boolean(keepShellFocus));
  });

  handleSecure(IPC.WINDOW_ACTION, (action: 'minimize' | 'maximize' | 'close') => {
    if (!mainWindow) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') mainWindow.close();
  });

  handleSecure(IPC.IS_WINDOW_MAXIMIZED, () => mainWindow?.isMaximized() ?? false);

  // Workspaces
  handleSecure(IPC.CREATE_WORKSPACE, (input: CreateWorkspaceInput) =>
    controller?.createWorkspace(input)
  );
  handleSecure(IPC.CREATE_EPHEMERAL_WORKSPACE, () => controller?.createEphemeralWorkspace());
  handleSecure(IPC.UPDATE_WORKSPACE, (input: UpdateWorkspaceInput) =>
    controller?.updateWorkspaceWithPrompt(input) ?? null
  );
  handleById(IPC.DELETE_WORKSPACE, (workspaceId) =>
    controller?.confirmAndDeleteWorkspace(workspaceId) ?? false
  );
  handleById(IPC.SWITCH_WORKSPACE, (workspaceId) => {
    controller?.switchWorkspace(workspaceId);
  });
  handleSecure(
    IPC.REORDER_WORKSPACE,
    (draggedWorkspaceId: string, targetWorkspaceId: string) => {
      controller?.reorderWorkspace(draggedWorkspaceId, targetWorkspaceId);
    }
  );
  handleById(IPC.CLEAR_WORKSPACE_SESSION, (workspaceId) =>
    controller?.clearWorkspaceSession(workspaceId)
  );
  handleById(IPC.CLEAR_WORKSPACE_PERMISSIONS, (workspaceId) => {
    controller?.clearWorkspacePermissions(workspaceId);
  });

  // Theme Templates
  handleSecure(IPC.SAVE_THEME_TEMPLATE, (name: string, appearance: WorkspaceAppearance) =>
    controller?.saveThemeTemplate(requireString(name, 'name'), appearance) ?? { ok: false }
  );
  handleById(IPC.DELETE_THEME_TEMPLATE, (templateId) =>
    controller?.deleteThemeTemplate(templateId) ?? []
  );

  // Tabs
  handleSecure(IPC.CREATE_TAB, (workspaceId?: string, url?: string, activate?: boolean) =>
    controller?.createTab(workspaceId, requireString(url ?? '', 'url'), activate ?? true)
  );
  handleById(IPC.ACTIVATE_TAB, (tabId) => {
    controller?.activateTab(tabId);
  });
  handleById(IPC.CLOSE_TAB, (tabId) => {
    controller?.closeTab(tabId);
  });
  handleSecure(
    IPC.REOPEN_CLOSED_TAB,
    (closedTabId?: string) => controller?.reopenClosedTab(closedTabId) ?? null
  );
  handleById(IPC.TOGGLE_PIN_TAB, (tabId) => {
    controller?.togglePinTab(tabId);
  });
  handleById(IPC.TOGGLE_ESSENTIAL_TAB, (tabId) => {
    controller?.toggleEssentialTab(tabId);
  });
  handleById(IPC.DUPLICATE_TAB, (tabId) => controller?.duplicateTab(tabId) ?? null);
  handleSecure(IPC.MOVE_TAB_TO_WORKSPACE, (tabId: string, targetWorkspaceId: string) => {
    controller?.moveTabToWorkspace(tabId, targetWorkspaceId);
  });
  handleSecure(IPC.REORDER_TAB, (draggedTabId: string, targetTabId: string) => {
    controller?.reorderTab(draggedTabId, targetTabId);
  });
  handleById(IPC.SLEEP_TAB, (tabId) => {
    controller?.sleepTab(tabId);
  });
  handleById(IPC.WAKE_TAB, (tabId) => {
    controller?.wakeTab(tabId);
  });
  handleSecure(IPC.SLEEP_INACTIVE_TABS, () => controller?.sleepInactiveTabs() ?? 0);
  handleById(IPC.TOGGLE_MUTE_TAB, (tabId) => {
    controller?.toggleMuteTab(tabId);
  });
  handleById(
    IPC.REVOKE_MEDIA_ACCESS,
    (tabId) => controller?.confirmAndRevokeMediaAccess(tabId) ?? false
  );
  handleById(IPC.SHOW_TAB_CONTEXT_MENU, (tabId) => {
    controller?.showTabContextMenu(tabId);
  });
  handleById(IPC.SHOW_WORKSPACE_CONTEXT_MENU, (workspaceId) => {
    controller?.showWorkspaceContextMenu(workspaceId);
  });

  // Tab Folders
  handleSecure(IPC.CREATE_FOLDER, (workspaceId: string, name: string) =>
    controller?.createFolder(workspaceId, requireString(name, 'name'))
  );
  handleSecure(
    IPC.UPDATE_FOLDER,
    (folderId: string, patch: { name?: string; collapsed?: boolean }) => {
      controller?.updateFolder(folderId, patch);
    }
  );
  handleById(IPC.DELETE_FOLDER, (folderId) => {
    controller?.deleteFolder(folderId);
  });
  handleSecure(IPC.SET_TAB_FOLDER, (tabId: string, folderId: string | null) => {
    controller?.setTabFolder(tabId, folderId);
  });

  // Split View
  handleSecure(IPC.OPEN_SPLIT_VIEW, (tabIdA: string, tabIdB?: string) => {
    controller?.openSplitView(tabIdA, tabIdB);
  });
  handleSecure(IPC.CLOSE_SPLIT_VIEW, (keepTabId?: string) => {
    controller?.closeSplitView(keepTabId);
  });
  handleSecure(IPC.SET_SPLIT_RATIO, (ratio: number) => {
    controller?.setSplitRatio(ratio);
  });
  handleSecure(IPC.SWAP_SPLIT_PANES, () => {
    controller?.swapSplitPanes();
  });

  // History & Closed Tabs
  handleSecure(IPC.GET_HISTORY, (query?: string, workspaceId?: string, limit?: number) =>
    controller?.getHistory(
      query === undefined ? '' : requireString(query, 'query'),
      workspaceId === undefined ? undefined : requireString(workspaceId, 'workspaceId'),
      limit
    ) ?? []
  );
  handleSecure(IPC.GET_CLOSED_TABS, () => controller?.getClosedTabs() ?? []);
  handleSecure(IPC.DELETE_HISTORY_ENTRY, (url: string, workspaceId?: string) =>
    controller?.deleteHistoryEntry(requireString(url, 'url'), workspaceId)
  );
  handleSecure(
    IPC.CLEAR_WORKSPACE_HISTORY,
    (workspaceId?: string) => controller?.confirmAndClearWorkspaceHistory(workspaceId) ?? false
  );

  // Bookmarks & Import
  handleSecure(
    IPC.TOGGLE_BOOKMARK,
    (input?: {
      url?: string;
      title?: string;
      favicon?: string;
      workspaceId?: string | null;
      folder?: string;
    }) => controller?.toggleBookmark(input) ?? { added: false }
  );
  handleById(IPC.DELETE_BOOKMARK, (bookmarkId) => {
    controller?.deleteBookmark(bookmarkId);
  });
  handleSecure(IPC.GET_DETECTED_BOOKMARK_SOURCES, () =>
    getDetectedBrowserBookmarkPaths().map(({ id, label }) => ({ id, label }))
  );
  handleSecure(
    IPC.IMPORT_BOOKMARKS,
    async (source: 'file' | 'chrome' | 'edge' | 'brave') => {
      const lang = currentLang();
      if (!controller || !mainWindow) {
        return { ok: false, added: 0, skipped: 0, error: t(lang, 'common.notReady') };
      }
      try {
        let filePaths: string[];
        if (source === 'file') {
          const res = await dialog.showOpenDialog(mainWindow, {
            title: t(lang, 'main.importBookmarksTitle'),
            properties: ['openFile'],
            filters: [
              { name: t(lang, 'main.importBookmarksFilter'), extensions: ['html', 'htm', 'json'] },
              { name: t(lang, 'common.allFiles'), extensions: ['*'] },
            ],
          });
          if (res.canceled || !res.filePaths[0]) {
            return { ok: false, added: 0, skipped: 0 };
          }
          filePaths = [res.filePaths[0]];
        } else {
          const detected = getDetectedBrowserBookmarkPaths().find((s) => s.id === source);
          if (!detected) {
            return {
              ok: false,
              added: 0,
              skipped: 0,
              error: t(lang, 'main.bookmarksSourceNotFound'),
            };
          }
          filePaths = detected.filePaths;
        }

        const { items, duplicates, tooLarge } = readBookmarkFiles(filePaths, lang);
        if (tooLarge === filePaths.length) {
          return {
            ok: false,
            added: 0,
            skipped: 0,
            error: t(lang, 'main.bookmarksFileTooLarge'),
          };
        }
        if (items.length === 0) {
          return {
            ok: false,
            added: 0,
            skipped: 0,
            error: t(lang, 'main.bookmarksNoValid'),
          };
        }
        const { added, skipped, limitReached } = controller.importBookmarksFromList(items, null);
        return { ok: true, added, skipped: skipped + duplicates, limitReached };
      } catch (err) {
        return {
          ok: false,
          added: 0,
          skipped: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  );

  // HTTP Basic / Proxy Auth
  handleSecure(
    IPC.AUTH_RESPONSE,
    (requestId: string, credentials: { username: string; password: string } | null) => {
      controller?.resolveAuthRequest(requestId, credentials);
    }
  );

  handleSecure(IPC.SCREEN_SHARE_RESPONSE, (requestId: string, answer: ScreenShareAnswer | null) => {
    controller?.answerScreenShare(
      requireString(requestId, 'requestId'),
      answer && {
        sourceId: requireString(answer.sourceId, 'sourceId'),
        systemAudio: answer.systemAudio === true,
      }
    );
  });

  // Saved passwords
  handleSecure(IPC.GET_PASSWORDS, () => controller?.getPasswords() ?? { entries: [], neverOrigins: [] });
  handleById(
    IPC.DELETE_PASSWORD,
    (id) => controller?.confirmAndDeletePassword(id) ?? false
  );
  handleById(
    IPC.COPY_PASSWORD,
    (id) => controller?.copyPassword(id) ?? 'failed'
  );
  handleById(
    IPC.REVEAL_PASSWORD,
    (id) => controller?.revealPassword(id) ?? { status: 'failed' as const }
  );
  handleSecure(IPC.SAVE_PASSWORD_MANUAL, (input: PasswordUpsertInput) => {
    if (!input || typeof input !== 'object') {
      throw new TypeError('Invalid IPC argument: input');
    }
    return (
      controller?.savePasswordManual({
        id: input.id === undefined ? undefined : requireString(input.id, 'id'),
        origin: requireString(input.origin, 'origin'),
        username: requireString(input.username, 'username'),
        password: input.password === undefined ? undefined : requireString(input.password, 'password'),
        note: input.note === undefined ? undefined : requireString(input.note, 'note'),
        totp: input.totp === undefined ? undefined : requireString(input.totp, 'totp'),
      }) ?? { ok: false, error: t(currentLang(), 'common.notReady') }
    );
  });
  handleSecure(
    IPC.ALLOW_PASSWORD_SITE,
    (origin: string) => controller?.allowPasswordSite(requireString(origin, 'origin')) ?? false
  );
  handleSecure(IPC.ANSWER_PASSWORD_OFFER, (offerId: string, answer: PasswordAnswer) => {
    const id = requireString(offerId, 'offerId');
    if (answer !== 'save' && answer !== 'later' && answer !== 'never') {
      throw new TypeError('Invalid IPC argument: answer must be save, later or never');
    }
    return controller?.answerPasswordOffer(id, answer);
  });
  handleSecure(
    IPC.FILL_PASSWORD,
    (tabId: string, entryId: string) =>
      controller?.fillPassword(requireString(tabId, 'tabId'), requireString(entryId, 'entryId')) ??
      false
  );
  handleSecure(IPC.IMPORT_PASSWORDS, async () => {
    const lang = currentLang();
    if (!controller || !mainWindow) {
      return { ok: false, added: 0, updated: 0, skipped: 0, error: t(lang, 'common.notReady') };
    }
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t(lang, 'main.importPasswordsTitle'),
      properties: ['openFile'],
      filters: [
        { name: t(lang, 'main.importPasswordsFilter'), extensions: ['csv'] },
        { name: t(lang, 'common.allFiles'), extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) {
      return { ok: false, added: 0, updated: 0, skipped: 0 };
    }
    return controller.importPasswordsFromCsv(res.filePaths[0]);
  });
  handleSecure(IPC.EXPORT_PASSWORDS_CSV, async () => {
    const lang = currentLang();
    if (!controller || !mainWindow) return { ok: false, error: t(lang, 'common.notReady') };
    const d = new Date();
    const defaultName = `orbit-passwords-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.csv`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: t(lang, 'main.exportPasswordsCsvTitle'),
      defaultPath: defaultName,
      filters: [{ name: t(lang, 'main.csvFileFilter'), extensions: ['csv'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    return controller.exportPasswordsToCsv(res.filePath);
  });
  handleSecure(IPC.EXPORT_PASSWORDS_ENCRYPTED, async (passphrase: string) => {
    const lang = currentLang();
    if (!controller || !mainWindow) return { ok: false, error: t(lang, 'common.notReady') };
    const pass = requireString(passphrase, 'passphrase');
    const d = new Date();
    const defaultName = `orbit-passwords-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.orbitpw`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: t(lang, 'main.exportPasswordsEncTitle'),
      defaultPath: defaultName,
      filters: [{ name: t(lang, 'main.orbitPwBackupFilter'), extensions: ['orbitpw'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, cancelled: true };
    return controller.exportPasswordsToEncryptedFile(res.filePath, pass);
  });
  handleSecure(IPC.IMPORT_PASSWORDS_ENCRYPTED, async (passphrase: string) => {
    const lang = currentLang();
    if (!controller || !mainWindow) {
      return { ok: false, added: 0, updated: 0, skipped: 0, error: t(lang, 'common.notReady') };
    }
    const pass = requireString(passphrase, 'passphrase');
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t(lang, 'main.importPasswordsEncTitle'),
      properties: ['openFile'],
      filters: [
        { name: t(lang, 'main.orbitPwBackupFilter'), extensions: ['orbitpw', 'json'] },
        { name: t(lang, 'common.allFiles'), extensions: ['*'] },
      ],
    });
    if (res.canceled || !res.filePaths[0]) {
      return { ok: false, added: 0, updated: 0, skipped: 0 };
    }
    return controller.importPasswordsFromEncryptedFile(res.filePaths[0], pass);
  });
  handleSecure(IPC.GENERATE_PASSWORD, (options?: PasswordGenerateOptions) =>
    controller?.generatePassword(options) ?? ''
  );
  handleSecure(IPC.COPY_GENERATED_PASSWORD, (password: string) =>
    controller?.copyGeneratedPassword(requireString(password, 'password')) ?? false
  );
  handleSecure(IPC.GENERATE_AND_COPY_PASSWORD, (options?: PasswordGenerateOptions) =>
    controller?.generateAndCopyPassword(options) ?? false
  );
  handleSecure(IPC.GET_PASSWORD_TOTP, (id: string, prompt?: boolean) =>
    controller?.getPasswordTotp(requireString(id, 'id'), prompt === undefined ? true : Boolean(prompt)) ?? {
      status: 'failed' as const,
    }
  );
  handleById(IPC.COPY_PASSWORD_TOTP, (id) => controller?.copyPasswordTotp(id) ?? 'failed');
  handleSecure(IPC.AUDIT_PASSWORDS, (checkBreaches?: boolean) =>
    controller?.auditPasswords(Boolean(checkBreaches)) ?? { ok: false, error: t(currentLang(), 'common.notReady') }
  );
  handleSecure(IPC.SHOW_ACTIVE_TAB_PASSWORDS, () => {
    controller?.showActiveTabPasswords();
  });

  // Navigation, Zoom & Find
  handleSecure(IPC.NAVIGATE, (input: string, tabId?: string) => {
    controller?.navigate(requireString(input, 'input'), tabId);
  });
  handleSecure(IPC.GO_BACK, (tabId?: string) => {
    controller?.goBack(tabId);
  });
  handleSecure(IPC.GO_FORWARD, (tabId?: string) => {
    controller?.goForward(tabId);
  });
  handleSecure(IPC.RELOAD, (tabId?: string, ignoreCache?: boolean) => {
    controller?.reload(tabId, Boolean(ignoreCache));
  });
  handleSecure(IPC.STOP, (tabId?: string) => {
    controller?.stop(tabId);
  });
  handleSecure(IPC.PRINT, (tabId?: string) => {
    controller?.printActiveTab(tabId);
  });
  handleSecure(IPC.OPEN_DEVTOOLS, (tabId?: string) => {
    controller?.openDevTools(tabId);
  });
  handleSecure(IPC.SET_ZOOM, (action: 'in' | 'out' | 'reset', tabId?: string) =>
    controller?.setZoom(action, tabId) ?? 1.0
  );
  handleSecure(IPC.FIND_IN_PAGE, (text: string, forward?: boolean, newSession?: boolean) => {
    controller?.findInPage(requireString(text, 'text'), forward ?? true, newSession ?? false);
  });
  handleSecure(IPC.STOP_FIND_IN_PAGE, (tabId?: string) => {
    controller?.stopFindInPage(tabId);
  });
  handleSecure(
    IPC.GET_SUGGESTIONS,
    (query: string, workspaceId?: string, includeRemote?: boolean) =>
      controller?.getSuggestions(requireString(query, 'query'), workspaceId, includeRemote ?? true) ?? []
  );
  handleSecure(IPC.CAPTURE_ACTIVE_PAGE, () => controller?.captureActivePage() ?? null);

  // Downloads
  handleById(IPC.OPEN_DOWNLOAD, (id) => controller?.openDownload(id));
  handleById(IPC.SHOW_DOWNLOAD_IN_FOLDER, (id) => controller?.showDownloadInFolder(id));
  handleById(IPC.CANCEL_DOWNLOAD, (id) => controller?.cancelDownload(id));
  handleById(IPC.RETRY_DOWNLOAD, (id) => controller?.retryDownload(id));
  handleSecure(IPC.CLEAR_DOWNLOADS, () => controller?.clearDownloads());

  // Settings, Adblock & Memory
  handleSecure(IPC.UPDATE_SETTINGS, (patch: Partial<BrowserSettings>) =>
    controller?.updateSettings(patch)
  );
  handleSecure(IPC.RESET_SETTINGS, () => controller?.confirmAndResetSettings() ?? false);
  handleSecure(IPC.CHOOSE_DOWNLOAD_DIRECTORY, async () => {
    if (!controller || !mainWindow) return false;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t(currentLang(), 'main.chooseDownloadDirTitle'),
      defaultPath: controller.getDownloadDirectory(),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return false;
    controller.setDownloadDirectory(res.filePaths[0]);
    return true;
  });
  handleSecure(IPC.GET_APP_INFO, () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chromium: process.versions.chrome,
    downloadsPath: app.getPath('downloads'),
    spellcheckLanguages: session.defaultSession.availableSpellCheckerLanguages,
  }));
  handleById(IPC.GET_SITE_PERMISSIONS, (workspaceId) => controller?.getSitePermissions(workspaceId) ?? []);
  handleSecure(IPC.REMOVE_SITE_PERMISSION, (workspaceId: string, permissionId: string) => {
    controller?.removeSitePermission(
      requireString(workspaceId, 'workspaceId'),
      requireString(permissionId, 'permissionId')
    );
  });
  handleSecure(IPC.TOGGLE_ADBLOCK_SITE, (hostname: string) =>
    controller?.toggleAdblockSite(requireString(hostname, 'hostname')) ?? false
  );
  handleSecure(IPC.GET_MEMORY_STATS, () => controller?.getMemoryStats());
  handleSecure(IPC.GET_DEFAULT_BROWSER_STATUS, () => getDefaultBrowserStatus());
  handleSecure(IPC.OPEN_DEFAULT_BROWSER_SETTINGS, () => registerAndOpenDefaultBrowserSettings(currentLang()));
  handleSecure(IPC.REPAIR_DEFAULT_BROWSER, () => repairDefaultBrowser(currentLang()));

  // Snapshots & Export/Import
  handleSecure(IPC.LIST_SNAPSHOTS, () => storage?.listSnapshots() ?? []);
  handleSecure(IPC.CREATE_SNAPSHOT, (reason?: string) => {
    if (!storage || !controller) return null;
    return storage.createSnapshot(
      controller.toPersistedState(),
      requireString(reason || 'manual', 'reason')
    );
  });
  handleById(IPC.RESTORE_SNAPSHOT, async (filename) => {
    const lang = currentLang();
    if (!storage || !controller || !mainWindow) return { ok: false, error: t(lang, 'common.notReady') };
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: t(lang, 'main.restoreSnapshotTitle'),
      message: t(lang, 'main.restoreSnapshotMessage'),
      detail: t(lang, 'main.restoreSnapshotDetail'),
      buttons: [t(lang, 'common.restore'), t(lang, 'common.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (confirm.response !== 0) return { ok: false };

    const restored = storage.readSnapshot(filename);
    if (!restored) return { ok: false, error: t(lang, 'main.restoreSnapshotCorrupt') };
    if (!storage.createSnapshot(controller.toPersistedState(), 'before-restore')) {
      return { ok: false, error: safetySnapshotError() };
    }
    controller.replaceState(restored);
    return { ok: true };
  });

  handleById(
    IPC.DELETE_SNAPSHOT,
    (filename) =>
      controller?.confirmAndDeleteSnapshot(filename) ?? { ok: false, error: t(currentLang(), 'common.notReady') }
  );

  handleSecure(IPC.EXPORT_BACKUP, async () => {
    if (!storage || !controller || !mainWindow) return { ok: false };
    const lang = currentLang();
    const d = new Date();
    const defaultName = `orbit-backup-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: t(lang, 'main.exportBackupTitle'),
      defaultPath: defaultName,
      filters: [{ name: 'Orbit Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    try {
      storage.exportToFile(controller.toPersistedState(), res.filePath);
      return { ok: true, filePath: res.filePath };
    } catch (err) {
      console.error('Backup export failed:', err);
      return { ok: false, error: t(lang, 'main.exportBackupWriteFailed') };
    }
  });

  handleSecure(IPC.IMPORT_BACKUP, async () => {
    const lang = currentLang();
    if (!storage || !controller || !mainWindow) return { ok: false, error: t(lang, 'common.notReady') };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: t(lang, 'main.importBackupTitle'),
      properties: ['openFile'],
      filters: [{ name: 'Orbit Backup JSON', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false };
    const imported = storage.importFromFile(res.filePaths[0]);
    if (!imported) {
      return { ok: false, error: t(lang, 'main.importBackupInvalid') };
    }

    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: t(lang, 'main.importBackupConfirmTitle'),
      message: t(lang, 'main.importBackupConfirmMessage', {
        workspaces: imported.workspaces.length,
        tabs: imported.tabs.length,
      }),
      detail: t(lang, 'main.importBackupConfirmDetail'),
      buttons: [t(lang, 'common.import'), t(lang, 'common.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (confirm.response !== 0) return { ok: false };

    if (!storage.createSnapshot(controller.toPersistedState(), 'before-import')) {
      return { ok: false, error: safetySnapshotError() };
    }
    controller.replaceState(imported);
    return { ok: true };
  });

  handleSecure(IPC.OPEN_BACKUP_FOLDER, async () => {
    if (storage) {
      await shell.openPath(storage.dataDir);
    }
  });
  handleSecure(IPC.RETRY_SAVE, () => controller?.retrySave() ?? false);
  handleSecure(IPC.DISMISS_STARTUP_NOTICE, () => controller?.dismissStartupNotice());
}

if (gotLock) {
  // Never send a Windows-store client certificate without asking the user; app-level covers popups too
  app.on(
    'select-client-certificate',
    createClientCertificateHandler(() => mainWindow, { getLanguage: currentLang })
  );

  pendingLaunchUrls = extractLaunchUrls(process.argv, {
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
  });

  app.on('second-instance', (_event, commandLine, workingDirectory) => {
    const urls = extractLaunchUrls(commandLine, {
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      cwd: workingDirectory,
    });
    if (controller) {
      if (urls.length > 0) {
        controller.openExternalLaunchUrls(urls);
      }
    } else if (urls.length > 0) {
      pendingLaunchUrls.push(...urls);
    }

    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerIpc();
    createWindow();
    // Waits for the UI, so the registry check cannot delay the start
    mainWindow?.webContents.once('did-finish-load', () => void repairRegistrationOnStartup(currentLang()));

    // Flush state on Linux/macOS OS shutdown (Windows shutdown/logoff is handled via mainWindow 'session-end' and 'close')
    powerMonitor.on('shutdown', () => {
      controller?.flushAndSave();
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
    startupFinished = true;
  }).catch(failStartup);

  app.on('before-quit', () => {
    controller?.dispose();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
