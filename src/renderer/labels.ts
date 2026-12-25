import type { BookmarkImportResult } from '../shared/types';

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
