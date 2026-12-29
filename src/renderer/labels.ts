import { DEFAULT_UI_LANGUAGE, t } from '../shared/i18n';
import type { BookmarkImportResult, PasswordImportResult, UiLanguage } from '../shared/types';

/** Host as people know it (`www.` left out), or the text itself when it is not an address. */
export function hostLabel(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function bookmarkImportText(
  { added, skipped, limitReached }: BookmarkImportResult,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  return limitReached
    ? t(lang, 'labels.bmImportedLimit', { added, skipped })
    : t(lang, 'labels.bmImported', { added, skipped });
}

export function passwordImportText(
  { added, updated, skipped, limitReached }: PasswordImportResult,
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  const base =
    added > 0 && updated > 0
      ? t(lang, 'labels.pwAddedUpdated', { added, updated })
      : added > 0
        ? t(lang, 'labels.pwAdded', { added })
        : updated > 0
          ? t(lang, 'labels.pwUpdated', { updated })
          : t(lang, 'labels.pwNoneAdded');
  if (limitReached) return t(lang, 'labels.pwLimitSuffix', { base, skipped });
  return skipped > 0 ? t(lang, 'labels.pwSkippedSuffix', { base, skipped }) : `${base}.`;
}
