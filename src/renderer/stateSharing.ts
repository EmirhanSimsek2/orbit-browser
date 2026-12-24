import type { BrowserState } from '../shared/types';

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return (
    ka.length === kb.length &&
    ka.every((k) => k in b && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

function shareList<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const byId = new Map(prev.map((item) => [item.id, item]));
  const merged = next.map((item) => {
    const old = byId.get(item.id);
    return old && sameValue(old, item) ? old : item;
  });
  return merged.length === prev.length && merged.every((item, i) => item === prev[i]) ? prev : merged;
}

/**
 * Every broadcast crosses IPC as a fresh copy. Reusing the unchanged parts of the previous snapshot is what lets
 * React.memo skip tab rows and the sidebar.
 */
export function shareState(prev: BrowserState | null, next: BrowserState): BrowserState {
  if (!prev) return next;
  return {
    ...next,
    workspaces: shareList(prev.workspaces, next.workspaces),
    folders: shareList(prev.folders, next.folders),
    tabs: shareList(prev.tabs, next.tabs),
    themeTemplates: shareList(prev.themeTemplates, next.themeTemplates),
    downloads: shareList(prev.downloads, next.downloads),
    passwordOffers: shareList(prev.passwordOffers, next.passwordOffers),
    settings: sameValue(prev.settings, next.settings) ? prev.settings : next.settings,
  };
}
