import { DEFAULT_UI_LANGUAGE, t } from './i18n';
import type { MediaGrant, UiLanguage } from './types';

const KINDS: Array<[MediaGrant['kind'], 'media.camera' | 'media.microphone' | 'media.screen']> = [
  ['camera', 'media.camera'],
  ['microphone', 'media.microphone'],
  ['screen', 'media.screen'],
];

/** "Camera", "Camera and Microphone", "Camera, Microphone and Screen" (localized). */
export function describeMediaGrants(
  grants: readonly MediaGrant[],
  lang: UiLanguage = DEFAULT_UI_LANGUAGE
): string {
  const names = KINDS.filter(([kind]) => grants.some((g) => g.kind === kind)).map(([, key]) => t(lang, key));
  const conj = t(lang, 'media.conjunction');
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} ${conj} ${names[names.length - 1]}` : (names[0] ?? '');
}
