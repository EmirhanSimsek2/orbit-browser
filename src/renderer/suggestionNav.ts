import type { SuggestionItem } from '../shared/types';

/**
 * Moves an id-based selection. With `allowNone`, "nothing selected" (null = the typed text) is one stop of the
 * cycle: up from the first item and down from the last both return to it.
 */
export function moveSelection(
  ids: string[],
  current: string | null,
  dir: 1 | -1,
  allowNone: boolean
): string | null {
  if (ids.length === 0) return null;
  const from = current === null ? -1 : ids.indexOf(current);
  if (from === -1) return dir === 1 ? ids[0] : ids[ids.length - 1];
  const next = from + dir;
  if (next < 0) return allowNone ? null : ids[ids.length - 1];
  if (next >= ids.length) return allowNone ? null : ids[0];
  return ids[next];
}

/** Text that Tab puts into the field: the selected suggestion, else the first one, else null. */
export function completionText(items: SuggestionItem[], selectedId: string | null): string | null {
  const item = items.find((i) => i.id === selectedId) ?? items[0];
  return item ? item.url || item.query || item.title : null;
}
