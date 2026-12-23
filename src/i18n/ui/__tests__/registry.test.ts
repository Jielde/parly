import { LANGUAGES } from '../../../app/languages';
import { en } from '../en';
import {
  UI_LANGUAGES,
  asAppLanguage,
  findUiLanguage,
  languageNameIn,
  primaryLanguage,
  resolveUiLanguage,
  uiStrings,
} from '../registry';

describe('primaryLanguage', () => {
  it('reads the language out of whatever the platform calls a locale', () => {
    expect(primaryLanguage('fr_FR')).toBe('fr');
    expect(primaryLanguage('fr-CA')).toBe('fr');
    expect(primaryLanguage('ja_JP_#Jpan')).toBe('ja');
    expect(primaryLanguage(' DE ')).toBe('de');
    expect(primaryLanguage('')).toBe('');
  });

  it("translates Android's withdrawn codes to the ones the app uses", () => {
    expect(primaryLanguage('iw_IL')).toBe('he');
    expect(primaryLanguage('in_ID')).toBe('id');
    expect(primaryLanguage('nb_NO')).toBe('no');
  });
});

describe('resolveUiLanguage', () => {
  it('lets an explicit choice win over the phone', () => {
    expect(resolveUiLanguage('ja', 'fr_FR')).toBe('ja');
    expect(resolveUiLanguage('en', 'fr_FR')).toBe('en');
  });

  it('follows the phone when its language is shipped', () => {
    expect(resolveUiLanguage('system', 'fr_FR')).toBe('fr');
    expect(resolveUiLanguage('system', 'es-419')).toBe('es');
    expect(resolveUiLanguage('system', 'de_AT')).toBe('de');
  });

  it('falls back to English for a phone in any other language, or a silent one', () => {
    expect(resolveUiLanguage('system', 'ko_KR')).toBe('en');
    expect(resolveUiLanguage('system', '')).toBe('en');
  });
});

describe('asAppLanguage', () => {
  it('accepts the shipped codes and "system", and nothing else', () => {
    expect(asAppLanguage('system')).toBe('system');
    for (const l of UI_LANGUAGES) expect(asAppLanguage(l.code)).toBe(l.code);
    expect(asAppLanguage('ko')).toBeUndefined();
    expect(asAppLanguage('')).toBeUndefined();
  });
});

describe('uiStrings', () => {
  it('answers the language asked for, by code or by locale', () => {
    expect(uiStrings('fr').pair.start).toBe('Commencer');
    expect(uiStrings('ja-JP').picker.title).toBe('言語を選択');
    expect(findUiLanguage('ja-JP')).toBe('ja');
  });

  it('answers English for a language that is not shipped', () => {
    expect(uiStrings('ko')).toBe(en);
    expect(uiStrings('')).toBe(en);
    expect(findUiLanguage('ko')).toBeUndefined();
  });

  it('puts the value where each language wants it', () => {
    expect(uiStrings('en').logs.eyebrow(3)).toContain('3 entries');
    expect(uiStrings('fr').logs.eyebrow(3)).toContain('3 entrées');
    expect(uiStrings('ja').picker.choose('日本語')).toBe('日本語を選択');
    expect(uiStrings('de').picker.choose('Deutsch')).toBe('Deutsch wählen');
  });
});

describe('every shipped language', () => {
  it('names every language the conversation offers', () => {
    for (const ui of UI_LANGUAGES) {
      for (const language of LANGUAGES) {
        expect(languageNameIn(ui.strings, language.code)).toBeTruthy();
      }
    }
    expect(languageNameIn(en, 'xx')).toBeUndefined();
  });

  it('calls itself by the name its registry entry shows', () => {
    for (const ui of UI_LANGUAGES) {
      expect(languageNameIn(ui.strings, ui.code)).toBe(
        LANGUAGES.find(l => l.code === ui.code)?.endonym,
      );
    }
  });

  it('leaves no string empty', () => {
    // Functions drop out of the JSON; the plain strings are what is checked.
    for (const ui of UI_LANGUAGES) {
      expect(JSON.stringify(ui.strings)).not.toMatch(/":"\s*"/);
    }
  });
});
