export const IPC = {
  // State & events
  GET_STATE: 'orbit:get-state',
  STATE_CHANGED: 'orbit:state-changed',
  GET_BOOKMARKS: 'orbit:get-bookmarks',
  BOOKMARKS_CHANGED: 'orbit:bookmarks-changed',
  SHORTCUT_ACTION: 'orbit:shortcut-action',
  TOAST_EVENT: 'orbit:toast',
  FIND_RESULT: 'orbit:find-result',
  WINDOW_MAXIMIZED: 'orbit:window-maximized',
  AUTH_REQUIRED: 'orbit:auth-required',
  AUTH_CANCELLED: 'orbit:auth-cancelled',
  AUTH_RESPONSE: 'orbit:auth-response',
  SCREEN_SHARE_REQUESTED: 'orbit:screen-share-requested',
  SCREEN_SHARE_CANCELLED: 'orbit:screen-share-cancelled',
  SCREEN_SHARE_RESPONSE: 'orbit:screen-share-response',

  // Layout & Window
  SET_VIEWPORT_BOUNDS: 'orbit:set-viewport-bounds',
  SET_OVERLAY_OPEN: 'orbit:set-overlay-open',
  WINDOW_ACTION: 'orbit:window-action',
  IS_WINDOW_MAXIMIZED: 'orbit:is-window-maximized',

  // Workspaces
  CREATE_WORKSPACE: 'orbit:create-workspace',
  CREATE_EPHEMERAL_WORKSPACE: 'orbit:create-ephemeral-workspace',
  UPDATE_WORKSPACE: 'orbit:update-workspace',
  DELETE_WORKSPACE: 'orbit:delete-workspace',
  SWITCH_WORKSPACE: 'orbit:switch-workspace',
  REORDER_WORKSPACE: 'orbit:reorder-workspace',
  CLEAR_WORKSPACE_SESSION: 'orbit:clear-workspace-session',
  CLEAR_WORKSPACE_PERMISSIONS: 'orbit:clear-workspace-permissions',

  // Theme templates
  SAVE_THEME_TEMPLATE: 'orbit:save-theme-template',
  DELETE_THEME_TEMPLATE: 'orbit:delete-theme-template',

  // Tabs
  CREATE_TAB: 'orbit:create-tab',
  ACTIVATE_TAB: 'orbit:activate-tab',
  CLOSE_TAB: 'orbit:close-tab',
  REOPEN_CLOSED_TAB: 'orbit:reopen-closed-tab',
  TOGGLE_PIN_TAB: 'orbit:toggle-pin-tab',
  TOGGLE_ESSENTIAL_TAB: 'orbit:toggle-essential-tab',
  DUPLICATE_TAB: 'orbit:duplicate-tab',
  MOVE_TAB_TO_WORKSPACE: 'orbit:move-tab-to-workspace',
  REORDER_TAB: 'orbit:reorder-tab',
  SLEEP_TAB: 'orbit:sleep-tab',
  WAKE_TAB: 'orbit:wake-tab',
  SLEEP_INACTIVE_TABS: 'orbit:sleep-inactive-tabs',
  TOGGLE_MUTE_TAB: 'orbit:toggle-mute-tab',
  REVOKE_MEDIA_ACCESS: 'orbit:revoke-media-access',
  SHOW_TAB_CONTEXT_MENU: 'orbit:show-tab-context-menu',
  SHOW_WORKSPACE_CONTEXT_MENU: 'orbit:show-workspace-context-menu',

  // Tab Folders
  CREATE_FOLDER: 'orbit:create-folder',
  UPDATE_FOLDER: 'orbit:update-folder',
  DELETE_FOLDER: 'orbit:delete-folder',
  SET_TAB_FOLDER: 'orbit:set-tab-folder',

  // Split View
  OPEN_SPLIT_VIEW: 'orbit:open-split-view',
  CLOSE_SPLIT_VIEW: 'orbit:close-split-view',
  SET_SPLIT_RATIO: 'orbit:set-split-ratio',
  SWAP_SPLIT_PANES: 'orbit:swap-split-panes',

  // History & Closed Tabs
  GET_HISTORY: 'orbit:get-history',
  GET_CLOSED_TABS: 'orbit:get-closed-tabs',
  DELETE_HISTORY_ENTRY: 'orbit:delete-history-entry',
  CLEAR_WORKSPACE_HISTORY: 'orbit:clear-workspace-history',

  // Bookmarks & Import
  TOGGLE_BOOKMARK: 'orbit:toggle-bookmark',
  DELETE_BOOKMARK: 'orbit:delete-bookmark',
  IMPORT_BOOKMARKS: 'orbit:import-bookmarks',
  GET_DETECTED_BOOKMARK_SOURCES: 'orbit:get-detected-bookmark-sources',

  // Saved passwords
  GET_PASSWORDS: 'orbit:get-passwords',
  DELETE_PASSWORD: 'orbit:delete-password',
  COPY_PASSWORD: 'orbit:copy-password',
  REVEAL_PASSWORD: 'orbit:reveal-password',
  SAVE_PASSWORD_MANUAL: 'orbit:save-password-manual',
  ALLOW_PASSWORD_SITE: 'orbit:allow-password-site',
  ANSWER_PASSWORD_OFFER: 'orbit:answer-password-offer',
  FILL_PASSWORD: 'orbit:fill-password',
  IMPORT_PASSWORDS: 'orbit:import-passwords',
  EXPORT_PASSWORDS_CSV: 'orbit:export-passwords-csv',
  EXPORT_PASSWORDS_ENCRYPTED: 'orbit:export-passwords-encrypted',
  IMPORT_PASSWORDS_ENCRYPTED: 'orbit:import-passwords-encrypted',
  GENERATE_PASSWORD: 'orbit:generate-password',
  COPY_GENERATED_PASSWORD: 'orbit:copy-generated-password',
  GENERATE_AND_COPY_PASSWORD: 'orbit:generate-and-copy-password',
  GET_PASSWORD_TOTP: 'orbit:get-password-totp',
  COPY_PASSWORD_TOTP: 'orbit:copy-password-totp',
  AUDIT_PASSWORDS: 'orbit:audit-passwords',
  SHOW_ACTIVE_TAB_PASSWORDS: 'orbit:show-active-tab-passwords',

  // Navigation, Zoom, Find & Suggestions
  NAVIGATE: 'orbit:navigate',
  GO_BACK: 'orbit:go-back',
  GO_FORWARD: 'orbit:go-forward',
  RELOAD: 'orbit:reload',
  STOP: 'orbit:stop',
  PRINT: 'orbit:print',
  OPEN_DEVTOOLS: 'orbit:open-devtools',
  SET_ZOOM: 'orbit:set-zoom',
  FIND_IN_PAGE: 'orbit:find-in-page',
  STOP_FIND_IN_PAGE: 'orbit:stop-find-in-page',
  GET_SUGGESTIONS: 'orbit:get-suggestions',
  CAPTURE_ACTIVE_PAGE: 'orbit:capture-active-page',

  // Downloads
  OPEN_DOWNLOAD: 'orbit:open-download',
  SHOW_DOWNLOAD_IN_FOLDER: 'orbit:show-download-in-folder',
  CANCEL_DOWNLOAD: 'orbit:cancel-download',
  RETRY_DOWNLOAD: 'orbit:retry-download',
  CLEAR_DOWNLOADS: 'orbit:clear-downloads',

  // Settings, Adblock allowlist & Memory
  UPDATE_SETTINGS: 'orbit:update-settings',
  RESET_SETTINGS: 'orbit:reset-settings',
  CHOOSE_DOWNLOAD_DIRECTORY: 'orbit:choose-download-directory',
  GET_APP_INFO: 'orbit:get-app-info',
  GET_SITE_PERMISSIONS: 'orbit:get-site-permissions',
  REMOVE_SITE_PERMISSION: 'orbit:remove-site-permission',
  TOGGLE_ADBLOCK_SITE: 'orbit:toggle-adblock-site',
  GET_MEMORY_STATS: 'orbit:get-memory-stats',
  GET_DEFAULT_BROWSER_STATUS: 'orbit:get-default-browser-status',
  OPEN_DEFAULT_BROWSER_SETTINGS: 'orbit:open-default-browser-settings',
  REPAIR_DEFAULT_BROWSER: 'orbit:repair-default-browser',

  // Snapshots & Backup
  LIST_SNAPSHOTS: 'orbit:list-snapshots',
  CREATE_SNAPSHOT: 'orbit:create-snapshot',
  RESTORE_SNAPSHOT: 'orbit:restore-snapshot',
  DELETE_SNAPSHOT: 'orbit:delete-snapshot',
  EXPORT_BACKUP: 'orbit:export-backup',
  IMPORT_BACKUP: 'orbit:import-backup',
  OPEN_BACKUP_FOLDER: 'orbit:open-backup-folder',
  RETRY_SAVE: 'orbit:retry-save',
  DISMISS_STARTUP_NOTICE: 'orbit:dismiss-startup-notice',
} as const;

/** Between main and the preload of web pages (`src/preload/page.ts`), on each page's own `webContents.ipc`. */
export const PAGE_IPC = {
  // Page to main: untrusted reports
  LOGIN_FORM: 'orbit-page:login-form',
  LOGIN_ATTEMPT: 'orbit-page:login-attempt',
  LOGIN_DONE: 'orbit-page:login-done',
  FILL_GENERATED_RESULT: 'orbit-page:fill-generated-result',
  EDITED: 'orbit-page:edited',
  // Main to page
  CHECK_FORM: 'orbit-page:check-form',
  FILL: 'orbit-page:fill',
  FILL_GENERATED: 'orbit-page:fill-generated',
} as const;
