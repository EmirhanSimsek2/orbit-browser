import type { Tab, Workspace } from './types';

export const MIN_SPLIT_RATIO = 0.25;
export const MAX_SPLIT_RATIO = 0.75;

export interface SplitPair {
  left: Tab;
  right: Tab;
  ratio: number;
}

/** The two tabs shown side by side, or null while the active tab is not one of the pair. */
export function resolveActiveSplitPair(
  ws: Pick<Workspace, 'splitTabIds' | 'activeTabId' | 'splitRatio'>,
  tabs: readonly Tab[]
): SplitPair | null {
  if (!ws.splitTabIds || !ws.activeTabId) return null;
  const [leftId, rightId] = ws.splitTabIds;
  if (leftId === rightId || !ws.splitTabIds.includes(ws.activeTabId)) return null;
  const left = tabs.find((t) => t.id === leftId);
  const right = tabs.find((t) => t.id === rightId);
  return left && right ? { left, right, ratio: ws.splitRatio ?? 0.5 } : null;
}
