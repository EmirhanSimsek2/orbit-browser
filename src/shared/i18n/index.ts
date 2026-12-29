import type { UiLanguage } from '../types';
import { EN_MESSAGES, type MessageKey } from './en';
import { TR_MESSAGES } from './tr';

export type { MessageKey };
export type MessageCatalog = Record<MessageKey, string>;

export const DEFAULT_UI_LANGUAGE: UiLanguage = 'en';

export const UI_LANGUAGES: readonly { id: UiLanguage; nativeLabel: string }[] = [
  { id: 'en', nativeLabel: 'English' },
  { id: 'tr', nativeLabel: 'Türkçe' },
];

const CATALOGS: Record<UiLanguage, MessageCatalog> = {
  en: EN_MESSAGES,
  tr: TR_MESSAGES,
};

export function isUiLanguage(value: unknown): value is UiLanguage {
  return value === 'en' || value === 'tr';
}

export function resolveUiLanguage(value: unknown): UiLanguage {
  return isUiLanguage(value) ? value : DEFAULT_UI_LANGUAGE;
}

/** BCP 47 locale tag for Intl date/time/number formatting. */
export function localeTag(lang: UiLanguage): 'en-US' | 'tr-TR' {
  return lang === 'tr' ? 'tr-TR' : 'en-US';
}

/** Short BCP 47 language code for Intl.DisplayNames, localeCompare, and case conversions. */
export function intlLang(lang: UiLanguage): 'en' | 'tr' {
  return lang === 'tr' ? 'tr' : 'en';
}

export function t(
  lang: UiLanguage,
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  const template = CATALOGS[lang]?.[key] ?? EN_MESSAGES[key];
  if (!params) return template;
  return template.replace(
    /\{(\w+)(?::([^|{}]+)\|([^{}]+))?\}/g,
    (match, name: string, singular?: string, plural?: string) => {
      if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
      const value = params[name];
      if (singular !== undefined && plural !== undefined) {
        return Number(value) === 1 ? singular : plural;
      }
      return String(value);
    }
  );
}

export { EN_MESSAGES, TR_MESSAGES };
