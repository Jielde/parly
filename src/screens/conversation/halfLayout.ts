// How one half's height is shared out.
//
// The disc and the edge row are pinned and the translation feed takes what is
// left, so the feed is the one thing that can be squeezed to nothing. This
// module decides, from sizes that do NOT depend on what has been said (the
// half, its edge row, the system font scale), what gives way first so that it
// is not: on a half too short for one line of hero type, the push-to-talk
// disc steps down from DISC_SIZE toward DISC_SIZE_MIN until that line fits.
//
// On an 800 pt phone that never happens: the disc keeps its full size.
// The heights below mirror SpeakerHalf's styles, which import them from here.

import { font, space } from '../../ui/theme';
import {
  DISC_SIZE,
  DISC_SIZE_MIN,
  SLOT_PAD,
} from '../../ui/primitives/discGeometry';

/** Height of the history's dissolve at an end with nothing scrolled out past
 *  it, and of the scroll content's padding at that end. */
export const FADE_REST_PX = 18;
/** Clearance between the seam and the feed: the seam control and its
 *  first-use label reach this far into each half. */
export const SEAM_CLEARANCE = space.lg;
/** Gap between the top half's chip row and its disc slot. */
export const STATUS_ROW_GAP = space.xxs;
/** Least height of the row that carries the stage microcopy. */
export const STATUS_ROW_MIN = 22;
/** How far the chrome of a half (language chip, network pill, the settings
 *  link, the stage word) follows the system font size. These are labels, not
 *  reading matter, and they share one row or the corner beside the disc: past
 *  this they would push each other off the screen. The conversation itself
 *  scales freely. */
export const CHROME_MAX_FONT_SCALE = 1.3;
/** The language chip's vertical padding, both sides, plus its hairline. */
const CHIP_CHROME = 11;

/** The feed's floor: one line of hero type, clear between both resting bands. */
export function feedFloor(fontScale: number): number {
  return font.displayHero.lineHeight * fontScale + FADE_REST_PX * 2;
}

/** Height of the row above the disc when it is part of the column (the top
 *  half, where it holds the language chip). Zero where the microcopy is laid
 *  over the disc's slot instead. */
export function statusRowHeight(fontScale: number): number {
  const chip = font.caption.lineHeight * fontScale + CHIP_CHROME;
  return Math.max(STATUS_ROW_MIN, chip) + STATUS_ROW_GAP;
}

/** Height left for the feed with the given disc. */
export function feedHeight(halfHeight: number, fixedHeight: number, discSize: number): number {
  const slot = discSize + SLOT_PAD * 2;
  return halfHeight - fixedHeight - slot - SEAM_CLEARANCE;
}

export interface HalfPlan {
  /** Push-to-talk diameter of the disc. */
  readonly pttDiscSize: number;
}

/**
 * `fixedHeight` is everything in the half that is neither disc, seam
 * clearance nor feed: the edge row (with its safe-area padding) and, where it is in the
 * column, the status row. A half that has not been measured yet (height 0)
 * gets the defaults.
 */
export function planHalf(halfHeight: number, fixedHeight: number, fontScale: number): HalfPlan {
  if (halfHeight <= 0) return { pttDiscSize: DISC_SIZE };

  // The disc's size is settled for push-to-talk alone, so it does not change
  // with what is on screen or with the mode.
  const shortBy = feedFloor(fontScale) - feedHeight(halfHeight, fixedHeight, DISC_SIZE);
  return { pttDiscSize: Math.max(DISC_SIZE_MIN, Math.floor(DISC_SIZE - Math.max(0, shortBy))) };
}
