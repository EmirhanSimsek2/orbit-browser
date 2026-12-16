# AGENTS.md — Orbit Browser

Guidance for AI coding agents working on **Orbit Browser**.

## Project Overview

Orbit Browser is a customizable desktop browser built with **Electron 45 + React 19 + TypeScript + Vite + esbuild**. It combines:

- **Zen Browser–inspired workspace workflow:** Isolated workspaces (`persist:ws-<id>` containers), Essentials (global top icon tiles), collapsible Tab Folders, Split View (dual panes), smooth Auto-Hide sidebar focus mode, and a centered floating Command Omnibar (`Ctrl+L`, `Ctrl+T` over active pages, `Ctrl+K` / `>` command palette).
- **Ritim design system (`C:\Projects\ritim`):** Calm, eye-friendly matte surfaces by default with 7 light/dark palettes (`youtube`, `forest`, `ocean`, `lavender`, `amber`, `vscode`, `night`), crisp `1px` borders, type-scale tokens (`--fs-xs`..`--fs-xl`), `prefers-reduced-motion`, and an optional per-workspace **Theme Studio** with WCAG AA automatic contrast (`deriveReadableText`) and reusable saved Theme Templates.
- **Zero-data-loss durability:** Workspaces, tabs, folders, themes, and templates must never be silently lost across crashes, power loss, antivirus file locks, or accidental deletion.
- **UI language:** All user-facing UI strings, menus, and toasts are in **Turkish** (`tr`). Code, comments, tests, and documentation may be in English.

---

## Commands

Run all commands from the project root (`C:\Projects\orbit-browser`):

```bash
npm run typecheck   # tsc --noEmit (typechecks both src/ and tests/)
npm test            # Bundles tests/orbit.test.ts and runs node --test
npm run build       # Builds main (esbuild), preload (esbuild), and renderer (Vite)
npm start           # Builds and launches Electron via scripts/launch.js
```

Windows Desktop shortcut helper:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\create-desktop-shortcut.ps1
```

---

## Architecture & Module Map

State has **one owner**: the Electron main process. The React renderer is a pure view over IPC snapshots.

### `src/shared/` (Node-safe — NO DOM APIs except `renderer/themeDom.ts`)
- `ipc.ts` — Single source of truth for all IPC channel names.
- `types.ts` — Persisted (`PersistedTab`, `Workspace`, `TabFolder`, `PersistedState`) vs. runtime/ephemeral (`Tab`, `BrowserState`, `SuggestionItem`, `HistoryItem`, `DownloadItemState`) types and the `OrbitAPI` preload contract.
- `themeModel.ts` — Pure Ritim palette metadata, 40 Lucide icon definitions, 40 emojis, icon color swatches, Theme Studio presets, sanitization, and WCAG AA contrast math.

### `src/main/`
- `index.ts` — App bootstrap, `requestSingleInstanceLock()`, clean Chrome `userAgentFallback`, locked `mainWindow`, `Menu.setApplicationMenu(null)`, Windows `session-end` / `before-quit` flush, and `handleSecure` IPC sender verification.
- `browserController.ts` — Central orchestrator separating persisted state from ephemeral UI state, batching state broadcasts (~16 ms), managing workspaces, tabs, essentials, folders, split view, history, and hibernation.
- `viewManager.ts` — Manages `WebContentsView` instances (never use deprecated `BrowserView` or `<webview>`), dual-pane Split View bounds, focus tracking, hibernation navigation history save/restore, HTML5/OS fullscreen lifecycle (`fullscreenTabId`), load error / crash states, and `captureTabPage()` JPEG snapshots for modal/Omnibar backdrops.
- `storage.ts` — Atomic `fsync` + rename persistence with Windows `EPERM`/`EBUSY` retries, `350ms` debounce + `2000ms` `maxWait`, corrupt-file quarantine (`state.json.corrupt-<ts>`) without clobbering `.bak`, hourly snapshots when dirty, separate tiered retention quotas (critical `before-*`, `manual`, recent hourly, daily), and strict `sanitizeState`.
- `sessionPolicy.ts` — Deny-by-default web permissions persisted to `permissions.json` per workspace, strict `ALLOWED_EXTERNAL_SCHEMES` allowlist for `openExternal` (always prompts with target URL, never remembered), Chromium URL-filtered adblocker with per-site allowlist, and `will-download` tracking.
- `shortcutRouter.ts` — Keyboard shortcut routing with `isAutoRepeat` guard, Turkish Q layout support, and web-editor safety.
- `urlUtils.ts` — URL normalization (Turkish IDN, `host:port`, query strings, `mailto:`/`tel:`) and strict separation between user-typed URLs vs. page-originated URLs (`http:`/`https:` only).
- `historyStore.ts` — Workspace-container-scoped `history.json` with frecency ranking.
- `suggestions.ts` — Main-process `net.fetch` live search suggestions (Google/DuckDuckGo/Bing) merged with open tabs, workspace shortcuts, and history.
- `menuFactory.ts` — Native Electron context menus (page editing + spellcheck suggestions + images/links, tab actions, workspace actions).

### `src/preload/`
- `index.ts` — Narrow `contextBridge.exposeInMainWorld('orbit', ...)` API. Never expose raw `ipcRenderer`.

### `src/renderer/`
- `App.tsx` — Shell layout, Windows top strip, animated `.sidebar-host` Auto-Hide focus mode, Split View divider, `rAF`-throttled `ResizeObserver` viewport bounds sync, live webpage JPEG backdrop for overlays.
- `themeDom.ts` — Applies resolved Ritim palette/custom Theme Studio CSS variables to `:root`.
- `useSuggestions.ts` — Debounced suggestion hook with request sequence guard.
- `styles.css` — Ritim 7-palette light/dark tokens, glass/studio rules, type scale, reduced-motion overrides.
- `components/` — `Sidebar.tsx`, `CommandOmnibar.tsx`, `NewTabPage.tsx`, `WorkspaceModal.tsx`, `BackupSettingsModal.tsx`, `WorkspaceIcon.tsx`.

### `tests/` & `scripts/`
- `tests/orbit.test.ts` — Unit tests for URL security, storage recovery/quotas, sanitization, shortcuts, theme contrast math, history isolation, and suggestions.
- `scripts/launch.js` — Deletes inherited `ELECTRON_RUN_AS_NODE` before spawning Electron (required when launching from Electron-based IDEs).
- `scripts/make-icon.js` — Generates `assets/orbit.ico` and `assets/orbit.png`.
- `scripts/create-desktop-shortcut.ps1` — Creates/updates `Desktop\Orbit Browser.lnk` relative to the project folder.

---

## Non-Negotiable Invariants & Pitfalls

### 1. Electron Security
- Keep `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false` on both `mainWindow` and every `WebContentsView`.
- Keep `mainWindow` locked: block `will-navigate` away from `index.html`, deny `setWindowOpenHandler`, block external `dragover`/`drop` in the renderer, keep the strict CSP in `index.html`, and register every IPC handler through `handleSecure` (normalized case-insensitive `fileURLToPath` check on Windows).
- Page-originated links (`setWindowOpenHandler`, context menu) must **only** allow `http:` / `https:`. Never let web pages load `file://` or `javascript:`.
- Permissions are **deny by default**. `openExternal` must use the `ALLOWED_EXTERNAL_SCHEMES` allowlist, always prompt with the exact target URL, and **never** be remembered.

