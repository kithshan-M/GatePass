import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { en, type MessageKey, type Messages } from './en';
import { si } from './si';
import { ta } from './ta';

/**
 * The web app in English, Sinhala and Tamil.
 *
 * Messages are flat keys ("login.title") in one catalog per language; English
 * is the source and the fallback. `{name}` placeholders are filled from
 * values; counted messages have ".one" and ".other" forms, picked by the
 * language's plural rules.
 *
 * The language is, in order: one picked on this page, the account's saved
 * choice, one picked earlier in this browser, the browser's own languages,
 * then English.
 */
export const LOCALES = ['en', 'si', 'ta'] as const;
export type Locale = (typeof LOCALES)[number];

/** Each language in its own script, for the picker. */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', si: 'සිංහල', ta: 'தமிழ்' };

export const CATALOGS: Record<Locale, Messages> = { en, si, ta };

/**
 * For dates and numbers. English keeps the browser's own conventions (as
 * before); Sinhala and Tamil use Sri Lankan ones.
 */
const INTL_LOCALE: Record<Locale, string | undefined> = {
  en: undefined,
  si: 'si-LK',
  ta: 'ta-LK',
};

const STORAGE_KEY = 'gp_lang';
const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && (LOCALES as readonly string[]).includes(value);

function storedLocale(): Locale | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isLocale(value) ? value : null;
  } catch {
    return null;
  }
}

function browserLocale(): Locale | null {
  const languages = typeof navigator === 'undefined' ? [] : (navigator.languages ?? []);
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return null;
}

type Values = Record<string, string | number>;

export function translate(locale: Locale, key: MessageKey, values?: Values): string {
  const template = CATALOGS[locale][key] || en[key];
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? String(values[name]) : match,
  );
}

/** Keys that have ".one" and ".other" forms, without the suffix. */
type CountedKey = {
  [K in MessageKey]: K extends `${infer Base}.one` ? Base : never;
}[MessageKey];

export interface I18n {
  locale: Locale;
  /** For Intl formatters: undefined means the browser's default. */
  intlLocale: string | undefined;
  t(key: MessageKey, values?: Values): string;
  /** A counted message: `{count}` is filled in, formatted for the language. */
  tn(key: CountedKey, count: number, values?: Values): string;
  /** A message with React elements in its placeholders (links, bold text). */
  rich(key: MessageKey, values: Record<string, ReactNode>): ReactNode;
  setLocale(locale: Locale): void;
}

function makeI18n(locale: Locale, setLocale: (locale: Locale) => void): I18n {
  const intlLocale = INTL_LOCALE[locale];
  const plurals = new Intl.PluralRules(intlLocale ?? 'en');
  const numbers = new Intl.NumberFormat(intlLocale);
  return {
    locale,
    intlLocale,
    setLocale,
    t: (key, values) => translate(locale, key, values),
    tn: (key, count, values) =>
      translate(
        locale,
        `${key}.${plurals.select(count) === 'one' ? 'one' : 'other'}` as MessageKey,
        { ...values, count: numbers.format(count) },
      ),
    rich: (key, values) => {
      const template = translate(locale, key);
      return template.split(/(\{\w+\})/).map((part, i) => {
        const name = /^\{(\w+)\}$/.exec(part)?.[1];
        return <Fragment key={i}>{name && name in values ? values[name] : part}</Fragment>;
      });
    },
  };
}

/** English, for code outside React and for components rendered without a provider (tests). */
export const defaultI18n: I18n = makeI18n('en', () => undefined);
const I18nContext = createContext<I18n>(defaultI18n);

export function I18nProvider({ children }: { children: ReactNode }) {
  const { state } = useAuth();
  const [picked, setPicked] = useState<Locale | null>(null);
  const [initial] = useState<Locale>(() => storedLocale() ?? browserLocale() ?? 'en');
  const accountLocale = state.status === 'authenticated' ? state.user.locale : null;
  const locale = picked ?? (isLocale(accountLocale) ? accountLocale : null) ?? initial;
  const signedIn = state.status === 'authenticated';

  const setLocale = useCallback(
    (next: Locale) => {
      setPicked(next);
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Not remembered in this browser; the account still is.
      }
      // Follows them to other devices. A failure only means it isn't saved there.
      if (signedIn) {
        void api('/auth/me', { method: 'PATCH', body: { locale: next } }).catch(() => undefined);
      }
    },
    [signedIn],
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo(() => makeI18n(locale, setLocale), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useT(): I18n {
  return useContext(I18nContext);
}

/** The language picker, in each language's own script. */
export function LanguagePicker() {
  const { locale, setLocale, t } = useT();
  return (
    <select
      className="language-picker"
      aria-label={t('nav.language')}
      value={locale}
      onChange={(e) => {
        if (isLocale(e.target.value)) setLocale(e.target.value);
      }}
    >
      {LOCALES.map((l) => (
        <option key={l} value={l} lang={l}>
          {LOCALE_NAMES[l]}
        </option>
      ))}
    </select>
  );
}
