import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import { MAX_SHORTCUTS } from '../shared/themeModel';
import type { UiLanguage } from '../shared/types';

export type ShortcutUrlCheck = { ok: true; url: string } | { ok: false; error: string };

/** Checks the address of a new shortcut. Main drops addresses it cannot open, so the form has to say why. */
export function checkShortcutUrl(
  input: string,
  shortcutCount: number,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): ShortcutUrlCheck {
  if (shortcutCount >= MAX_SHORTCUTS) {
    return { ok: false, error: t(lang, 'shortcut.maxLimit', { max: MAX_SHORTCUTS }) };
  }
  const invalidUrl = t(lang, 'shortcut.invalidUrl');
  const text = input.trim();
  if (!text || /[\s\\]/.test(text)) return { ok: false, error: invalidUrl };
  const hasScheme = /^https?:\/\//i.test(text);
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return { ok: false, error: invalidUrl };
  }
  if (!hasScheme) {
    // Without a scheme, "mailto:a@b.com" or "ftp://a.com" would turn into some other https address
    const host = parsed.hostname;
    const isAddress = host.includes('.') || host === 'localhost' || host.startsWith('[');
    if (!isAddress || parsed.username || parsed.password) return { ok: false, error: invalidUrl };
  }
  return { ok: true, url: parsed.toString() };
}
