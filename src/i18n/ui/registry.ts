// The app-language registry and the pure functions over it. Nothing here
// touches React, React Native or the settings store, so the store can import
// it (to validate a saved choice) without a cycle, and Jest can run it bare.

import { de } from './de';
import { en, type UiStrings } from './en';
import { es } from './es';
import { fr } from './fr';
import { ja } from './ja';

interface UiLanguage {
  /** BCP-47 primary subtag, lower case. */
  readonly code: string;
  /** The language's name in its own script: the only name its reader is
   *  sure to recognise while the app is still in the wrong language. */
  readonly endonym: string;
  /** A flag shown beside the name in selectors. A flag is a country, not a
   *  language, so it only ever accompanies the endonym and never replaces it. */
  readonly flag: string;
  readonly strings: UiStrings;
}

/** Every language the interface ships in, in the order selectors show them. */
export const UI_LANGUAGES = [
  { code: 'en', endonym: 'English', flag: '🇬🇧', strings: en },
  { code: 'fr', endonym: 'Français', flag: '🇫🇷', strings: fr },
  { code: 'ja', endonym: '日本語', flag: '🇯🇵', strings: ja },
  { code: 'es', endonym: 'Español', flag: '🇪🇸', strings: es },
  { code: 'de', endonym: 'Deutsch', flag: '🇩🇪', strings: de },
] as const satisfies readonly UiLanguage[];

export type UiLanguageCode = (typeof UI_LANGUAGES)[number]['code'];

/** What the user chose: one of the shipped languages, or "follow the phone". */
export type AppLanguage = UiLanguageCode | 'system';

export const FALLBACK_UI_LANGUAGE: UiLanguageCode = 'en';

// Android still reports three languages under codes ISO withdrawn decades
// ago, and Norwegian under its two written standards.
const LEGACY_CODES = new Map([
  ['iw', 'he'],
  ['in', 'id'],
  ['nb', 'no'],
  ['nn', 'no'],
]);

/** The language part of a locale tag, however the platform spelled it:
 *  'fr_FR', 'fr-CA', 'ja_JP_#Jpan' and 'FR' all answer their two letters. */
export function primaryLanguage(locale: string): string {
  const primary = locale.trim().split(/[-_]/)[0].toLowerCase();
  return LEGACY_CODES.get(primary) ?? primary;
}

/** The shipped language for a locale or language code, if there is one. */
export function findUiLanguage(locale: string): UiLanguageCode | undefined {
  const primary = primaryLanguage(locale);
  return UI_LANGUAGES.find(l => l.code === primary)?.code;
}

/** A stored or typed value as a choice, if it is one this build offers. */
export function asAppLanguage(value: string): AppLanguage | undefined {
  if (value === 'system') return 'system';
  return UI_LANGUAGES.find(l => l.code === value)?.code;
}

/**
 * The language the interface is actually shown in. An explicit choice wins;
 * 'system' follows the phone when its language is shipped, and falls back to
 * English when it is not (or when the phone would not say).
 */
export function resolveUiLanguage(choice: AppLanguage, deviceLocale: string): UiLanguageCode {
  if (choice !== 'system') return choice;
  return findUiLanguage(deviceLocale) ?? FALLBACK_UI_LANGUAGE;
}

/** The strings for one language code ('ja', 'fr-CA', …). English for any
 *  language the interface does not ship in, the empty string included. */
export function uiStrings(code: string): UiStrings {
  const primary = primaryLanguage(code);
  return (UI_LANGUAGES.find(l => l.code === primary) ?? UI_LANGUAGES[0]).strings;
}

/** A shipped language's name for itself. */
export function uiLanguageEndonym(code: UiLanguageCode): string {
  return UI_LANGUAGES.find(l => l.code === code)?.endonym ?? code;
}

/** What `strings` calls the conversation language `code`, when it has a name
 *  for it. The caller keeps its own fallback (the English name). */
export function languageNameIn(strings: UiStrings, code: string): string | undefined {
  return Object.entries(strings.languageNames).find(([c]) => c === code)?.[1];
}
