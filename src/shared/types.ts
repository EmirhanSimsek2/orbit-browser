export type SearchEngineId = 'google' | 'duckduckgo' | 'bing' | 'perplexity';

export type RitimPaletteId =
  | 'youtube'
  | 'forest'
  | 'ocean'
  | 'lavender'
  | 'amber'
  | 'vscode'
  | 'night';

export type ThemeMode = 'dark' | 'light' | 'system';

export type AmbientMode = 'mesh' | 'aurora' | 'linear';

export interface AmbientStop {
  id: string;
  color: string; // #rrggbb
  x: number; // 0..100
  y: number; // 0..100
  strength?: number; // 0..100
}

export interface CustomThemeConfig {
  enabled: boolean;
  stops: AmbientStop[];
  ambientMode: AmbientMode;
  ambientOpacity: number; // 0..100
  angle: number; // 0..360
  accent: string | null;
  accentFromOrb: boolean;
  bg: string | null;
  paper: string | null;
  glassOpacity: number; // 25..95
  glassBlur: number; // 0..40
  radius: number; // 8..32
  grain: number; // 0..100
}

export interface WorkspaceAppearance {
  palette: RitimPaletteId;
  mode: ThemeMode;
  customTheme: CustomThemeConfig;
}

export interface SavedThemeTemplate {
  id: string;
  name: string;
  appearance: WorkspaceAppearance;
  createdAt: number;
}

export interface WorkspaceShortcut {
  id: string;
  title: string;
  url: string;
}

export type WorkspaceIconType = 'lucide' | 'emoji';

export interface TabFolder {
  id: string;
  workspaceId: string;
  name: string;
  collapsed: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  iconType: WorkspaceIconType;
  icon: string;
  iconColor?: string | null; // Optional custom #rrggbb color for Lucide icon (null => theme accent)
  isolated: boolean; // true => persist:ws-<id>, false => persist:shared-default
  ephemeral?: boolean; // true => RAM-only partition (never persisted to disk)
  appearance: WorkspaceAppearance;
  shortcuts: WorkspaceShortcut[];
  activeTabId: string | null;
  splitTabIds?: [string, string] | null; // Optional dual-pane Split View pair
  splitRatio?: number; // 0.25 .. 0.75 (default 0.5)
  createdAt: number;
}

/** Persisted tab fields saved to state.json (no ephemeral loading/error/zoom noise). */
export interface PersistedTab {
  id: string;
  workspaceId: string;
  title: string;
  url: string; // "" => built-in New Tab page
  favicon?: string;
  pinned: boolean;
  essential?: boolean; // Visible at top of sidebar across ALL workspaces
  folderId?: string | null; // Optional collapsible folder inside workspace
  muted: boolean;
  lastActiveAt: number;
}

export interface TabErrorState {
  kind: 'load-failed' | 'crashed';
  code?: number;
  description: string;
  url: string;
}

/** Camera, microphone or screen access given to the page that is open now (not proof that it is in use). */
export interface MediaGrant {
  kind: 'camera' | 'microphone' | 'screen';
  origin: string;
}

/** Runtime tab state broadcast to renderer (includes ephemeral flags). */
export interface Tab extends PersistedTab {
  sleeping: boolean;
  explicitlySlept?: boolean;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  audible: boolean;
  zoomFactor: number;
  error?: TabErrorState | null;
  mediaGrants?: MediaGrant[];
}

export interface DownloadItemState {
  id: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  startedAt: number;
}

export interface FindResultState {
  activeMatchOrdinal: number;
  matches: number;
  finalUpdate: boolean;
}

export type SuggestionKind = 'tab' | 'bookmark' | 'history' | 'shortcut' | 'search' | 'url';

export interface SuggestionItem {
  id: string;
  kind: SuggestionKind;
  title: string;
  subtitle?: string;
  url?: string;
  query?: string;
  tabId?: string;
  favicon?: string;
}

export interface HistoryItem {
  url: string;
  title: string;
  favicon?: string;
  visitCount: number;
  lastVisitedAt: number;
}

