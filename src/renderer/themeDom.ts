import type { ThemeMode, WorkspaceAppearance } from '../shared/types';
import { computeCustomThemeVars, CUSTOM_CSS_VAR_KEYS } from '../shared/themeModel';

export const SYSTEM_DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

export function systemPrefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(SYSTEM_DARK_MEDIA_QUERY).matches
  );
}

/** Resolves `'system'` against the OS preference into `'dark'` or `'light'`. */
export function resolveThemeMode(
  mode: ThemeMode,
  prefersDark: boolean = systemPrefersDark()
): 'dark' | 'light' {
  return mode === 'system' ? (prefersDark ? 'dark' : 'light') : mode;
}

export function applyWorkspaceAppearanceToRoot(
  appearance: WorkspaceAppearance,
  root: HTMLElement = document.documentElement
): void {
  if (!root || !root.style) return;
  const resolvedMode = resolveThemeMode(appearance.mode);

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
