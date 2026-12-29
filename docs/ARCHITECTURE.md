# Architecture — Orbit Browser

Reference for agents: product overview, module map and the full invariants. `AGENTS.md` holds the short rules; read the
matching section here before changing that area, and update it when the design changes.

## Project Overview

Orbit Browser is a customizable desktop browser built with **Electron 45 + React 19 + TypeScript + Vite + esbuild**. It combines:

- **Zen Browser–inspired workspace workflow:** Isolated workspaces (`persist:ws-<id>` containers), Essentials (global top icon tiles), collapsible Tab Folders, Split View (dual panes), smooth Auto-Hide sidebar focus mode, and a centered floating Command Omnibar (`Ctrl+L`, `Ctrl+T` over active pages, `Ctrl+K` / `>` command palette).
- **Ritim design system:** Calm, eye-friendly matte surfaces by default with 7 light/dark palettes (`youtube`, `forest`, `ocean`, `lavender`, `amber`, `vscode`, `night`), crisp `1px` borders, type-scale tokens (`--fs-xs`..`--fs-xl`), `prefers-reduced-motion`, and an optional per-workspace **Theme Studio** with WCAG AA automatic contrast (`deriveReadableText`) and reusable saved Theme Templates.
- **Zero-data-loss durability:** Workspaces, tabs, folders, themes, and templates must never be silently lost across crashes, power loss, antivirus file locks, or accidental deletion.
- **UI language:** All user-facing UI strings, menus, dialogs, and toasts default to **English** (`en`) and support live switching between **English** (`en`) and **Turkish** (`tr`) through `src/shared/i18n/`. Keep both catalogs in sync. Code, comments, tests, and documentation are in English.

## Architecture & Module Map

State has **one owner**: the Electron main process. The React renderer is a pure view over IPC snapshots.

### `src/shared/` (Node-safe — NO DOM APIs except `renderer/themeDom.ts`)
- `i18n/` (`index.ts`, `en.ts`, `tr.ts`) — Zero-dependency, Node-safe typed UI message catalogs (`en` default, `tr` parity enforced by TypeScript), interpolation (`t`), and locale helpers (`localeTag`, `intlLang`).
- `ipc.ts` — Single source of truth for all IPC channel names.
- `types.ts` — Persisted (`PersistedTab`, `Workspace`, `TabFolder`, `PersistedState`) vs. runtime/ephemeral (`Tab`, `BrowserState`, `SuggestionItem`, `HistoryItem`, `DownloadItemState`) types and the `OrbitAPI` preload contract.
- `themeModel.ts` — Pure Ritim palette metadata, 40 Lucide icon definitions, 40 emojis, icon color swatches, Theme Studio presets, sanitization, and WCAG AA contrast math.
- `urlKey.ts` — `bookmarkUrlKey`, the identity of a bookmark URL for both processes.
- `loginForm.ts` — Which inputs of a page are its username and password (pure, no DOM).
- `mediaGrants.ts` — Localized text for the devices a page was given.
- `text.ts` — `trimIcon`, cuts a workspace icon without splitting an emoji.
- `splitView.ts` — `resolveActiveSplitPair` and the split ratio limits for both processes.
- `zoom.ts` — Zoom steps and `zoomForHost`: the zoom of a site, or the default one.

