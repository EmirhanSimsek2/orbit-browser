import { MAX_SHORTCUTS } from '../shared/themeModel';

export type ShortcutUrlCheck = { ok: true; url: string } | { ok: false; error: string };

const INVALID_URL = 'Geçerli bir web adresi yazın (ör. notion.so).';

/** Checks the address of a new shortcut. Main drops addresses it cannot open, so the form has to say why. */
export function checkShortcutUrl(input: string, shortcutCount: number): ShortcutUrlCheck {
  if (shortcutCount >= MAX_SHORTCUTS) {
    return { ok: false, error: `En fazla ${MAX_SHORTCUTS} kısayol eklenebilir. Önce birini kaldırın.` };
  }
  const text = input.trim();
  if (!text || /[\s\\]/.test(text)) return { ok: false, error: INVALID_URL };
  const hasScheme = /^https?:\/\//i.test(text);
  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return { ok: false, error: INVALID_URL };
  }
  if (!hasScheme) {
    // Without a scheme, "mailto:a@b.com" or "ftp://a.com" would turn into some other https address
    const host = parsed.hostname;
    const isAddress = host.includes('.') || host === 'localhost' || host.startsWith('[');
    if (!isAddress || parsed.username || parsed.password) return { ok: false, error: INVALID_URL };
  }
  return { ok: true, url: parsed.toString() };
}
