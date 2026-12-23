import { LANGUAGES } from '../../../app/languages';
import { languageNameIn, uiStrings } from '../../../i18n/ui/registry';
import { buildPickerList, type PickerListInput } from '../languageList';

function listIn(uiCode: string, overrides: Partial<PickerListInput> = {}) {
  const strings = uiStrings(uiCode);
  return buildPickerList({
    languages: LANGUAGES,
    nameOf: code => languageNameIn(strings, code),
    suggestedCodes: [],
    filter: '',
    locale: uiCode,
    ...overrides,
  });
}

const codes = (rows: ReadonlyArray<{ language: { code: string } }>) =>
  rows.map(r => r.language.code);

describe('buildPickerList', () => {
  it('offers every language once, named in the reader’s language', () => {
    const { all } = listIn('fr');
    expect(all).toHaveLength(LANGUAGES.length);
    expect(all.find(r => r.language.code === 'ja')?.label).toBe('Japonais');
    expect(all.find(r => r.language.code === 'de')?.label).toBe('Allemand');
  });

  it('sorts by that name, so the order follows the reader’s alphabet', () => {
    expect(codes(listIn('fr').all).slice(0, 3)).toEqual(['de', 'en', 'ar']);
    expect(codes(listIn('en').all).slice(0, 3)).toEqual(['ar', 'bn', 'zh']);
  });

  it('falls back to the English name for a language the interface cannot name', () => {
    const { all } = listIn('en', {
      languages: [...LANGUAGES, { code: 'xx', name: 'Klingon', endonym: 'tlhIngan', emoji: '🌐' }],
    });
    expect(all.find(r => r.language.code === 'xx')?.label).toBe('Klingon');
  });

  it('never offers the other speaker’s language', () => {
    const { all, suggested } = listIn('fr', { excludeCode: 'ja', suggestedCodes: ['ja', 'fr'] });
    expect(codes(all)).not.toContain('ja');
    expect(codes(suggested)).toEqual(['fr']);
  });

  it('pins the suggestions in the order asked, without repeats or unknown codes', () => {
    const { suggested, all } = listIn('fr', { suggestedCodes: ['ja', 'fr', '', 'ja', 'zz', 'fr'] });
    expect(codes(suggested)).toEqual(['ja', 'fr']);
    // …and they stay in the full list, where someone scanning A-Z expects them.
    expect(codes(all)).toContain('ja');
    expect(codes(all)).toContain('fr');
  });

  it('finds a language by its name in the reader’s language', () => {
    expect(codes(listIn('fr', { filter: 'japonais' }).all)).toEqual(['ja']);
    expect(codes(listIn('fr', { filter: 'allem' }).all)).toEqual(['de']);
    expect(codes(listIn('ja', { filter: 'フランス' }).all)).toEqual(['fr']);
  });

  it('still finds it by its own name, its English name or its code', () => {
    expect(codes(listIn('fr', { filter: '日本' }).all)).toEqual(['ja']);
    expect(codes(listIn('fr', { filter: 'Japanese' }).all)).toEqual(['ja']);
    expect(codes(listIn('fr', { filter: 'JA' }).all)).toContain('ja');
  });

  it('ignores accents and case in a search', () => {
    expect(codes(listIn('fr', { filter: 'francais' }).all)).toEqual(['fr']);
    expect(codes(listIn('en', { filter: 'ESPANOL' }).all)).toEqual(['es']);
    expect(codes(listIn('fr', { filter: 'neerl' }).all)).toEqual(['nl']);
  });

  it('drops the shortcuts while searching, and says so with two empty lists', () => {
    const found = listIn('fr', { filter: 'jap', suggestedCodes: ['fr', 'ja'] });
    expect(found.suggested).toEqual([]);
    const nothing = listIn('fr', { filter: 'qqq', suggestedCodes: ['fr'] });
    expect(nothing.suggested).toEqual([]);
    expect(nothing.all).toEqual([]);
  });
});