### 2. Storage & Durability
- Never overwrite `.bak` with a corrupt `state.json`; quarantine bad files as `state.json.corrupt-<timestamp>`.
- Keep ephemeral runtime fields (`loading`, `canGoBack`, `canGoForward`, `audible`, `loadError`, `crashed`) out of `PersistedTab` so transient UI events never trigger disk writes.
- Keep `manual` snapshots and critical safety snapshots (`before-delete-workspace`, `before-restore`, `before-import`) in **separate** retention quotas.
- Always wrap snapshot writes in atomic write + error handling so a disk error can never block startup or lose in-memory state.

### 3. `WebContentsView` & Windows Quirks
- Native `WebContentsView` surfaces always render **above** HTML. Any overlay (modals, floating `CommandOmnibar`) must call `setOverlayOpen(true)` (detaching views while showing a `captureActivePage()` JPEG backdrop in `.viewport-frame`). Persistent UI such as toasts, Find-in-Page, Downloads, and History drawers must live inside the sidebar or top strip—never over the viewport.
- Launching Electron from an IDE shell inherits `ELECTRON_RUN_AS_NODE=1`, which makes `electron.exe` act as plain Node and exit immediately. Always launch via `scripts/launch.js` (`npm start`).
- When moving or closing tabs during HTML5 fullscreen, always clear `fullscreenTabId`, exit OS fullscreen, and exit DOM fullscreen so fullscreen never gets stuck.

### 4. Hibernation
- Always stamp `lastActiveAt` when a tab is **deactivated** as well as activated.
- Exempt active, Split View, pinned, Essential, audible, and active camera/mic tabs from automatic hibernation.
- Navigating a sleeping tab to a **new** URL clears its saved navigation history; **reloading** or waking a sleeping tab restores its saved navigation history.

### 5. Keyboard Shortcuts (Turkish Q Layout)
- On Turkish Q keyboards, `\` requires `AltGr` (`Ctrl+Alt`) and `=`/`+` requires `Shift`. Always keep `Alt+S` and `Ctrl+Shift+B` working for sidebar toggle, ignore `AltGr` (`Ctrl+Alt`) combos, and support Shift-tolerant + Numpad zoom keys.
- Never intercept web editor shortcuts like `Ctrl+B` or `Ctrl+1..9` while a webpage has focus; guard destructive shortcuts with `isAutoRepeat`.

### 6. Design & Scope Boundaries
- Keep `customTheme.enabled = false` and calm matte surfaces as the default for new workspaces; avoid loud neon clutter.
- Keep `src/shared/themeModel.ts` free of DOM references (DOM updates belong in `src/renderer/themeDom.ts`).
- **Explicit non-goal:** Do **not** add a Workspace Quick Note / sticky-note widget (the user explicitly declined it in favor of their own notes app).

---

## Verification Checklist

Before completing any task, run and verify all three checks pass cleanly:

1. `npm run typecheck` — 0 errors (covers both `src/` and `tests/`).
2. `npm test` — all unit tests pass; add tests to `tests/orbit.test.ts` when changing storage, URL handling, shortcuts, theme math, history, or suggestions.
3. `npm run build` — main, preload, and renderer bundles build cleanly.
