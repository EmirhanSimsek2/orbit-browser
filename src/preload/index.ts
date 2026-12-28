import { contextBridge, ipcRenderer } from 'electron';
import type {
  AuthPromptRequest,
  ScreenShareRequest,
  BookmarkItem,
  BrowserSettings,
  BrowserState,
  CreateWorkspaceInput,
  FindResultState,
  OrbitAPI,
  UpdateWorkspaceInput,
  ViewportBounds,
  WorkspaceAppearance,
} from '../shared/types';
import { IPC } from '../shared/ipc';

const api: OrbitAPI = {
  getState: () => ipcRenderer.invoke(IPC.GET_STATE),
  onStateChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: BrowserState) => cb(state);
    ipcRenderer.on(IPC.STATE_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.STATE_CHANGED, listener);
  },
  getBookmarks: () => ipcRenderer.invoke(IPC.GET_BOOKMARKS),
  onBookmarksChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, bookmarks: BookmarkItem[]) => cb(bookmarks);
    ipcRenderer.on(IPC.BOOKMARKS_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.BOOKMARKS_CHANGED, listener);
  },
  onShortcutAction: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on(IPC.SHORTCUT_ACTION, listener);
    return () => ipcRenderer.removeListener(IPC.SHORTCUT_ACTION, listener);
  },
  onToast: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, message: string) => cb(message);
    ipcRenderer.on(IPC.TOAST_EVENT, listener);
    return () => ipcRenderer.removeListener(IPC.TOAST_EVENT, listener);
  },
  onFindResult: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, result: FindResultState) => cb(result);
    ipcRenderer.on(IPC.FIND_RESULT, listener);
    return () => ipcRenderer.removeListener(IPC.FIND_RESULT, listener);
  },
  onAuthRequired: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, req: AuthPromptRequest) => cb(req);
    ipcRenderer.on(IPC.AUTH_REQUIRED, listener);
    return () => ipcRenderer.removeListener(IPC.AUTH_REQUIRED, listener);
  },
  onAuthCancelled: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, requestId: string) => cb(requestId);
    ipcRenderer.on(IPC.AUTH_CANCELLED, listener);
    return () => ipcRenderer.removeListener(IPC.AUTH_CANCELLED, listener);
  },
  respondAuth: (requestId, credentials) =>
    ipcRenderer.invoke(IPC.AUTH_RESPONSE, requestId, credentials),
  onScreenShareRequested: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, req: ScreenShareRequest) => cb(req);
    ipcRenderer.on(IPC.SCREEN_SHARE_REQUESTED, listener);
    return () => ipcRenderer.removeListener(IPC.SCREEN_SHARE_REQUESTED, listener);
  },
  onScreenShareCancelled: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, requestId: string) => cb(requestId);
    ipcRenderer.on(IPC.SCREEN_SHARE_CANCELLED, listener);
    return () => ipcRenderer.removeListener(IPC.SCREEN_SHARE_CANCELLED, listener);
  },
  respondScreenShare: (requestId, answer) => ipcRenderer.invoke(IPC.SCREEN_SHARE_RESPONSE, requestId, answer),

  setViewportBounds: (bounds: ViewportBounds) =>
    ipcRenderer.invoke(IPC.SET_VIEWPORT_BOUNDS, bounds),
  setOverlayOpen: (open, keepShellFocus) =>
    ipcRenderer.invoke(IPC.SET_OVERLAY_OPEN, open, keepShellFocus),
  windowAction: (action) => ipcRenderer.invoke(IPC.WINDOW_ACTION, action),
  isWindowMaximized: () => ipcRenderer.invoke(IPC.IS_WINDOW_MAXIMIZED),
  onWindowMaximizedChanged: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, maximized: boolean) => cb(maximized);
    ipcRenderer.on(IPC.WINDOW_MAXIMIZED, listener);
    return () => ipcRenderer.removeListener(IPC.WINDOW_MAXIMIZED, listener);
  },

  createWorkspace: (input: CreateWorkspaceInput) =>
    ipcRenderer.invoke(IPC.CREATE_WORKSPACE, input),
  createEphemeralWorkspace: () => ipcRenderer.invoke(IPC.CREATE_EPHEMERAL_WORKSPACE),
  updateWorkspace: (input: UpdateWorkspaceInput) =>
    ipcRenderer.invoke(IPC.UPDATE_WORKSPACE, input),
  deleteWorkspace: (workspaceId: string) =>
    ipcRenderer.invoke(IPC.DELETE_WORKSPACE, workspaceId),
  switchWorkspace: (workspaceId: string) =>
    ipcRenderer.invoke(IPC.SWITCH_WORKSPACE, workspaceId),
  reorderWorkspace: (draggedWorkspaceId: string, targetWorkspaceId: string) =>
    ipcRenderer.invoke(IPC.REORDER_WORKSPACE, draggedWorkspaceId, targetWorkspaceId),
  clearWorkspaceSession: (workspaceId: string) =>
    ipcRenderer.invoke(IPC.CLEAR_WORKSPACE_SESSION, workspaceId),
  clearWorkspacePermissions: (workspaceId: string) =>
    ipcRenderer.invoke(IPC.CLEAR_WORKSPACE_PERMISSIONS, workspaceId),

  saveThemeTemplate: (name: string, appearance: WorkspaceAppearance) =>
    ipcRenderer.invoke(IPC.SAVE_THEME_TEMPLATE, name, appearance),
  deleteThemeTemplate: (templateId: string) =>
    ipcRenderer.invoke(IPC.DELETE_THEME_TEMPLATE, templateId),

  createTab: (workspaceId, url, activate) =>
    ipcRenderer.invoke(IPC.CREATE_TAB, workspaceId, url, activate),
  activateTab: (tabId) => ipcRenderer.invoke(IPC.ACTIVATE_TAB, tabId),
  closeTab: (tabId) => ipcRenderer.invoke(IPC.CLOSE_TAB, tabId),
  reopenClosedTab: (closedTabId) => ipcRenderer.invoke(IPC.REOPEN_CLOSED_TAB, closedTabId),
  togglePinTab: (tabId) => ipcRenderer.invoke(IPC.TOGGLE_PIN_TAB, tabId),
  toggleEssentialTab: (tabId) => ipcRenderer.invoke(IPC.TOGGLE_ESSENTIAL_TAB, tabId),
  duplicateTab: (tabId) => ipcRenderer.invoke(IPC.DUPLICATE_TAB, tabId),
  moveTabToWorkspace: (tabId, targetWorkspaceId) =>
    ipcRenderer.invoke(IPC.MOVE_TAB_TO_WORKSPACE, tabId, targetWorkspaceId),
  reorderTab: (draggedTabId, targetTabId) =>
    ipcRenderer.invoke(IPC.REORDER_TAB, draggedTabId, targetTabId),
  sleepTab: (tabId) => ipcRenderer.invoke(IPC.SLEEP_TAB, tabId),
  wakeTab: (tabId) => ipcRenderer.invoke(IPC.WAKE_TAB, tabId),
  sleepInactiveTabs: () => ipcRenderer.invoke(IPC.SLEEP_INACTIVE_TABS),
  toggleMuteTab: (tabId) => ipcRenderer.invoke(IPC.TOGGLE_MUTE_TAB, tabId),
  revokeMediaAccess: (tabId) => ipcRenderer.invoke(IPC.REVOKE_MEDIA_ACCESS, tabId),
  showTabContextMenu: (tabId) => ipcRenderer.invoke(IPC.SHOW_TAB_CONTEXT_MENU, tabId),
  showWorkspaceContextMenu: (workspaceId) =>
    ipcRenderer.invoke(IPC.SHOW_WORKSPACE_CONTEXT_MENU, workspaceId),

  createFolder: (workspaceId, name) => ipcRenderer.invoke(IPC.CREATE_FOLDER, workspaceId, name),
  updateFolder: (folderId, patch) => ipcRenderer.invoke(IPC.UPDATE_FOLDER, folderId, patch),
  deleteFolder: (folderId) => ipcRenderer.invoke(IPC.DELETE_FOLDER, folderId),
  setTabFolder: (tabId, folderId) => ipcRenderer.invoke(IPC.SET_TAB_FOLDER, tabId, folderId),

  openSplitView: (tabIdA, tabIdB) => ipcRenderer.invoke(IPC.OPEN_SPLIT_VIEW, tabIdA, tabIdB),
  closeSplitView: (keepTabId) => ipcRenderer.invoke(IPC.CLOSE_SPLIT_VIEW, keepTabId),
  setSplitRatio: (ratio) => ipcRenderer.invoke(IPC.SET_SPLIT_RATIO, ratio),
  swapSplitPanes: () => ipcRenderer.invoke(IPC.SWAP_SPLIT_PANES),

  getHistory: (query, workspaceId, limit) => ipcRenderer.invoke(IPC.GET_HISTORY, query, workspaceId, limit),
  getClosedTabs: () => ipcRenderer.invoke(IPC.GET_CLOSED_TABS),
  deleteHistoryEntry: (url, workspaceId) =>
    ipcRenderer.invoke(IPC.DELETE_HISTORY_ENTRY, url, workspaceId),
  clearWorkspaceHistory: (workspaceId) =>
    ipcRenderer.invoke(IPC.CLEAR_WORKSPACE_HISTORY, workspaceId),

  toggleBookmark: (input) => ipcRenderer.invoke(IPC.TOGGLE_BOOKMARK, input),
  deleteBookmark: (bookmarkId) => ipcRenderer.invoke(IPC.DELETE_BOOKMARK, bookmarkId),
  importBookmarks: (source) => ipcRenderer.invoke(IPC.IMPORT_BOOKMARKS, source),
  getDetectedBookmarkSources: () => ipcRenderer.invoke(IPC.GET_DETECTED_BOOKMARK_SOURCES),

  getPasswords: () => ipcRenderer.invoke(IPC.GET_PASSWORDS),
  deletePassword: (id) => ipcRenderer.invoke(IPC.DELETE_PASSWORD, id),
  copyPassword: (id) => ipcRenderer.invoke(IPC.COPY_PASSWORD, id),
  revealPassword: (id) => ipcRenderer.invoke(IPC.REVEAL_PASSWORD, id),
  savePasswordManual: (input) => ipcRenderer.invoke(IPC.SAVE_PASSWORD_MANUAL, input),
  allowPasswordSite: (origin) => ipcRenderer.invoke(IPC.ALLOW_PASSWORD_SITE, origin),
  answerPasswordOffer: (offerId, answer) =>
    ipcRenderer.invoke(IPC.ANSWER_PASSWORD_OFFER, offerId, answer),
  fillPassword: (tabId, entryId) => ipcRenderer.invoke(IPC.FILL_PASSWORD, tabId, entryId),
  importPasswords: () => ipcRenderer.invoke(IPC.IMPORT_PASSWORDS),
  exportPasswordsCsv: () => ipcRenderer.invoke(IPC.EXPORT_PASSWORDS_CSV),
  exportPasswordsEncrypted: (passphrase) =>
    ipcRenderer.invoke(IPC.EXPORT_PASSWORDS_ENCRYPTED, passphrase),
  importPasswordsEncrypted: (passphrase) =>
    ipcRenderer.invoke(IPC.IMPORT_PASSWORDS_ENCRYPTED, passphrase),
  generatePassword: (options) => ipcRenderer.invoke(IPC.GENERATE_PASSWORD, options),
  copyGeneratedPassword: (password) => ipcRenderer.invoke(IPC.COPY_GENERATED_PASSWORD, password),
  generateAndCopyPassword: (options) => ipcRenderer.invoke(IPC.GENERATE_AND_COPY_PASSWORD, options),
  getPasswordTotp: (id, prompt) => ipcRenderer.invoke(IPC.GET_PASSWORD_TOTP, id, prompt),
  copyPasswordTotp: (id) => ipcRenderer.invoke(IPC.COPY_PASSWORD_TOTP, id),
  auditPasswords: (checkBreaches) => ipcRenderer.invoke(IPC.AUDIT_PASSWORDS, checkBreaches),
  showActiveTabPasswords: () => ipcRenderer.invoke(IPC.SHOW_ACTIVE_TAB_PASSWORDS),

  navigate: (input, tabId) => ipcRenderer.invoke(IPC.NAVIGATE, input, tabId),
  goBack: (tabId) => ipcRenderer.invoke(IPC.GO_BACK, tabId),
  goForward: (tabId) => ipcRenderer.invoke(IPC.GO_FORWARD, tabId),
  reload: (tabId, ignoreCache) => ipcRenderer.invoke(IPC.RELOAD, tabId, ignoreCache),
  stop: (tabId) => ipcRenderer.invoke(IPC.STOP, tabId),
  print: (tabId) => ipcRenderer.invoke(IPC.PRINT, tabId),
  openDevTools: (tabId) => ipcRenderer.invoke(IPC.OPEN_DEVTOOLS, tabId),
  setZoom: (action, tabId) => ipcRenderer.invoke(IPC.SET_ZOOM, action, tabId),
  findInPage: (text, forward, newSession) =>
    ipcRenderer.invoke(IPC.FIND_IN_PAGE, text, forward, newSession),
  stopFindInPage: (tabId) => ipcRenderer.invoke(IPC.STOP_FIND_IN_PAGE, tabId),
  getSuggestions: (query, workspaceId, includeRemote) =>
    ipcRenderer.invoke(IPC.GET_SUGGESTIONS, query, workspaceId, includeRemote),
  captureActivePage: () => ipcRenderer.invoke(IPC.CAPTURE_ACTIVE_PAGE),

  openDownload: (id) => ipcRenderer.invoke(IPC.OPEN_DOWNLOAD, id),
  showDownloadInFolder: (id) => ipcRenderer.invoke(IPC.SHOW_DOWNLOAD_IN_FOLDER, id),
  cancelDownload: (id) => ipcRenderer.invoke(IPC.CANCEL_DOWNLOAD, id),
  retryDownload: (id) => ipcRenderer.invoke(IPC.RETRY_DOWNLOAD, id),
  clearDownloads: () => ipcRenderer.invoke(IPC.CLEAR_DOWNLOADS),

  updateSettings: (patch: Partial<BrowserSettings>) =>
    ipcRenderer.invoke(IPC.UPDATE_SETTINGS, patch),
  resetSettings: () => ipcRenderer.invoke(IPC.RESET_SETTINGS),
  chooseDownloadDirectory: () => ipcRenderer.invoke(IPC.CHOOSE_DOWNLOAD_DIRECTORY),
  getAppInfo: () => ipcRenderer.invoke(IPC.GET_APP_INFO),
  getSitePermissions: (workspaceId) => ipcRenderer.invoke(IPC.GET_SITE_PERMISSIONS, workspaceId),
  removeSitePermission: (workspaceId, permissionId) =>
    ipcRenderer.invoke(IPC.REMOVE_SITE_PERMISSION, workspaceId, permissionId),
  toggleAdblockSite: (hostname: string) =>
    ipcRenderer.invoke(IPC.TOGGLE_ADBLOCK_SITE, hostname),
  getMemoryStats: () => ipcRenderer.invoke(IPC.GET_MEMORY_STATS),
  getDefaultBrowserStatus: () => ipcRenderer.invoke(IPC.GET_DEFAULT_BROWSER_STATUS),
  openDefaultBrowserSettings: () => ipcRenderer.invoke(IPC.OPEN_DEFAULT_BROWSER_SETTINGS),
  repairDefaultBrowser: () => ipcRenderer.invoke(IPC.REPAIR_DEFAULT_BROWSER),

  listSnapshots: () => ipcRenderer.invoke(IPC.LIST_SNAPSHOTS),
  createSnapshot: (reason) => ipcRenderer.invoke(IPC.CREATE_SNAPSHOT, reason),
  restoreSnapshot: (filename) => ipcRenderer.invoke(IPC.RESTORE_SNAPSHOT, filename),
  deleteSnapshot: (filename) => ipcRenderer.invoke(IPC.DELETE_SNAPSHOT, filename),
  exportBackupToFile: () => ipcRenderer.invoke(IPC.EXPORT_BACKUP),
  importBackupFromFile: () => ipcRenderer.invoke(IPC.IMPORT_BACKUP),
  openBackupFolder: () => ipcRenderer.invoke(IPC.OPEN_BACKUP_FOLDER),
  retrySave: () => ipcRenderer.invoke(IPC.RETRY_SAVE),
  dismissStartupNotice: () => ipcRenderer.invoke(IPC.DISMISS_STARTUP_NOTICE),
};

contextBridge.exposeInMainWorld('orbit', api);
