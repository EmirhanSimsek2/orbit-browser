/** One emoji can be a chain of many code units (skin tones, families, flags), so length alone would cut it. */
const MAX_ICON_LENGTH = 8;
const MAX_SINGLE_ICON_LENGTH = 32;

/** Workspace icon typed by the user: whole characters only, up to 8 code units or one longer emoji. */
export function trimIcon(text: string): string {
  let icon = '';
  for (const { segment } of new Intl.Segmenter('tr', { granularity: 'grapheme' }).segment(text.trim())) {
    if (icon ? icon.length + segment.length > MAX_ICON_LENGTH : segment.length > MAX_SINGLE_ICON_LENGTH) break;
    icon += segment;
  }
  return icon;
}

const PLAIN: Record<string, string> = { ı: 'i', ş: 's', ğ: 'g', ç: 'c', ö: 'o', ü: 'u', â: 'a', î: 'i', û: 'u' };

/** Lower case without Turkish marks, so "instagram" finds "Instagram" and "sifre" finds "Şifre". */
export function foldForSearch(text: string): string {
  return text.normalize('NFC').toLocaleLowerCase('tr').replace(/[ışğçöüâîû]/g, (c) => PLAIN[c]);
}

/** Every word of the query must appear somewhere in the texts. An empty query matches everything. */
export function matchesSearch(query: string, texts: ReadonlyArray<string | undefined>): boolean {
  const words = foldForSearch(query).trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = foldForSearch(texts.filter(Boolean).join(' '));
  return words.every((word) => haystack.includes(word));
}