export interface BookmarkItem {
  id: string;
  workspaceId: string | null; // null => global across persistent workspaces
  folder?: string;
  title: string;
  url: string;
  favicon?: string;
  createdAt: number;
}

export interface AuthPromptRequest {
  requestId: string;
  tabId: string;
  pageHost: string; // site open in the tab; '' when unknown
  host: string; // server that asks for the password
  port: number;
  realm: string;
  scheme: string;
  isProxy: boolean;
  url: string;
}

export interface ScreenShareRequest {
  requestId: string;
  host: string; // site that asks
  embedderHost: string | null; // page around it when an iframe asks
  wantsAudio: boolean;
  sources: Array<{ id: string; kind: 'screen' | 'window'; name: string; thumbnail: string }>;
}

export interface ScreenShareAnswer {
  sourceId: string;
  systemAudio: boolean;
}

export interface ClosedTabItem {
  id: string;
  workspaceId: string;
  title: string;
  url: string;
  favicon?: string;
  pinned?: boolean;
  closedAt: number;
}

export type StartupMode = 'restore' | 'new-tab';

export type UiLanguage = 'en' | 'tr';

export interface BrowserSettings {
  language: UiLanguage;
  startupMode: StartupMode;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  sidebarAutoHide: boolean;
  autoSleepMinutes: number; // 0 = disabled
  sleepOnWorkspaceSwitch: boolean;
  searchEngine: SearchEngineId;
  searchSuggestionsEnabled: boolean;
  adBlockerEnabled: boolean;
  leaveCtrlKToPages: boolean; // web editors use Ctrl+K for links; Ctrl+Shift+P opens the palette anyway
  savePasswords: boolean; // offer to save the logins typed into pages
  adBlockAllowlist: string[]; // hostnames where adblock is paused
  siteZoomFactors: Record<string, number>; // hostname -> zoomFactor, only where it differs from defaultZoom
  defaultZoom: number; // 0.5 .. 3
  askDownloadLocation: boolean;
  downloadDirectory: string | null; // null => the Windows downloads folder; set only through the native picker
  spellcheckEnabled: boolean;
  spellcheckLanguages: string[]; // empty => the language of Windows
}

/** A remembered answer to a site's permission request. */
export interface SitePermission {
  id: string;
  origin: string;
  topOrigin?: string; // page around it, when a frame of another site asked
  label: string;
  allowed: boolean;
}

export interface AppInfo {
  version: string;
  electron: string;
  chromium: string;
  downloadsPath: string;
  spellcheckLanguages: string[]; // what the spell checker can use
}

/** A saved login as the UI sees it: the password itself never leaves the main process this way. */
export interface PasswordSummary {
  id: string;
  origin: string;
  username: string;
  hasNote?: boolean;
  hasTotp?: boolean;
  updatedAt: number;
}

export interface PasswordAccountOption {
  id: string;
  username: string;
  /** Origin of the saved entry (set when matched across HTTPS subdomains). */
  origin?: string;
  isSubdomain?: boolean;
}

/** A question about the login of a page on screen, shown above it. */
export interface PasswordOffer {
  id: string;
  tabId: string;
  kind: 'save' | 'update' | 'fill';
  site: string;
  /** The logins to choose from for `fill`, else the one login being saved. */
  accounts: PasswordAccountOption[];
}

export type PasswordAnswer = 'save' | 'later' | 'never';

/** `unavailable`: Windows Hello is not set up, so the user cannot be verified. */
export type PasswordCopyResult = 'copied' | 'cancelled' | 'unavailable' | 'failed' | 'undecryptable';

export interface PasswordRevealResult {
  status: 'revealed' | 'cancelled' | 'unavailable' | 'failed' | 'undecryptable';
  password?: string;
  note?: string;
}

