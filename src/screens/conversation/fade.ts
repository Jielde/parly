// How deep the history's dissolve is at each end of a half's text area.
//
// At rest a band is exactly as tall as the scroll content's padding, so it
// covers no text. Once text has scrolled out past an end, that band deepens by
// the amount hidden — up to about one line of the largest type — so a line on
// its way out dissolves across its whole height instead of being sliced
// through the middle by a band shorter than itself.
//
// Worklets: the scroll handler runs these on the UI thread.

/** How much content is scrolled out past the START of the viewport. Clamped to
 *  what can actually be scrolled, so a stale offset (the viewport grew and the
 *  content now fits) reads as zero rather than leaving a fade over resting text. */
export function hiddenAbove(offsetY: number, contentHeight: number, viewportHeight: number): number {
  'worklet';
  const maxOffset = Math.max(0, contentHeight - viewportHeight);
  return Math.min(Math.max(0, offsetY), maxOffset);
}

/** How much content is still out of view past the END of the viewport. */
export function hiddenBelow(offsetY: number, contentHeight: number, viewportHeight: number): number {
  'worklet';
  const maxOffset = Math.max(0, contentHeight - viewportHeight);
  return maxOffset - hiddenAbove(offsetY, contentHeight, viewportHeight);
}

/** Band height: `rest` with nothing hidden, growing 1:1 with what is hidden up
 *  to `full` — and never more than a third of the viewport, so two bands can
 *  not swallow a short text area between them. */
export function fadeBand(rest: number, hidden: number, full: number, viewportHeight: number): number {
  'worklet';
  const ceiling = Math.max(rest, Math.min(full, viewportHeight / 3));
  return Math.min(ceiling, rest + Math.max(0, hidden));
}
