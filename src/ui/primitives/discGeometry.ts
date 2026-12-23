// Disc geometry — the one place that knows how big a speaker's disc is.
//
// Push-to-talk: the disc is the primary control, held for as long as the
// speaker talks, so it is large. Hands-free: nobody holds anything — the disc
// is only the way out — so it steps down and hands its height to the text.
//
// `compact` is the animated position between the two: 0 = push-to-talk,
// 1 = hands-free. `pttSize` is the push-to-talk diameter, which is DISC_SIZE on
// every ordinary phone and only steps down on a half too short to hold the
// full disc and a line of translation at once (see conversation/halfLayout).
// The functions are worklets so the size can be driven on the UI thread, and
// plain functions so the limits can be tested.

/** Visual diameter in push-to-talk. */
export const DISC_SIZE = 108;
/** Smallest the push-to-talk disc is ever drawn, on a very short half. */
export const DISC_SIZE_MIN = 72;
/** Visual diameter in hands-free. Still a comfortable tap. */
export const DISC_SIZE_HF = 60;
/** Clear ring around the disc that belongs to it: layout room and touch area. */
export const SLOT_PAD = 6;
/** Extra touch margin around the slot. */
export const DISC_HIT_SLOP = 6;
/** How far from the disc's centre a finger that is already holding it may
 *  drift, sideways or toward the seam, before the hold is let go. */
const HOLD_REACH = 120;

/** Visual diameter at a point of the transition. */
export function discDiameter(compact: number, pttSize: number): number {
  'worklet';
  return pttSize + (DISC_SIZE_HF - pttSize) * compact;
}

/** Scale applied to the disc's drawing, which is made at DISC_SIZE. */
export function discScale(compact: number, pttSize: number): number {
  'worklet';
  return discDiameter(compact, pttSize) / DISC_SIZE;
}

/** 0 at the full-size disc, 1 at the hands-free size: how far the drawing's
 *  contents have to close up to stay inside the rim. */
export function discShrink(compact: number, pttSize: number): number {
  'worklet';
  return (DISC_SIZE - discDiameter(compact, pttSize)) / (DISC_SIZE - DISC_SIZE_HF);
}

/** Side of the square the disc occupies in layout, which is also its touch
 *  target. Everything the disc draws beyond it (bloom, shadow, active ring) is
 *  decoration that overhangs without taking room or touches. */
export function discSlotSize(compact: number, pttSize: number): number {
  'worklet';
  return discDiameter(compact, pttSize) + SLOT_PAD * 2;
}

/** Press-retention margin for a slot of the given side: once a hold has
 *  started, the finger may roll this far past the touch target before the hold
 *  ends. It tops the target up to HOLD_REACH, so a smaller slot gives a wider
 *  margin and the area a thumb may wander in while talking stays the same. */
export function holdRetention(slotSize: number): number {
  return Math.max(0, HOLD_REACH - (slotSize / 2 + DISC_HIT_SLOP));
}

/** Width free beside the disc, between a side margin and the rim, for a row
 *  `rowHeight` tall laid along the top of the slot. The rim curves away from
 *  the slot's corners, so a short row there has more room than beside the
 *  disc's full width. */
export function roomBesideDisc(
  slotWidth: number,
  diameter: number,
  rowHeight: number,
  sideMargin: number,
): number {
  const radius = diameter / 2;
  // How far the row's lower edge reaches below the top of the rim.
  const depth = Math.min(radius, Math.max(0, rowHeight - SLOT_PAD));
  const halfChord = Math.sqrt(radius * radius - (radius - depth) * (radius - depth));
  return Math.max(0, slotWidth / 2 - halfChord - sideMargin);
}
