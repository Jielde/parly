import {
  foldForCompare,
  joinUtterance,
  sameUtterance,
  spokenWeight,
} from '../utteranceText';

describe('sameUtterance', () => {
  it('ignores what a final tidies: case, punctuation and Latin accents', () => {
    expect(sameUtterance('buenos dias que tal', 'Buenos días, ¿qué tal?')).toBe(true);
    expect(sameUtterance('ca va tres bien', 'Ça va très bien !')).toBe(true);
    expect(sameUtterance('Τι κανεις', 'Τι κάνεις;')).toBe(true);
    expect(sameUtterance('все еще здесь', 'Всё ещё здесь.')).toBe(true);
  });

  it('tells an added or dropped word apart', () => {
    expect(sameUtterance('Buenos días', 'Buenos días a todos')).toBe(false);
  });

  it('keeps the voicing marks that make a different kana', () => {
    expect(sameUtterance('かき', 'がき')).toBe(false);
    expect(sameUtterance('はは', 'ぱぱ')).toBe(false);
    expect(sameUtterance('ハハ', 'パパ')).toBe(false);
    expect(sameUtterance('かきをたべました', 'がきをたべました')).toBe(false);
  });

  it('treats a kana the same whether or not it arrived precomposed', () => {
    expect(sameUtterance('が', 'が')).toBe(true);
  });

  it('keeps Hangul whole, however it was normalised', () => {
    expect(sameUtterance('가다', '까다')).toBe(false);
    expect(sameUtterance('한국어', '한국어'.normalize('NFD'))).toBe(true);
    expect(foldForCompare('안녕하세요.')).toBe('안녕하세요');
  });

  it('keeps the vowel signs of scripts where a mark is the vowel', () => {
    expect(sameUtterance('की', 'कु')).toBe(false);
    expect(sameUtterance('กิน', 'กัน')).toBe(false);
    expect(foldForCompare('नमस्ते।')).toBe('नमस्ते');
  });

  it('does not read the Cyrillic short i as an accented i', () => {
    expect(sameUtterance('мой', 'мои')).toBe(false);
  });

  it('ignores spacing and punctuation inside unspaced writing', () => {
    expect(sameUtterance('はい そうです', 'はい、そうです。')).toBe(true);
    expect(sameUtterance('你好 我是', '你好，我是。')).toBe(true);
    // …but not between words that are spaced.
    expect(sameUtterance('to get her', 'together')).toBe(false);
    expect(sameUtterance('안녕 하세요', '안녕하세요')).toBe(false);
  });
});

describe('joinUtterance', () => {
  it('returns the other side when one is empty', () => {
    expect(joinUtterance('', 'hola')).toBe('hola');
    expect(joinUtterance('hola', '')).toBe('hola');
  });

  it('spaces words that are written with spaces', () => {
    expect(joinUtterance('Buenos días,', 'quería preguntarte')).toBe(
      'Buenos días, quería preguntarte',
    );
    expect(joinUtterance('안녕하세요.', '저는')).toBe('안녕하세요. 저는');
    expect(joinUtterance('Привет,', 'как дела')).toBe('Привет, как дела');
  });

  it('adds nothing between Japanese or Chinese segments', () => {
    expect(joinUtterance('明日は東京に', '行きます')).toBe('明日は東京に行きます');
    expect(joinUtterance('はい。', 'そうです')).toBe('はい。そうです');
    expect(joinUtterance('我明天', '去北京')).toBe('我明天去北京');
    expect(joinUtterance('カタカナ', 'です')).toBe('カタカナです');
  });

  it('adds nothing where either side of the seam is unspaced', () => {
    expect(joinUtterance('OK', 'そうです')).toBe('OKそうです');
    expect(joinUtterance('私は', 'iPhoneを')).toBe('私はiPhoneを');
  });
});

describe('spokenWeight', () => {
  it('is the plain length for alphabets', () => {
    expect(spokenWeight('Yes.')).toBe(4);
    expect(spokenWeight('Sí.')).toBe(3);
    expect(spokenWeight('Да.')).toBe(3);
    expect(spokenWeight('')).toBe(0);
  });

  it('counts a kana, a Han character or a Hangul block double', () => {
    expect(spokenWeight('はい')).toBe(4);
    expect(spokenWeight('はい。')).toBe(5);
    expect(spokenWeight('是的')).toBe(4);
    expect(spokenWeight('안녕')).toBe(4);
    expect(spokenWeight('カ')).toBe(2);
  });

  it('leaves one stray syllable under the bar of four', () => {
    expect(spokenWeight('あ')).toBeLessThan(4);
    expect(spokenWeight('え？')).toBeLessThan(4);
    expect(spokenWeight('好。')).toBeLessThan(4);
  });
});