### `src/main/`
- `index.ts` — App bootstrap, `requestSingleInstanceLock()`, clean Chrome `userAgentFallback`, locked `mainWindow`, `Menu.setApplicationMenu(null)`, Windows `session-end` / `before-quit` flush, and IPC registration through `handleSecure`.
- `relaunch.ts` — Must stay the first import of `index.ts`: starts a real Electron when the app was started with `ELECTRON_RUN_AS_NODE`.
- `windowState.ts` — Electron's `windowStatePersistence` keeps the main window's size, position and maximized state; this file only corrects a close in fullscreen (never starts in fullscreen, maximized again if it was before).
- `errorLog.ts` — `ErrorLog`, a size-limited `logs/orbit.log` in the profile. Web addresses are removed from every line.
- `fileUtils.ts` — Atomic writes, reads that wait for locks, `quarantineCorruptFile`, path comparison.
- `ipcSecurity.ts` — `createHandleSecure`, the sender check (`isTrustedSender`, `isAllowedRendererUrl`) and IPC argument guards.
- `browserController.ts` — Central orchestrator separating persisted state from ephemeral UI state, batching state broadcasts (~16 ms), managing workspaces, tabs, essentials, folders, split view, history, and hibernation.
- `viewManager.ts` — Manages `WebContentsView` instances (never use deprecated `BrowserView` or `<webview>`), dual-pane Split View bounds, focus tracking, hibernation navigation history save/restore, HTML5/OS fullscreen lifecycle (`fullscreenTabId`), load error / crash states, and `captureTabPage()` JPEG snapshots for modal/Omnibar backdrops.
- `storage.ts` — Atomic `fsync` + rename persistence with Windows `EPERM`/`EBUSY` retries, `350ms` debounce + `2000ms` `maxWait`, corrupt-file quarantine (`state.json.corrupt-<ts>`) without clobbering `.bak`, hourly snapshots when dirty, separate tiered retention quotas (critical `before-*`, `manual`, recent hourly, daily), and strict `sanitizeState`.
- `sessionPolicy.ts` — Deny-by-default web permissions persisted to `permissions.json` per workspace, strict `ALLOWED_EXTERNAL_SCHEMES` allowlist for `openExternal` (always prompts with target URL, never remembered), Chromium URL-filtered adblocker with per-site allowlist, and `will-download` tracking.
- `clientCertificate.ts` — Handles `app` `select-client-certificate` (accepting Electron's `host:port` form) so OS-store client certificates are never sent unasked; prompts via native dialog with no-cert default, 3 declines per page before 60 s silence, never saved on disk.
- `screenShare.ts` — Asks which screen or window a page may capture (`getDisplayMedia`), every time.
- `shortcutRouter.ts` — Keyboard shortcut routing with `isAutoRepeat` guard, Turkish Q layout support, and web-editor safety.
- `urlUtils.ts` — URL normalization (Turkish IDN, `host:port`, query strings, `mailto:`/`tel:`) and strict separation between user-typed URLs vs. page-originated URLs (`http:`/`https:` only).
- `historyStore.ts` — Workspace-container-scoped `history.json` with frecency ranking.
- `passwordStore.ts` — `passwords.json`: saved logins (password + optional note & TOTP secret, all encrypted with `safeStorage` DPAPI), with conflict-safe manual upsert/edit and atomic batch import.
- `passwordsImport.ts` — RFC 4180 CSV parser for Chrome, Edge, Brave, Firefox, Safari, and password-manager exports (including `note` and `otpauth`/TOTP columns), enforcing `toLoginOrigin` and length/size limits.
- `passwordExtras.ts` — HTTPS eTLD+1 subdomain matching (`tldts-experimental`), CSPRNG password generator (`crypto.randomInt`), RFC 6238 TOTP generator, Chrome-compatible CSV export, AES-256-GCM + `scrypt` encrypted backup, and local weak/reused + opt-in HIBP k-anonymity password health audit.
- `passwordManager.ts` — Follows the logins of every page and OAuth popup, builds the save/fill questions (`BrowserState.passwordOffers`, including labeled HTTPS eTLD+1 subdomain matches), and fills saved or generated logins on request.
- `userVerification.ts` — Windows Hello prompt (PIN, fingerprint) through a constant Windows PowerShell script, because Electron has no API for it.
- `secretClipboard.ts` — Puts a password on the clipboard for 60 s, marked so that Windows keeps it out of the clipboard history.
- `suggestions.ts` — Main-process `net.fetch` live search suggestions (Google/DuckDuckGo/Bing) merged with open tabs, workspace shortcuts, and history.
- `adblockEngine.ts` — `AdblockEngine` on `@ghostery/adblocker` filter lists, with a built-in fallback domain list.
- `bookmarksImport.ts` — Parses Chromium JSON and Netscape HTML bookmarks, detects the bookmark files of every profile of installed browsers, merges with a limit.
- `faviconService.ts` — Favicon fetch, decode and validation (size limits, raster only), `FaviconCache`, persistent `FaviconStore`, `BookmarkHydrationCache`.
- `tabPolicy.ts` — Pure policies: Chrome user agent, auto-sleep eligibility, trusted OAuth popups, workspace data clearing, runnable file types, media permission keys.
- `menuFactory.ts` — Native Electron context menus (page editing + spellcheck suggestions + images/links, tab actions, workspace actions).
- `downloadPath.ts` — Safe file name and a free path for downloads that are saved without asking.
- `startupPage.ts` — `withStartupPage`: starts on a new tab page when the user chose so; every saved tab stays.
- `launchArgs.ts` — Extracts and validates external launch URLs / browser-safe files from `process.argv` and `second-instance`.
- `defaultBrowser.ts` — Windows `HKCU` Default Apps registration (`StartMenuInternet`, `RegisteredApplications`, `OrbitBrowserURL` / `OrbitBrowserHTML`) and status check, which compares the registered open commands with this copy's own. After the UI has loaded, an existing registration whose program or app folder is gone, or an old command form of this copy, is renewed in the background; a first registration, another working copy and `UserChoice*` are never touched. All registry access goes through `windowsRegistry`, which the smoke test replaces.

### `src/preload/`
- `index.ts` — Narrow `contextBridge.exposeInMainWorld('orbit', ...)` API. Never expose raw `ipcRenderer`.
- `page.ts` — Preload of web pages (top frame only). Reports login forms and submitted logins, fills one when main says so; exposes nothing to the page.

### `src/renderer/`
- `i18n.tsx` — `I18nProvider` and `useI18n` hook for live `en`/`tr` UI switching and `<html lang>` sync.
- `App.tsx` — Shell layout, Windows top strip, animated `.sidebar-host` Auto-Hide focus mode, Split View divider, `rAF`-throttled `ResizeObserver` viewport bounds sync, live webpage JPEG backdrop for overlays.
- `themeDom.ts` — Applies resolved Ritim palette/custom Theme Studio CSS variables to `:root`.
- `useSuggestions.ts` — Suggestion hook: local results first, then remote, with a request sequence guard.
- `stateSharing.ts` — Reuses unchanged objects between broadcasts so `React.memo` works.
- `hooks.ts` — Shared hooks, including `useActionRunner` (error text of failed dialog actions).
- `tabListKeys.ts` — Arrow keys, Home and End in every `role="tablist"`; a list has one Tab stop.
- `labels.ts` — Host names and other texts that several components show.
- `settingsSearch.ts` — Turkish-insensitive matching of the settings search.
- `shortcutInput.ts` — Checks the address of a new shortcut card.
- `styles.css` — Ritim 7-palette light/dark tokens, dedicated Mineral Teal Settings light/dark theme, glass/studio rules, type scale, reduced-motion overrides.
- `components/` — `Sidebar.tsx`, `SidebarDrawers.tsx` (downloads, history, bookmarks), `FolderRow.tsx`, `ScreenShareDialog.tsx`, `CommandOmnibar.tsx`, `NewTabPage.tsx`, `WorkspaceModal.tsx`, `settings/` (`SettingsPage.tsx`: section menu and search, one file per group of sections, shared rows in `parts.tsx`), `WorkspaceIcon.tsx`, `TabRow.tsx`, `TopNotices.tsx` (save errors, `PasswordNotice.tsx`), `PasswordSettings.tsx`, `ErrorBoundary.tsx`, and `Dialog.tsx`, the shared modal shell (focus trap, Escape): every new overlay must use it.

### `tests/` & `scripts/`
- `tests/orbit.test.ts` — Test entry (`npm test` bundles this file, so it must import the others).
- `tests/smoke/` — `npm run test:smoke`: the built app in a real Electron on a temporary profile. `setup.ts` refuses any other profile and answers native dialogs. Use it for what the stub cannot show: rendering, trusted input, frames, popups.
- `tests/core.test.ts` — Unit tests for URL security, storage recovery/quotas, sanitization, shortcuts, theme contrast math, history isolation, and suggestions.
- `tests/dataLayer.test.ts` — Storage failure paths, URL privacy, Turkish search folding, bookmark parsing.
- `tests/theme.test.ts` — WCAG contrast of the `styles.css` tokens in all 7 palettes (light and dark) and Theme Studio surfaces.
- `tests/controller.test.ts` — `BrowserController` + `ViewManager` behaviour against `tests/electronStub.ts`, which `npm test` substitutes for `electron`.
- `tests/controllerSetup.ts` — `setup()`: a controller on the stub and a temporary profile.
- `tests/edgeCases.test.ts` — Small rules of menus, shortcuts, downloads, filter lists, imports and broken files.
- `tests/passwords.test.ts` — Login field detection, the encrypted password file, save/fill questions and origin checks.
- `tests/settings.test.ts` — Settings sanitizing, startup page, download folder, default zoom, reset and settings search.
- `tests/ipcSecurity.test.ts` — IPC sender check and argument guards.
- `tests/launchArgs.test.ts` — CLI launch URL extraction, Windows default-browser registry entries, and `openExternalLaunchUrls`.
- `tests/defaultBrowser.test.ts` — Check and repair of the Windows registration on an in-memory registry.
- `tests/i18n.test.ts` — `en`/`tr` catalog key and placeholder parity, `language` settings sanitization, and live `en`/`tr` output checks.
- `scripts/launch.js` — Deletes inherited `ELECTRON_RUN_AS_NODE` before spawning Electron (required when launching from Electron-based IDEs).
- `scripts/make-icon.js` — Generates `assets/orbit.ico` and `assets/orbit.png`.
- `scripts/create-desktop-shortcut.ps1` — Creates/updates `Desktop\Orbit Browser.lnk` relative to the project folder.
- `scripts/register-default-browser.ps1` — Registers Orbit Browser in `HKCU` for Windows Default Apps (with optional `-OpenSettings`).

## Non-Negotiable Invariants & Pitfalls

### 1. Electron Security
- Keep `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` on both `mainWindow` and every `WebContentsView`.
- Keep `mainWindow` locked: block `will-navigate` away from `index.html`, deny `setWindowOpenHandler`, block external `dragover`/`drop` in the renderer, keep the strict CSP in `index.html`, and register every IPC handler through `handleSecure` (normalized case-insensitive `fileURLToPath` check on Windows).
- An IPC call is trusted only from the top frame of the shell window; a missing `senderFrame` is refused. Argument types are the renderer's promise only: register handlers that take one id with `handleById`, guard free text with `requireString` and numbers for native bounds with `isFiniteNumber`.
- Page-originated links (`setWindowOpenHandler`, context menu) must **only** allow `http:` / `https:`. Never let web pages load `file://` or `javascript:`. Same-tab navigations and redirects (`attachNavigationGuards`) also allow `blob:` made by an http(s) page: sites open PDFs and start exports that way.
- Pages get a clean Chrome User-Agent, except `accounts.google.com` / `accounts.youtube.com`, whose requests carry Electron's own one (`rewriteUserAgentHeader`): Google rejects sign-in from a browser that claims to be Chrome.
- Permissions are **deny by default**. `openExternal` must use the `ALLOWED_EXTERNAL_SCHEMES` allowlist, always prompt with the exact target URL (`formatExternalUrlForPrompt` says how much of a very long one is hidden), and **never** be remembered.
- A permission prompt for a frame also names the page around it. Remembered permissions for cross-origin frames are scoped to `(partition, topOrigin, origin, permission)` so third-party embeds cannot silently inherit top-level grants. "Şimdi Değil" (default and Esc) is not remembered, but the same request is then refused silently for 60 s.
- Windows cuts long names in native dialogs and titles at their end, where the real domain is. Show a page-controlled host or origin there only through `formatSiteForPrompt`.
- The default session runs only the shell and refuses every permission check and request.
- Page icons are fetched by main, so a page on a public host must not name one on a private host (`isPrivateHost`), redirects included. Use `createFaviconFetcher` (`net.request`), never `session.fetch`; cookies go only to the page's own origin. Known limit: a public DNS name that resolves to a private IP is not detected.
- An `about:blank` popup is allowed only from a visible page, counts toward the same limit, keeps the navigation guards, and its title names the site that opened it. Form posts and the referrer go along to a new tab (`PageRequest`); a form with files is refused with a message.
- Screen sharing is asked for every time through Orbit's own picker, only for the page in view, and is never remembered.
- Client certificates (`select-client-certificate`) are never sent unasked and never remembered on disk; default/Esc sends none (Chromium keeps a "none" answer for that site in the same session until Orbit restarts), and main-process `net`, shell, empty-list, and unparsable requests get none silently.
- Filter lists are requested and read from disk only while the ad blocker is on (`updateAdblockLists`); a failed download is repeated after 1, 5, 15 and then every 60 minutes.
- `did-navigate-in-page` and similar events fire for **iframes** too: check `isMainFrame` before using their URL. The OAuth popup title must only show the committed main-frame URL.
- Pages may open a limited number of tabs and sign-in popups in a short time (`SlidingWindowLimiter`), and only an attached (visible) page may bring its new tab to the front.
- `user:pass@` in an address is used for that one load only. Everything that is kept or shown (`tab.url`, `tab.error.url`, history, closed tabs) goes through `stripUrlCredentials`; load the full address with `loadUrlInTab(tab, url)`. Saved bookmarks keep theirs.
- An HTTP password prompt names the page and the server, and is shown only while its tab is visible (`visibleAuthRequests`). Always answer by `requestId`. `realm` is server-chosen text: keep it short and labelled.
- **Saved passwords:** the page preload is the one sender outside `handleSecure`. Listen to it only on that page's own `webContents.ipc`, check `isTopFrameOf`, and take the origin from `senderFrame.origin`, never from the message. It only reports; it cannot ask for a password.
- A password is filled only after a click in Orbit's own UI and only into its own origin or a same-eTLD+1 HTTPS subdomain (labeled explicitly in the UI; never across `http:` or public-suffix tenants); main checks the target origin before and after decrypting, the preload once more. It never goes to the shell renderer by default (offers and lists hold metadata only; copying, exporting, and short-lived 15 s reveal require `verifyWindowsUser`). Only a `fillable` field (clearly shown, editable) is filled; whether a login form is still there depends on `visible` alone, because sites disable the form while they check the login.
- Copying, revealing, or exporting saved passwords—and showing or copying 2FA (TOTP) codes—always asks `verifyWindowsUser` first and fails closed: only `verified` proceeds, also when Windows Hello is not set up (2FA verification counts for that entry for 2 minutes in memory only; automatic code refresh never prompts). Nothing but the window handle and a compile-time hardcoded language prompt literal may be put into its script.
- Passwords are kept for `https:` and, on this computer or the local network, `http:` (`toLoginOrigin`). OAuth popup windows run with `preload/page.ts` (`sandbox: true`, `contextIsolation: true`) and support fill, generate, and save handoff to their opener tab. Known limits: login forms in cross-origin iframes are neither saved nor filled. DPAPI does not protect against other programs of the same Windows user.
- Opening a downloaded file that Windows can run (`isRunnableFile`) always asks first, with "İptal" as the default.
- The download folder is chosen only in the native folder picker (`chooseDownloadDirectory`); `updateSettings` accepts nothing but `null` for it, and imports and restores keep this computer's folder and "ask where to save" setting. While asking is off, a page may save 10 files in 30 s without a question; after that the save dialog appears again. Save dialogs themselves are limited to 10 per 30 s per partition; further page downloads are prevented before listing with one toast per window, while user-started downloads ("Yeniden dene", "Resmi Kaydet...") get a short-lived one-shot bypass for their partition and URL.
- Camera/microphone grants are recorded per page (`Tab.mediaGrants`). Electron does not report live capture, so the UI says "erişim verildi", never "kullanılıyor".

### 2. Storage & Durability
- Never overwrite `.bak` with a corrupt `state.json`; quarantine bad files as `state.json.corrupt-<timestamp>`.
- Keep ephemeral runtime fields (`loading`, `canGoBack`, `canGoForward`, `audible`, `loadError`, `crashed`, `mediaGrants`) out of `PersistedTab` so transient UI events never trigger disk writes.
- Keep `manual` snapshots and critical safety snapshots (`before-delete-workspace`, `before-restore`, `before-import`) in **separate** retention quotas.
- Always wrap snapshot writes in atomic write + error handling so a disk error can never block startup or lose in-memory state.
- `createSnapshot()` returns `null` on failure. Destructive actions (workspace delete, restore, import) must **stop** when their safety snapshot is `null`.
- A locked `state.json` (`EBUSY`/`EPERM`/`EACCES`) is not corruption: never quarantine or overwrite it. A failed save stays pending and is retried; `lastSaveError` stays set until a save succeeds.
- Clearing cookies never clears history. Clearing history always asks first and names every workspace it affects.
- Clear a web session only through `clearSessionData()`: it puts the session's pages to sleep, waits until they are gone (unload handlers can still write), blocks new loads, then clears storage, cache and HTTP logins. Say "temizlendi" only when it resolves true, and call `syncActiveView()` afterwards.
- When the user clears history or purges a workspace, `.bak` must get the new content as well: `persist(true, true)` (`backupSyncPending` retries a failed write). Ordinary saves keep the previous state in `.bak`.
- When a broken password or history file is moved aside, the user is told once (`notice` → `startupNotice`).
- Deleting one history entry also writes both files at once (`deleteEntry`).
- The error log must never hold page addresses or titles: log through `console.error`, which `ErrorLog` cleans.
- An unusable `permissions.json` or `history.json` is moved aside (`asidePath`) before anything is saved in its place.
- `passwords.json` never enters snapshots or exports. Its `.bak` always gets the same content, so a deleted password is gone from both. While the file is locked nothing is written, and an entry that cannot be decrypted is kept.
- Snapshots are deleted one by one, after a native confirm, and only by a name that matches `SNAPSHOT_NAME_RE`.
- Private (ephemeral) workspaces must leave nothing on disk: zoom and adblock overrides stay in memory, logins are never saved (saved ones can be filled), tabs cannot be moved between private and normal workspaces, and the spelling dictionary cannot be extended. Their downloads are listed and cleared only while the workspace is active; closing it cancels the unfinished ones and forgets all (finished files stay). Essentials run in normal sessions, so they are hidden and refused (`activateTab`, `openSplitView`) while a private workspace is active.

### 3. `WebContentsView` & Windows Quirks
- Native `WebContentsView` surfaces always render **above** HTML. Any overlay (modals, floating `CommandOmnibar`) must call `setOverlayOpen(true)` (detaching views while showing a `captureActivePage()` JPEG backdrop in `.viewport-frame`). Persistent UI such as toasts, Find-in-Page, Downloads, and History drawers must live inside the sidebar or top strip—never over the viewport.
- `setOverlayOpen(true)` ends page fullscreen, then detaches the views. The renderer sends it right after `captureActivePage()`: shortcuts are locked at once, and main keeps the page attached until the screenshot is done (at most 250 ms).
- A link that opens a new tab from an Essential goes to the active workspace when both use the same session, else to the Essential's own workspace with a toast: the login must stay with the page.
- Split View pairs only tabs of the active workspace and Essentials. Whenever a tab leaves a pair (close, move, sleep), use `leaveSplit`, so its partner takes over.
- Keyboard focus is owned by main: it moves to the shell when an overlay or find opens and back to the page when it closes. Tab shortcuts are ignored while an overlay is open.
- Close tabs through `closeTab()`: it lets the page run `beforeunload` first and finishes in `onPageClosed`. Electron blocks such navigations silently unless `will-prevent-unload` is handled.
- A destroyed view has `webContents === undefined`; check views with `isLive()`.
- Bookmarks are not part of `BrowserState`. They have their own channel (`GET_BOOKMARKS` / `BOOKMARKS_CHANGED`) and are sent only when they change.
- Launching Electron from an IDE shell inherits `ELECTRON_RUN_AS_NODE=1`, which makes `electron.exe` act as plain Node and exit immediately. Always launch via `scripts/launch.js` (`npm start`); `relaunch.ts` covers links opened by Windows. Registry commands need `--` before `"%1"`, so an address cannot become a switch.
- For the first 4 s of HTML5 fullscreen the page starts 36 px lower and the shell names the site in that strip (`FULLSCREEN_HINT_HEIGHT` = `.fullscreen-hint` height). Never use an overlay for this: `setOverlayOpen` ends fullscreen.
- When moving or closing tabs during HTML5 fullscreen, always clear `fullscreenTabId`, exit OS fullscreen, and exit DOM fullscreen so fullscreen never gets stuck.

### 4. Hibernation
- Always stamp `lastActiveAt` when a tab is **deactivated** as well as activated.
- Exempt active, Split View, pinned, Essential, audible, and active camera/mic tabs from automatic hibernation.
- A page with text typed into it (`hasUnsavedInput`, reported by the page preload, iframes included) is never put to sleep on its own; sleeping it by hand, changing its session, or quitting asks first. Search boxes do not count. Choose tabs to sleep only through `sleepEligibleTabs`.
- Navigating a sleeping tab to a **new** URL clears its saved navigation history; **reloading** or waking a sleeping tab restores its saved navigation history.

### 5. Keyboard Shortcuts (Turkish Q Layout)
- On Turkish Q keyboards, `\` requires `AltGr` (`Ctrl+Alt`) and `=`/`+` requires `Shift`. Always keep `Alt+S` and `Ctrl+Shift+B` working for sidebar toggle, ignore `AltGr` (`Ctrl+Alt`) combos, and support Shift-tolerant + Numpad zoom keys.
- The physical key `Equal` types `-` on Turkish Q, so decide by `input.key` first and use `input.code` only for Numpad keys. Test shortcuts with real `key` + `code` pairs.
- `Ctrl+K` can be left to pages (`leaveCtrlKToPages`), so `Ctrl+Shift+P` must always open the palette.
- Never intercept web editor shortcuts like `Ctrl+B` or `Ctrl+1..9` while a webpage has focus; guard destructive shortcuts with `isAutoRepeat`.

### 6. Design & Scope Boundaries
- Keep `customTheme.enabled = false` and calm matte surfaces as the default for new workspaces; avoid loud neon clutter.
- Never put a button inside an element with `role="tab"` or `role="button"`: rows and cards hold their main control and their small buttons as siblings.
- Without an own background or card color, Theme Studio raises the glass opacity (`minReadableGlassOpacity`) and strengthens `--muted`, so text keeps AA over any ambient color.
- Keep `src/shared/themeModel.ts` free of DOM references (DOM updates belong in `src/renderer/themeDom.ts`).
- **Explicit non-goal:** Do **not** add a Workspace Quick Note / sticky-note widget (the user explicitly declined it in favor of their own notes app).
