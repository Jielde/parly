// Where a half's thread rests, and when its reader counts as away from it.
//
// A thread normally rests on its last line. The exception is a translation
// that is still the newest thing in it: that one is read from its FIRST line,
// so the thread follows the streaming text only until that line reaches the
// top of the window, then holds — the rest arrives below, where the bottom
// fade and the jump control say there is more.
//
// Worklets: the scroll handler runs these on the UI thread.

/** The reader is somewhere else in the thread. */
export const READER_AWAY = 0;
/** The reader is where the thread rests. */
export const READER_LIVE = 1;
/** The reader went to the very end although the thread rests higher up (on
 *  the first line of a long translation): they want the end from now on. */
export const READER_END = 2;
export type ReaderPosition = typeof READER_AWAY | typeof READER_LIVE | typeof READER_END;

/**
 * Scroll offset at which the thread rests. `anchorY` is the top of the
 * translation being read, in content coordinates, or null when the thread
 * simply follows its end. `clearance` is the room kept above that first line
 * so the top fade does not dim it.
 */
export function liveOffset(
  contentHeight: number,
  viewportHeight: number,
  anchorY: number | null,
  clearance: number,
): number {
  'worklet';
  const end = Math.max(0, contentHeight - viewportHeight);
  if (anchorY === null) return end;
  return Math.min(end, Math.max(0, anchorY - clearance));
}

/** Where the reader is, given where the thread rests (`target`). `slack` is
 *  how far from a place still counts as being there. */
export function readerPosition(
  offsetY: number,
  contentHeight: number,
  viewportHeight: number,
  target: number,
  slack: number,
): ReaderPosition {
  'worklet';
  if (Math.abs(offsetY - target) <= slack) return READER_LIVE;
  const end = Math.max(0, contentHeight - viewportHeight);
  return end - offsetY <= slack ? READER_END : READER_AWAY;
}

/** How long to wait before bringing a reader who wandered off back to a turn
 *  that has just started: until they have left the thread alone for `idleMs`. */
export function reattachIn(now: number, lastTouchAt: number, idleMs: number): number {
  return Math.max(0, lastTouchAt + idleMs - now);
}
