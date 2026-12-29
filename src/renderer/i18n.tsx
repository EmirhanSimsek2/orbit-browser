import React, { createContext, useContext, useEffect, useMemo } from 'react';
import {
  DEFAULT_UI_LANGUAGE,
  intlLang,
  localeTag,
  t as translate,
  type MessageKey,
} from '../shared/i18n';
import type { UiLanguage } from '../shared/types';

export interface I18nContextValue {
  lang: UiLanguage;
  locale: 'en-US' | 'tr-TR';
  intl: 'en' | 'tr';
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
}

function createI18nValue(lang: UiLanguage): I18nContextValue {
  return {
    lang,
    locale: localeTag(lang),
    intl: intlLang(lang),
    t: (key, params) => translate(lang, key, params),
  };
}

const I18nContext = createContext<I18nContextValue>(createI18nValue(DEFAULT_UI_LANGUAGE));

export const I18nProvider: React.FC<{ lang: UiLanguage; children: React.ReactNode }> = ({
  lang,
  children,
}) => {
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo(() => createI18nValue(lang), [lang]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
