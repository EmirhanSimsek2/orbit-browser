import { t } from '../shared/i18n';
import type { PersistedBrowserState } from '../shared/types';
import { createId } from './storage';

/**
 * "Yeni sekme ile başla": the active workspace opens on an empty tab. Every saved tab stays in the sidebar,
 * asleep, and an empty tab that is already there is used again, so they do not pile up.
 */
export function withStartupPage(state: PersistedBrowserState, now = Date.now()): PersistedBrowserState {
  if (state.settings.startupMode !== 'new-tab') return state;
  const ws = state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? state.workspaces[0];
  if (!ws) return state;
  const blank = state.tabs.find((t) => t.workspaceId === ws.id && !t.url && !t.essential);
  const tab = blank ?? {
    id: createId('tab'),
    workspaceId: ws.id,
    title: t(state.settings.language, 'common.newTab'),
    url: '',
    pinned: false,
    essential: false,
    folderId: null,
    muted: false,
    lastActiveAt: now,
  };
  return {
    ...state,
    workspaces: state.workspaces.map((w) => (w.id === ws.id ? { ...w, activeTabId: tab.id } : w)),
    tabs: blank ? state.tabs : [...state.tabs, tab],
  };
}