export interface PasswordUpsertInput {
  id?: string;
  origin: string;
  username: string;
  /** Required when adding; omitted or empty when editing keeps the existing password. */
  password?: string;
  /** Empty string removes note; undefined on edit keeps existing; non-empty sets/replaces encrypted note. */
  note?: string;
  /** Empty string removes TOTP; undefined on edit keeps existing; non-empty sets/replaces TOTP. */
  totp?: string;
}

export interface PasswordGenerateOptions {
  length?: number;
  uppercase?: boolean;
  lowercase?: boolean;
  digits?: boolean;
  symbols?: boolean;
}

export interface TotpCodeResult {
  code: string;
  remainingSeconds: number;
  period: number;
}

export interface PasswordTotpResult {
  status: 'ok' | 'cancelled' | 'unavailable' | 'failed' | 'undecryptable' | 'expired';
  totp?: TotpCodeResult;
}

export interface PasswordHealthIssue {
  id: string;
  origin: string;
  username: string;
  weak: boolean;
  reusedCount: number;
  pwnedCount?: number;
}

export interface PasswordHealthReport {
  total: number;
  weakCount: number;
  reusedCount: number;
  breachedCount?: number;
  breachCheckFailed?: boolean;
  checkedBreaches: boolean;
  issues: PasswordHealthIssue[];
}

export interface PasswordExportResult {
  ok: boolean;
  count?: number;
  skipped?: number;
  skippedTotp?: number;
  skippedNotes?: number;
  cancelled?: boolean;
  error?: string;
}

export interface PasswordImportResult {
  ok: boolean;
  added: number;
  updated: number;
  skipped: number;
  limitReached?: boolean;
  error?: string;
}

export interface PersistedBrowserState {
  version: 2;
  updatedAt: number;
  activeWorkspaceId: string;
  workspaces: Workspace[];
  folders: TabFolder[];
  tabs: PersistedTab[];
  bookmarks?: BookmarkItem[];
  closedTabs?: ClosedTabItem[];
  themeTemplates: SavedThemeTemplate[];
  settings: BrowserSettings;
}

export interface BrowserState {
  version: 2;
  updatedAt: number;
  activeWorkspaceId: string;
  workspaces: Workspace[];
  folders: TabFolder[];
  tabs: Tab[]; // bookmarks travel on their own channel (getBookmarks / onBookmarksChanged)
  themeTemplates: SavedThemeTemplate[];
  settings: BrowserSettings;
  downloads: DownloadItemState[];
  passwordOffers: PasswordOffer[];
  activeTabPasswordCount: number;
  isHtmlFullscreen: boolean;
  fullscreenHintHost?: string | null; // set for the first seconds of fullscreen
  lastSaveError?: string | null; // set while the newest state is NOT safely on disk
  startupNotice?: string | null; // e.g. state was recovered from a backup at launch
}

export interface SnapshotMeta {
  id: string;
  filename: string;
  timestamp: number;
  reason: string;
  workspaceCount: number;
  tabCount: number;
  sizeBytes: number;
  pinned?: boolean;
}

export interface MemoryStats {
  awakeTabs: number;
  sleepingTabs: number;
  totalTabs: number;
  approxMemoryMB: number;
}

/** `stale`: broken or written by an old version. `otherCopy`: opens another working copy of Orbit. */
export type DefaultBrowserRegistration = 'none' | 'current' | 'stale' | 'otherCopy';

export interface DefaultBrowserStatus {
  supported: boolean;
  registration: DefaultBrowserRegistration;
  isDefault: boolean;
}

