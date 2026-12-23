// utteranceText — the three questions the orchestrator asks of a transcript
// as a string: is this the same sentence, how do two pieces of it join, and
// is there enough of it to act on.
//
// They live apart from the state machine because each one was written with
// Spanish and English in view and was quietly wrong for Japanese: comparing
// folded away the voicing marks that tell が from か, joining put an ASCII
// space in the middle of a sentence that has none, and "enough" was counted
// in UTF-16 units, where 「はい。」 is three and "Yes." is four.
//
// Character ranges are spelled out rather than written as \p{Script=…}: the
// ranges are what textLangId already uses, and a property escape the device's
// regex engine does not know is a syntax error at load, not a failed match.

/** Letters whose combining marks are diacritics — decoration on a base letter
 *  that a transcriber may add or drop between a partial and its final. */
const DIACRITIC_BASE = 'A-Za-z\\u00c0-\\u024f\\u1e00-\\u1eff\\u0370-\\u03ff\\u0400-\\u04ff';
const MARKED_LETTER_RE = new RegExp(`([${DIACRITIC_BASE}])(\\p{M}+)`, 'gu');
/** The breve. On a Cyrillic letter it is not an accent: й is not и. */
const BREVE = '̆';

/** Han, kana, the CJK punctuation block and the full-width forms — writing
 *  that puts no space between words. Hangul is absent on purpose: Korean
 *  spaces its words. */
const UNSPACED = '\\u3000-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uff00-\\uffef';
const UNSPACED_RE = new RegExp(`[${UNSPACED}]`, 'u');
const SPACE_AFTER_UNSPACED_RE = new RegExp(`([${UNSPACED}]) `, 'gu');
const SPACE_BEFORE_UNSPACED_RE = new RegExp(` ([${UNSPACED}])`, 'gu');

function isCyrillic(ch: string): boolean {
  return ch >= 'Ѐ' && ch <= 'ӿ';
}

/** One character that is a syllable or a word on its own: kana, Han, a Hangul
 *  syllable block. Punctuation from those blocks is not. */
function isDense(ch: string): boolean {
  return (
    (ch >= 'ぁ' && ch <= 'ゖ') ||
    (ch >= 'ァ' && ch <= 'ヺ') ||
    (ch >= '㐀' && ch <= '䶿') ||
    (ch >= '一' && ch <= '鿿') ||
    (ch >= '가' && ch <= '힣')
  );
}

/**
 * A transcript reduced to its words: case, punctuation and diacritics gone.
 *
 * "Diacritics" is the careful part. NFD turns every mark into a combining
 * character, and stripping all of them is right for días/dias and wrong almost
 * everywhere else: it removes the dakuten that separates が from か, every
 * Devanagari and Thai vowel sign, and takes Hangul apart into jamo. So marks
 * come off only after a Latin, Greek or Cyrillic letter, and the text is
 * recomposed before anything else looks at it.
 */
export function foldForCompare(s: string): string {
  return s
    .normalize('NFD')
    .replace(MARKED_LETTER_RE, (_match, base: string, marks: string) =>
      isCyrillic(base) && marks.includes(BREVE) ? base + BREVE : base,
    )
    .normalize('NFC')
    .toLowerCase()
    // Marks are kept: outside the scripts above they are part of the letter.
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    // Where words are not spaced, a space (or the comma it replaced) is not a
    // word boundary, and a final that drops it has not changed the sentence.
    .replace(SPACE_AFTER_UNSPACED_RE, '$1')
    .replace(SPACE_BEFORE_UNSPACED_RE, '$1')
    .trim();
}

/**
 * Two transcripts are the same utterance if they carry the same words in the
 * same order. Punctuation, capitalisation and accents are exactly what the
 * server's final tends to tidy up, and none of them change the translation —
 * refusing to adopt over a comma would throw away the whole point. An added
 * or dropped word is a different sentence, and does not match.
 */
export function sameUtterance(a: string, b: string): boolean {
  return foldForCompare(a) === foldForCompare(b);
}

/** Stitch a segment an early flush closed onto the words spoken after it.
 *  Either side may be empty, which is the common case both ways. The space
 *  between them is a convention of the script, not of the seam: Japanese and
 *  Chinese have none, and one there reads as a break in the sentence. */
export function joinUtterance(head: string, tail: string): string {
  if (head.length === 0) return tail;
  if (tail.length === 0) return head;
  const unspaced =
    UNSPACED_RE.test(head.charAt(head.length - 1)) || UNSPACED_RE.test(tail.charAt(0));
  return unspaced ? `${head}${tail}` : `${head} ${tail}`;
}

/**
 * How much was said, in units a length threshold can be compared against
 * across scripts: a kana, a Han character or a Hangul block counts double.
 * It is a floor on the truth — each is a syllable or a whole word, where a
 * Latin letter is a fraction of one — and it makes 「はい」 weigh what "Yes."
 * does without letting a single stray kana through.
 */
export function spokenWeight(text: string): number {
  let weight = 0;
  for (let i = 0; i < text.length; i++) {
    weight += isDense(text.charAt(i)) ? 2 : 1;
  }
  return weight;
}
