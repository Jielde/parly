import { I18nManager } from 'react-native';

/**
 * The phone's locale, as the platform spells it ('fr_FR' on Android), or ''
 * when it will not say.
 *
 * React Native already carries this in the constants of its own I18nManager
 * module, so no dependency is needed for it. The Intl answer is the second
 * opinion for a build where that constant is missing. Either way the value is
 * read once per JavaScript runtime. React Native computes that constant once
 * too, so a phone language changed while Parly stays in memory is followed
 * from the next cold start, not at once; an explicit choice in the app is
 * always immediate.
 */
export function readDeviceLocale(): string {
  try {
    const fromPlatform = I18nManager.getConstants().localeIdentifier;
    if (fromPlatform) return fromPlatform;
    return new Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return '';
  }
}

let cached: string | null = null;

export function deviceLocale(): string {
  if (cached === null) cached = readDeviceLocale();
  return cached;
}
