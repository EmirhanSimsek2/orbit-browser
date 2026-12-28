import type { BookmarkImportResult, PasswordImportResult } from '../shared/types';

/** Host as people know it (`www.` left out), or the text itself when it is not an address. */
export function hostLabel(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function bookmarkImportText({ added, skipped, limitReached }: BookmarkImportResult): string {
  return limitReached
    ? `${added} yer imi içe aktarıldı, ${skipped} atlandı (maksimum yer imi sınırına ulaşıldı).`
    : `${added} yer imi içe aktarıldı (${skipped} atlandı).`;
}

export function passwordImportText({ added, updated, skipped, limitReached }: PasswordImportResult): string {
  const base =
    added > 0 && updated > 0
      ? `${added} şifre eklendi, ${updated} güncellendi`
      : added > 0
        ? `${added} şifre içe aktarıldı`
        : updated > 0
          ? `${updated} kayıtlı şifre güncellendi`
          : 'Yeni şifre eklenmedi';
  if (limitReached) return `${base}, ${skipped} atlandı (maksimum şifre sınırına ulaşıldı).`;
  return skipped > 0 ? `${base} (${skipped} atlandı).` : `${base}.`;
}