export interface DefaultBrowserResult {
  ok: boolean;
  status: DefaultBrowserStatus;
  error?: string;
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CreateWorkspaceInput {
  name: string;
  iconType: WorkspaceIconType;
  icon: string;
  iconColor?: string | null;
  isolated: boolean;
  ephemeral?: boolean;
  appearance: WorkspaceAppearance;
}

export interface UpdateWorkspaceInput {
  id: string;
  name?: string;
  iconType?: WorkspaceIconType;
  icon?: string;
  iconColor?: string | null;
  isolated?: boolean;
  ephemeral?: boolean;
  appearance?: WorkspaceAppearance;
  shortcuts?: WorkspaceShortcut[];
}

export interface BookmarkImportResult {
  ok: boolean;
  added: number;
  skipped: number;
  limitReached?: boolean;
  error?: string;
}

export interface OrbitAPI {
  // State & events
  getState: () => Promise<BrowserState>;
  onStateChanged: (cb: (state: BrowserState) => void) => () => void;
  getBookmarks: () => Promise<BookmarkItem[]>;
  onBookmarksChanged: (cb: (bookmarks: BookmarkItem[]) => void) => () => void;
  onShortcutAction: (cb: (action: string) => void) => () => void;
  onToast: (cb: (message: string) => void) => () => void;
  onFindResult: (cb: (result: FindResultState) => void) => () => void;
  onAuthRequired: (cb: (req: AuthPromptRequest) => void) => () => void;
  onAuthCancelled: (cb: (requestId: string) => void) => () => void;
  respondAuth: (
    requestId: string,
    credentials: { username: string; password: string } | null
  ) => Promise<void>;

  onScreenShareRequested: (cb: (req: ScreenShareRequest) => void) => () => void;
  onScreenShareCancelled: (cb: (requestId: string) => void) => () => void;
  respondScreenShare: (requestId: string, answer: ScreenShareAnswer | null) => Promise<void>;

  // Layout & Window
  setViewportBounds: (bounds: ViewportBounds) => Promise<void>;
  /** On close the keyboard returns to the page, unless `keepShellFocus` (a shell field takes over). */
  setOverlayOpen: (open: boolean, keepShellFocus?: boolean) => Promise<void>;
  windowAction: (action: 'minimize' | 'maximize' | 'close') => Promise<void>;
  isWindowMaximized: () => Promise<boolean>;
  onWindowMaximizedChanged: (cb: (maximized: boolean) => void) => () => void;

  // Workspaces
  createWorkspace: (input: CreateWorkspaceInput) => Promise<Workspace>;
  createEphemeralWorkspace: () => Promise<Workspace>;
  updateWorkspace: (input: UpdateWorkspaceInput) => Promise<Workspace | null>;
  deleteWorkspace: (workspaceId: string) => Promise<boolean>;
  switchWorkspace: (workspaceId: string) => Promise<void>;
  reorderWorkspace: (draggedWorkspaceId: string, targetWorkspaceId: string) => Promise<void>;
  clearWorkspaceSession: (workspaceId: string) => Promise<void>;
  clearWorkspacePermissions: (workspaceId: string) => Promise<void>;

  // Saved Theme Templates
  saveThemeTemplate: (
    name: string,
    appearance: WorkspaceAppearance
  ) => Promise<{ ok: boolean; error?: string }>;
  deleteThemeTemplate: (templateId: string) => Promise<SavedThemeTemplate[]>;

  // Tabs
  createTab: (workspaceId?: string, url?: string, activate?: boolean) => Promise<Tab>;
  activateTab: (tabId: string) => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  /** Reopens the newest closed tab, or a specific one by id, in the workspace it came from. */
  reopenClosedTab: (closedTabId?: string) => Promise<Tab | null>;
  togglePinTab: (tabId: string) => Promise<void>;
  toggleEssentialTab: (tabId: string) => Promise<void>;
  duplicateTab: (tabId: string) => Promise<Tab | null>;
  moveTabToWorkspace: (tabId: string, targetWorkspaceId: string) => Promise<void>;
  reorderTab: (draggedTabId: string, targetTabId: string) => Promise<void>;
  sleepTab: (tabId: string) => Promise<void>;
  wakeTab: (tabId: string) => Promise<void>;
  sleepInactiveTabs: () => Promise<number>;
  toggleMuteTab: (tabId: string) => Promise<void>;
  /** Asks first; forgets the page's camera/microphone grants and reloads it. */
  revokeMediaAccess: (tabId: string) => Promise<boolean>;
  showTabContextMenu: (tabId: string) => Promise<void>;
  showWorkspaceContextMenu: (workspaceId: string) => Promise<void>;

