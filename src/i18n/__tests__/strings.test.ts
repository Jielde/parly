import { noticeText, stringsFor, type SurfaceStrings } from '../strings';
import { LANGUAGES } from '../../app/languages';

const en = stringsFor('en');
const codes = LANGUAGES.map(l => l.code);

/** Every sentence of a table, notices included, as [key, text]. */
function sentences(t: SurfaceStrings): [string, string][] {
  const { notices, ...chrome } = t;
  return [
    ...Object.entries(chrome),
    ...Object.entries(notices).map(([k, v]): [string, string] => [`notices.${k}`, v]),
  ];
}

describe('conversation strings', () => {
  it('covers every language of the picker', () => {
    for (const code of codes.filter(c => c !== 'en')) {
      // Falling back to English would return the very same object.
      expect(stringsFor(code)).not.toBe(en);
    }
  });

  it.each(codes)('%s has every string the English table has, and none empty', (code) => {
    const t = stringsFor(code);
    expect(sentences(t).map(([k]) => k).sort()).toEqual(sentences(en).map(([k]) => k).sort());
    for (const [key, text] of sentences(t)) {
      expect(`${key}: ${text.trim()}`).not.toBe(`${key}: `);
    }
  });

  it.each(codes)('%s names the language in both "no voice" sentences', (code) => {
    const { notices } = stringsFor(code);
    expect(notices.noVoice).toContain('{lang}');
    expect(notices.noVoiceOwner).toContain('{lang}');
    const shown = noticeText(code, { key: 'noVoiceOwner', kind: 'info', lang: 'ja-JP' });
    expect(shown).toContain('日本語');
    expect(shown).not.toContain('{lang}');
  });

  it.each(codes.filter(c => c !== 'en'))(
    '%s has its own hands-free wording, not the push-to-talk sentence again',
    (code) => {
      const { notices } = stringsFor(code);
      expect(notices.connectionDroppedHf).not.toBe(notices.connectionDropped);
      expect(notices.genericHf).not.toBe(notices.generic);
      expect(notices.didntCatchHf).not.toBe(notices.didntCatch);
      // Translated, not left in English.
      expect(notices.connectionDroppedHf).not.toBe(en.notices.connectionDroppedHf);
      expect(notices.ownerAttention).not.toBe(en.notices.ownerAttention);
      expect(notices.noApiAccess).not.toBe(en.notices.noApiAccess);
    },
  );

  it('calls the round control one thing', () => {
    // "Disc" was the designer's word; the sentences say "button".
    expect(en.tapToExit).toMatch(/button/);
    expect(en.notices.didntCatch).toMatch(/button/);
    expect(stringsFor('fr').tapToExit).toMatch(/bouton/);
    expect(stringsFor('fr').notices.didntCatch).toMatch(/bouton/);
    expect(stringsFor('ja').tapToExit).toMatch(/ボタン/);
    expect(stringsFor('ja').tapToExit).not.toMatch(/ディスク/);
  });

  it('does not tell anyone to hold anything in hands-free', () => {
    expect(en.notices.connectionDroppedHf).not.toMatch(/hold/i);
    expect(en.notices.genericHf).not.toMatch(/hold/i);
    expect(en.notices.didntCatchHf).not.toMatch(/hold/i);
    const fr = stringsFor('fr').notices;
    expect(fr.connectionDroppedHf).not.toMatch(/maintenez/i);
    expect(fr.genericHf).not.toMatch(/maintenez/i);
    expect(fr.didntCatchHf).not.toMatch(/maintenez/i);
  });

  it('never sends the guest to settings', () => {
    expect(en.notices.ownerAttention).not.toMatch(/settings/i);
    expect(stringsFor('fr').notices.ownerAttention).not.toMatch(/réglages/i);
    expect(stringsFor('ja').notices.ownerAttention).not.toMatch(/設定/);
  });
});
