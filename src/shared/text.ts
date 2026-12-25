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