  // Tab Folders
  createFolder: (workspaceId: string, name: string) => Promise<TabFolder>;
  updateFolder: (folderId: string, patch: { name?: string; collapsed?: boolean }) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
  setTabFolder: (tabId: string, folderId: string | null) => Promise<void>;

  // Split View
  openSplitView: (tabIdA: string, tabIdB?: string) => Promise<void>;
  closeSplitView: (keepTabId?: string) => Promise<void>;
  setSplitRatio: (ratio: number) => Promise<void>;
  swapSplitPanes: () => Promise<void>;

  // History & Closed Tabs
  getHistory: (query?: string, workspaceId?: string, limit?: number) => Promise<HistoryItem[]>;
  getClosedTabs: () => Promise<ClosedTabItem[]>;
  deleteHistoryEntry: (url: string, workspaceId?: string) => Promise<void>;
  /** Asks for confirmation in the main process; resolves true only when history was cleared. */
  clearWorkspaceHistory: (workspaceId?: string) => Promise<boolean>;

  // Bookmarks & Import
  toggleBookmark: (input?: {
    url?: string;
    title?: string;
    favicon?: string;
    workspaceId?: string | null;
    folder?: string;
  }) => Promise<{ added: boolean; bookmark?: BookmarkItem }>;
  deleteBookmark: (bookmarkId: string) => Promise<void>;
  importBookmarks: (
    source: 'file' | 'chrome' | 'edge' | 'brave'
  ) => Promise<BookmarkImportResult>;
  getDetectedBookmarkSources: () => Promise<
    Array<{ id: 'chrome' | 'edge' | 'brave'; label: string }>
  >;

  // Saved passwords
  getPasswords: () => Promise<{ entries: PasswordSummary[]; neverOrigins: string[] }>;
  /** Asks first; resolves true only when the password was deleted. */
  deletePassword: (id: string) => Promise<boolean>;
  /** Asks for the Windows PIN or fingerprint first. */
  copyPassword: (id: string) => Promise<PasswordCopyResult>;
  /** Asks for Windows Hello first, then returns the plaintext password (and encrypted note) for short-lived display. */
  revealPassword: (id: string) => Promise<PasswordRevealResult>;
  /** Adds a new saved login or edits an existing one. */
  savePasswordManual: (input: PasswordUpsertInput) => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  /** Takes a site off the "never save" list. */
  allowPasswordSite: (origin: string) => Promise<boolean>;
  answerPasswordOffer: (offerId: string, answer: PasswordAnswer) => Promise<void>;
  fillPassword: (tabId: string, entryId: string) => Promise<boolean>;
  /** Imports saved logins from a browser/password-manager CSV export. */
  importPasswords: () => Promise<PasswordImportResult>;
  /** Exports all saved logins to a Chrome-compatible CSV after Windows Hello verification. */
  exportPasswordsCsv: () => Promise<PasswordExportResult>;
  /** Exports all saved logins to a passphrase-encrypted AES-256-GCM backup file after Windows Hello verification. */
  exportPasswordsEncrypted: (passphrase: string) => Promise<PasswordExportResult>;
  /** Imports saved logins from a passphrase-encrypted Orbit backup file. */
  importPasswordsEncrypted: (passphrase: string) => Promise<PasswordImportResult>;
  /** Generates a CSPRNG strong password. */
  generatePassword: (options?: PasswordGenerateOptions) => Promise<string>;
  /** Copies an already-generated preview password to the safe clipboard (60s auto-clear). */
  copyGeneratedPassword: (password: string) => Promise<boolean>;
  /** Generates a CSPRNG strong password and copies it to the safe clipboard (60s auto-clear). */
  generateAndCopyPassword: (options?: PasswordGenerateOptions) => Promise<boolean>;
  /** Returns the current TOTP (2FA) code after user verification (or in-memory 2-minute reuse). */
  getPasswordTotp: (id: string, prompt?: boolean) => Promise<PasswordTotpResult>;
  /** Copies the current TOTP (2FA) code to the safe clipboard after user verification. */
  copyPasswordTotp: (id: string) => Promise<PasswordCopyResult>;
  /** Audits saved passwords locally (weak/reused) and optionally checks HIBP k-anonymity breaches. */
  auditPasswords: (checkBreaches?: boolean) => Promise<{ ok: boolean; report?: PasswordHealthReport; error?: string }>;
  /** Opens a quick-fill menu or re-displays fill options for the active tab. */
  showActiveTabPasswords: () => Promise<void>;

