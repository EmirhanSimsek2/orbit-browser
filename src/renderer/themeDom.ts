import type { WorkspaceAppearance } from '../shared/types';
import { computeCustomThemeVars, CUSTOM_CSS_VAR_KEYS } from '../shared/themeModel';

export function applyWorkspaceAppearanceToRoot(
  appearance: WorkspaceAppearance,
  root: HTMLElement = document.documentElement
): void {
  if (!root || !root.style) return;
  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolvedMode =
    appearance.mode === 'system' ? (prefersDark ? 'dark' : 'light') : appearance.mode;

  root.dataset.palette = appearance.palette;
  root.dataset.theme = resolvedMode;
  root.dataset.style = 'glass';

  const vars = appearance.customTheme.enabled
    ? computeCustomThemeVars(appearance.customTheme)
    : {};

  for (const key of CUSTOM_CSS_VAR_KEYS) {
    const next = vars[key];
    if (next === undefined) {
      if (root.style.getPropertyValue(key)) root.style.removeProperty(key);
    } else if (root.style.getPropertyValue(key) !== next) {
      root.style.setProperty(key, next);
    }
  }

  if (appearance.customTheme.enabled) {
    root.dataset.customTheme = '1';
  } else {
    delete root.dataset.customTheme;
  }
}
