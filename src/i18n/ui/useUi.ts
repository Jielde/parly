import { useSettingsStore } from '../../store/settingsStore';
import { deviceLocale } from './deviceLocale';
import type { UiStrings } from './en';
import { resolveUiLanguage, uiStrings, type UiLanguageCode } from './registry';

/** The language the interface is in right now. Re-renders on a new choice. */
export function useUiLanguage(): UiLanguageCode {
  const choice = useSettingsStore(s => s.appLanguage);
  return resolveUiLanguage(choice, deviceLocale());
}

/** The interface strings, in the app language: `const ui = useUi()` and then
 *  `ui.settings.title`, `ui.logs.eyebrow(12)`. */
export function useUi(): UiStrings {
  return uiStrings(useUiLanguage());
}