  // Navigation, Zoom & Find
  navigate: (input: string, tabId?: string) => Promise<void>;
  goBack: (tabId?: string) => Promise<void>;
  goForward: (tabId?: string) => Promise<void>;
  reload: (tabId?: string, ignoreCache?: boolean) => Promise<void>;
  stop: (tabId?: string) => Promise<void>;
  print: (tabId?: string) => Promise<void>;
  openDevTools: (tabId?: string) => Promise<void>;
  setZoom: (action: 'in' | 'out' | 'reset', tabId?: string) => Promise<number>;
  /** `newSession` must be true for a new query and false when stepping to the next/previous match. */
  findInPage: (text: string, forward?: boolean, newSession?: boolean) => Promise<void>;
  stopFindInPage: (tabId?: string) => Promise<void>;
  /** `includeRemote: false` answers instantly from local data; `true` also waits for the search engine. */
  getSuggestions: (
    query: string,
    workspaceId?: string,
    includeRemote?: boolean
  ) => Promise<SuggestionItem[]>;
  captureActivePage: () => Promise<string | null>;

  // Downloads
  openDownload: (downloadId: string) => Promise<void>;
  showDownloadInFolder: (downloadId: string) => Promise<void>;
  cancelDownload: (downloadId: string) => Promise<void>;
  /** Continues an interrupted download, or starts it again when the server cannot continue it. */
  retryDownload: (downloadId: string) => Promise<void>;
  clearDownloads: () => Promise<void>;

  // Settings, Adblock & Memory
  updateSettings: (patch: Partial<BrowserSettings>) => Promise<BrowserSettings>;
  /** Asks first; resolves true only when the settings were reset. */
  resetSettings: () => Promise<boolean>;
  /** Opens the native folder picker; false when the user cancelled. */
  chooseDownloadDirectory: () => Promise<boolean>;
  getAppInfo: () => Promise<AppInfo>;
  getSitePermissions: (workspaceId: string) => Promise<SitePermission[]>;
  /** Forgets one remembered answer, so the site has to ask again. */
  removeSitePermission: (workspaceId: string, permissionId: string) => Promise<void>;
  toggleAdblockSite: (hostname: string) => Promise<boolean>;
  getMemoryStats: () => Promise<MemoryStats>;
  getDefaultBrowserStatus: () => Promise<DefaultBrowserStatus>;
  openDefaultBrowserSettings: () => Promise<DefaultBrowserResult>;
  /** Writes this copy's Windows registration again without opening the Windows settings. */
  repairDefaultBrowser: () => Promise<DefaultBrowserResult>;

  // Crash-proof Snapshots & Export/Import
  listSnapshots: () => Promise<SnapshotMeta[]>;
  createSnapshot: (reason?: string) => Promise<SnapshotMeta | null>;
  // `ok: false` without `error` means the user cancelled.
  restoreSnapshot: (filename: string) => Promise<{ ok: boolean; error?: string }>;
  deleteSnapshot: (filename: string) => Promise<{ ok: boolean; error?: string }>;
  exportBackupToFile: () => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  importBackupFromFile: () => Promise<{ ok: boolean; error?: string }>;
  openBackupFolder: () => Promise<void>;
  /** Writes the current state now; resolves true when it reached the disk. */
  retrySave: () => Promise<boolean>;
  dismissStartupNotice: () => Promise<void>;
}

declare global {
  interface Window {
    orbit: OrbitAPI;
  }
}
