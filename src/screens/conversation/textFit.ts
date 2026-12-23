// How much room a text takes, estimated without measuring it.
//
// A half has room for about five lines of hero type, and the two scripts the
// app is used with most differ by a factor of two: a Japanese, Chinese or
// Korean character is about as wide as two Latin ones. Counting characters
// alone therefore lets a Japanese text grow twice as tall as a French one
// before anything reacts. Everything here counts in "reading units" instead:
// one Latin character = one unit, one wide character = two.

import { font } from '../../ui/theme';

/** Width of one reading unit in the sans reading face, in em. About 26 Latin
 *  characters (or 13 Japanese ones) fill a 300 pt column at 24 pt. */
const UNIT_EM = 0.48;

/** Most reading units of a turn in progress shown in its live bubble: about
 *  four lines of the bubble's small type in either script. */
export const LIVE_TAIL_UNITS = 140;

/** True for a UTF-16 code unit drawn full-width: Hangul, kana, CJK
 *  ideographs, full-width forms. */
export function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  );
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Reading units of one UTF-16 code unit. A surrogate pair (rare ideographs,
 *  emoji) is one wide character: its first half carries both units. */
function unitsOf(code: number): number {
  if (isLowSurrogate(code)) return 0;
  return isHighSurrogate(code) || isWide(code) ? 2 : 1;
}

/** Length of `text` in reading units. */
export function readingUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) units += unitsOf(text.charCodeAt(i));
  return units;
}

/** Keep the END of a growing live transcript visible — the head is old news.
 *  The cut is by reading units, so the bubble is about as tall in Japanese as
 *  in French, and never through the middle of a surrogate pair. */
export function tailByUnits(text: string, maxUnits: number): string {
  if (readingUnits(text) <= maxUnits) return text;
  let units = 0;
  let start = text.length;
  while (start > 0) {
    const paired =
      start > 1 &&
      isLowSurrogate(text.charCodeAt(start - 1)) &&
      isHighSurrogate(text.charCodeAt(start - 2));
    const size = paired ? 2 : 1;
    const cost = paired ? 2 : unitsOf(text.charCodeAt(start - 1));
    if (units + cost > maxUnits) break;
    units += cost;
    start -= size;
  }
  return `…${text.slice(start)}`;
}

/** Lines `text` takes in a column `columnWidth` wide at `fontSize` (already
 *  multiplied by the system font scale). An estimate: word wrap can only add
 *  to it. */
export function estimatedLines(text: string, columnWidth: number, fontSize: number): number {
  const perLine = Math.max(1, Math.floor(columnWidth / (fontSize * UNIT_EM)));
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    lines += Math.max(1, Math.ceil(readingUnits(paragraph) / perLine));
  }
  return lines;
}

export type HeroStep = 'hero' | 'compact';

/**
 * The newest translation is set in hero type while it fits the room the feed
 * has, and steps down once it no longer does — a text taller than its window
 * is read by scrolling either way, and the smaller step shows more of it at a
 * time. `roomHeight` is the feed's height clear of its resting fade bands. A
 * half that has not been measured yet keeps hero type.
 */
export function heroStepFor(
  text: string,
  columnWidth: number,
  roomHeight: number,
  fontScale: number,
): HeroStep {
  if (columnWidth <= 0 || roomHeight <= 0) return 'hero';
  const hero = font.displayHero;
  const height =
    estimatedLines(text, columnWidth, hero.fontSize * fontScale) * hero.lineHeight * fontScale;
  return height <= roomHeight ? 'hero' : 'compact';
}
