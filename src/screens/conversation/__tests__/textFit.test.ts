import {
  LIVE_TAIL_UNITS,
  estimatedLines,
  heroStepFor,
  isWide,
  readingUnits,
  tailByUnits,
} from '../textFit';

describe('readingUnits', () => {
  it('counts a Latin character as one and a CJK character as two', () => {
    expect(readingUnits('bonjour')).toBe(7);
    expect(readingUnits('こんにちは')).toBe(10);
    expect(readingUnits('안녕')).toBe(4);
    expect(readingUnits('漢字 ok')).toBe(7);
  });

  it('counts a surrogate pair once, as a wide character', () => {
    expect('𠮷'.length).toBe(2);
    expect(readingUnits('𠮷')).toBe(2);
  });

  it('leaves other scripts at one unit per character', () => {
    expect(isWide('é'.charCodeAt(0))).toBe(false);
    expect(isWide('ก'.charCodeAt(0))).toBe(false);
    expect(isWide('ア'.charCodeAt(0))).toBe(true);
    expect(isWide('。'.charCodeAt(0))).toBe(true);
  });
});

describe('tailByUnits', () => {
  it('returns a short text untouched', () => {
    expect(tailByUnits('hello', LIVE_TAIL_UNITS)).toBe('hello');
  });

  it('keeps the end of a long Latin text', () => {
    const text = 'a'.repeat(200) + 'END';
    const tail = tailByUnits(text, 140);
    expect(tail.startsWith('…')).toBe(true);
    expect(tail.endsWith('END')).toBe(true);
    expect(tail.length).toBe(141);
  });

  it('keeps half as many characters of a Japanese text', () => {
    const tail = tailByUnits('あ'.repeat(200), 140);
    expect(tail).toBe(`…${'あ'.repeat(70)}`);
  });

  it('never cuts through a surrogate pair', () => {
    const tail = tailByUnits('𠮷'.repeat(10), 5);
    expect(tail).toBe('…𠮷𠮷');
  });
});

describe('estimatedLines', () => {
  it('needs about twice the lines for Japanese at the same length', () => {
    const latin = estimatedLines('a'.repeat(130), 300, 24);
    const japanese = estimatedLines('あ'.repeat(130), 300, 24);
    expect(latin).toBe(5);
    expect(japanese).toBe(10);
  });

  it('counts every paragraph, even an empty one', () => {
    expect(estimatedLines('a\n\nb', 300, 24)).toBe(3);
  });
});

describe('heroStepFor', () => {
  // Five hero lines of room, as on a push-to-talk half.
  const ROOM = 5 * 32;

  it('keeps hero type while the text fits', () => {
    expect(heroStepFor('a'.repeat(120), 300, ROOM, 1)).toBe('hero');
    expect(heroStepFor('あ'.repeat(60), 300, ROOM, 1)).toBe('hero');
  });

  it('steps down once the text is taller than its room', () => {
    expect(heroStepFor('a'.repeat(200), 300, ROOM, 1)).toBe('compact');
    expect(heroStepFor('あ'.repeat(100), 300, ROOM, 1)).toBe('compact');
  });

  it('steps down earlier with a larger system font', () => {
    expect(heroStepFor('a'.repeat(110), 300, ROOM, 1)).toBe('hero');
    expect(heroStepFor('a'.repeat(110), 300, ROOM, 1.5)).toBe('compact');
  });

  it('keeps hero type on a half that has not been measured', () => {
    expect(heroStepFor('a'.repeat(2000), 0, 0, 1)).toBe('hero');
  });
});
