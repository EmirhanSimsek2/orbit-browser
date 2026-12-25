import type { Input } from 'electron';

export interface ShortcutHandlers {
  newTab: () => void;
  closeActiveTab: () => void;
  reopenClosedTab: () => void;
  focusAddress: () => void;
  openCommandPalette: () => void;
  openFind: () => void;
  openHistory: () => void;
  openDownloads: () => void;
  openBookmarks: () => void;
  toggleBookmark: () => void;
  newEphemeralWorkspace: () => void;
  reloadActiveTab: (ignoreCache?: boolean) => void;
  printPage: () => void;
  toggleSidebar: () => void;
  switchWorkspaceByIndex: (idx: number) => void;
  cycleTab: (dir: 1 | -1) => void;
  goBack: () => void;
  goForward: () => void;
  zoom: (action: 'in' | 'out' | 'reset') => void;
  toggleDevTools: () => void;
}

/**
 * Routes browser keyboard shortcuts with full Turkish Q & US keyboard compatibility:
 * - Never steals Ctrl+B (Bold) from web editors (Google Docs, Notion, Gmail)
 * - Sidebar toggle works on Turkish Q via Alt+S or Ctrl+Shift+B (plus Ctrl+\ on US layouts)
 * - Zoom in/out accepts Shift (Turkish Q needs Shift for '+' and '=') and Numpad keys
 * - Ignores held-key repeats on destructive/toggle actions
 */
export function routeKeyboardInput(
  input: Input,
  source: 'shell' | 'page',
  handlers: ShortcutHandlers,
  options: { leaveCtrlKToPages?: boolean } = {}
): boolean {
  if (input.type !== 'keyDown') return false;

  const ctrl = input.control || input.meta;
  const key = input.key.toLowerCase();
  const code = input.code || '';
  const repeat = Boolean(input.isAutoRepeat);

  // Page Zoom: works with or without Shift (essential on Turkish Q where '+'/'=' use Shift).
  // Match the typed character, never the physical Equal/Minus code: on Turkish Q the Equal key
  // types '-' and the Minus key types '*'.
  if (ctrl && !input.alt) {
    if (key === '+' || key === '=' || code === 'NumpadAdd') {
      handlers.zoom('in');
      return true;
    }
    if (key === '-' || key === '_' || code === 'NumpadSubtract') {
      handlers.zoom('out');
      return true;
    }
    if (!input.shift && (key === '0' || code === 'Digit0' || code === 'Numpad0')) {
      if (!repeat) handlers.zoom('reset');
      return true;
    }
  }

  // Ctrl + single key (no Shift, no Alt)
  if (ctrl && !input.shift && !input.alt) {
    if (key === 't') {
      if (!repeat) handlers.newTab();
      return true;
    }
    if (key === 'w') {
      if (!repeat) handlers.closeActiveTab();
      return true;
    }
    if (key === 'l') {
      if (!repeat) handlers.focusAddress();
      return true;
    }
    if (key === 'k' && !(source === 'page' && options.leaveCtrlKToPages)) {
      if (!repeat) handlers.openCommandPalette();
      return true;
    }
    if (key === 'f') {
      if (!repeat) handlers.openFind();
      return true;
    }
    if (key === 'r') {
      if (!repeat) handlers.reloadActiveTab(false);
      return true;
    }
    if (key === 'p') {
      if (!repeat) handlers.printPage();
      return true;
    }
    if (key === 'h') {
      if (!repeat) handlers.openHistory();
      return true;
    }
    if (key === 'j') {
      if (!repeat) handlers.openDownloads();
      return true;
    }
    if (key === 'd') {
      if (!repeat) handlers.toggleBookmark();
      return true;
    }
    if (key === 'f5') {
      if (!repeat) handlers.reloadActiveTab(true);
      return true;
    }
    if (key === '\\') {
      if (!repeat) handlers.toggleSidebar();
      return true;
    }
    if (key === 'tab') {
      handlers.cycleTab(1);
      return true;
    }
    if (source === 'shell' && key >= '1' && key <= '9') {
      if (!repeat) handlers.switchWorkspaceByIndex(Number(key) - 1);
      return true;
    }
  }

  // Ctrl + Shift (no Alt)
  if (ctrl && input.shift && !input.alt) {
    if (key === 'b') {
      if (!repeat) handlers.toggleSidebar();
      return true;
    }
    if (key === 't') {
      if (!repeat) handlers.reopenClosedTab();
      return true;
    }
    if (key === 'tab') {
      handlers.cycleTab(-1);
      return true;
    }
    if (key === 'i') {
      if (!repeat) handlers.toggleDevTools();
      return true;
    }
    if (key === 'n') {
      if (!repeat) handlers.newEphemeralWorkspace();
      return true;
    }
    if (key === 'p') {
      if (!repeat) handlers.openCommandPalette();
      return true;
    }
    if (key === 'o') {
      if (!repeat) handlers.openBookmarks();
      return true;
    }
    if (key === 'r') {
      if (!repeat) handlers.reloadActiveTab(true);
      return true;
    }
  }

  // Alt shortcuts (Turkish Q & US friendly, never clash with AltGr since ctrl is false)
  if (input.alt && !ctrl && !input.shift) {
    if (key === 's') {
      if (!repeat) handlers.toggleSidebar();
      return true;
    }
    if (key === 'arrowleft') {
      if (!repeat) handlers.goBack();
      return true;
    }
    if (key === 'arrowright') {
      if (!repeat) handlers.goForward();
      return true;
    }
    if (key >= '1' && key <= '9') {
      if (!repeat) handlers.switchWorkspaceByIndex(Number(key) - 1);
      return true;
    }
  }

  if (!ctrl && !input.alt && !input.shift) {
    if (key === 'f5') {
      if (!repeat) handlers.reloadActiveTab(false);
      return true;
    }
    if (key === 'f12') {
      if (!repeat) handlers.toggleDevTools();
      return true;
    }
  }

  return false;
}
