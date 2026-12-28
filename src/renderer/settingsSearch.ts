const PLAIN: Record<string, string> = { ı: 'i', ş: 's', ğ: 'g', ç: 'c', ö: 'o', ü: 'u', â: 'a', î: 'i', û: 'u' };

/** Lower case without Turkish marks, so "sifre" and "ŞİFRE" both find "Şifre". */
export function foldForSearch(text: string): string {
  return text.toLocaleLowerCase('tr').replace(/[ışğçöüâîû]/g, (c) => PLAIN[c]);
}

/** Every word of the query must appear somewhere in the texts of a setting. An empty query matches everything. */
export function matchesSetting(query: string, texts: ReadonlyArray<string | undefined>): boolean {
  const haystack = foldForSearch(texts.filter(Boolean).join(' '));
  return foldForSearch(query)
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
