import type { KeyboardEvent } from 'react';

/** Index that a key moves to in a tab list, or null when the key does not move. */
export function nextTabIndex(key: string, current: number, count: number): number | null {
  if (count === 0 || current < 0) return null;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return (current + 1) % count;
    case 'ArrowUp':
    case 'ArrowLeft':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/**
 * `onKeyDown` of a `role="tablist"`: arrow keys, Home and End move between its tabs, so the list needs only one
 * Tab stop. `activate` also opens the tab, which fits tabs that only switch a panel.
 */
export function handleTabListKeys(e: KeyboardEvent<HTMLElement>, activate = false): void {
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
  const current = tabs.indexOf(e.target as HTMLElement);
  if (current === -1) return; // another control inside the list
  let next = nextTabIndex(e.key, current, tabs.length);
  if (e.key === 'Delete' && tabs[current].getAttribute('aria-keyshortcuts') === 'Delete') {
    next = tabs[current + 1] ? current + 1 : current - 1; // that row closes itself; keep the focus in the list
  }
  if (next === null || !tabs[next]) return;
  e.preventDefault();
  tabs[next].focus();
  if (activate) tabs[next].click();
}
