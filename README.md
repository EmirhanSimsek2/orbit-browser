# Orbit Browser

A customizable desktop browser for Windows, built with Electron, React and TypeScript. It is organized around workspaces: each one can have its own isolated session, theme and tabs. The visual style comes from [Ritim](https://github.com/EmirhanSimsek2/ritim), my study and habit tracker.

> **Early version (v0.1.0):** This is a personal project. It has had no independent security audit, and it has no installer or automatic updates. Read [SECURITY.md](SECURITY.md) before using it for important accounts or passwords.
>
> The interface is in Turkish.

![Orbit main window: workspaces, folders and tabs in the sidebar, the open page on the right](docs/images/main.png)

| Split view | Command palette | Theme Studio |
| :---: | :---: | :---: |
| ![Two pages side by side](docs/images/split-view.png) | ![Command palette](docs/images/command-palette.png) | ![Workspace theme settings](docs/images/theme-studio.png) |

## Features

- **Isolated workspaces and site permissions:** Each workspace can run in its own Electron session (`persist:ws-<id>`). Camera, microphone, location and notification access is denied by default and approved per site and workspace.
- **Theme Studio:** 7 balanced palettes (light, dark, system), an optional 2D ambient light pad, frosted glass and grain settings, guaranteed WCAG AA contrast, and theme templates you can save by name.
- **Storage that protects against data loss:** Atomic saves (`maxWait` plus retries on Windows `EPERM`/`EBUSY` errors), quarantine for corrupt files (`.corrupt-<timestamp>`), hourly automatic backups, tiered retention (24 most recent + 14 daily + protected pre-delete backups), and JSON export and import.
- **Everyday browsing tools:** Find in page (`Ctrl+F`), per-site zoom, a downloads panel, full-screen HTML5 video, error, crash and sleep screens, a full editing context menu with spell check, and drag-and-drop tab ordering.
- **Lower memory use:** Inactive tabs can be put to sleep without losing their history.
- **Ad blocker:** Uses Chromium URL filters and can be controlled per site.
- **Saved passwords:** Logins are encrypted with your Windows account (`safeStorage` / DPAPI). They are filled only on the site they were saved for, and only when you click. Copying a password requires Windows verification first.

## Getting started

You need Windows (developed on Windows 11), [Node.js](https://nodejs.org) 22.12 or newer, and Git.

```bash
git clone https://github.com/EmirhanSimsek2/orbit-browser.git
cd orbit-browser
npm ci
npm start
```

`npm start` builds and opens the app. Electron is also downloaded the first time.

## Development and tests

```bash
npm run typecheck
npm test
npm run build
```

Architecture and rules: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Privacy

- Tabs, history, settings and passwords stay on your computer, under `%APPDATA%\orbit-browser`.
- Searches typed in the address bar are sent to the selected search engine (Google, DuckDuckGo or Bing) to get suggestions. Web addresses and local file paths are not sent. Private workspaces never request suggestions, and you can turn the feature off in settings.
- When the ad blocker is on, filter lists are downloaded from the internet.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+T` | New tab |
| `Ctrl+W` | Close the active tab |
| `Ctrl+Shift+T` | Reopen the last closed tab |
| `Ctrl+L` | Floating omnibar (address, history, live suggestions) |
| `Ctrl+K` or `Ctrl+Shift+P` | Command palette (or type `>` in the omnibar) |
| `Ctrl+F` | Find in page |
| `Alt+S` or `Ctrl+Shift+B` | Collapse or expand the sidebar |
| `Alt+1`..`Alt+9` | Switch workspace (`Ctrl+1`..`Ctrl+9` when the browser UI has focus) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab in visual order |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Zoom in / zoom out / reset |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `F12` | Developer tools |

## License

[MIT](LICENSE)
