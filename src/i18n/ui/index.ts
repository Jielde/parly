// The app's own interface, in the user's language.
//
// This is everything that is NOT the two halves of the conversation: first
// launch, key setup, settings, the language list, the logs. (The halves speak
// each reader's language and live in ../strings.ts.)
//
// ── Adding a language, in two steps ─────────────────────────────────────────
//
//   1. Copy `en.ts` to `<code>.ts` (say `it.ts`), rename the export, type it
//      `UiStrings` and translate the values. Keep the keys and the small
//      functions' parameters as they are; TypeScript refuses to build while a
//      key is missing or misspelled.
//
//   2. Add one line to `UI_LANGUAGES` in `registry.ts`:
//        { code: 'it', endonym: 'Italiano', strings: it },
//
// That is all: the selectors on the first screen and in Settings, the saved
// choice and the "follow the phone" default all read that list.
//
// ── Using it ────────────────────────────────────────────────────────────────
//
//   const ui = useUi();                    // strings in the app language
//   ui.pair.start                          // a plain string
//   ui.logs.eyebrow(entries.length)        // a sentence carrying a value
//   uiStrings('ja').picker.title           // strings for one given language
//                                          // (English if it is not shipped)

export type { UiStrings } from './en';
export {
  FALLBACK_UI_LANGUAGE,
  UI_LANGUAGES,
  asAppLanguage,
  findUiLanguage,
  languageNameIn,
  primaryLanguage,
  resolveUiLanguage,
  uiLanguageEndonym,
  uiStrings,
  type AppLanguage,
  type UiLanguageCode,
} from './registry';
export { deviceLocale } from './deviceLocale';
export { formatLongDate, formatMoment } from './formatDate';
export { useUi, useUiLanguage } from './useUi';
