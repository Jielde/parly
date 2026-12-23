import type { UiStrings } from '../../i18n/ui/en';
import type { KeyStatus } from '../../store/settingsStore';

// The settings page's own small decisions: where the Mistral account sits,
// what a closed row says about its setting, when typed names are worth
// saving, and how far to scroll so that what just opened can be seen. Kept
// out of the component so each of them can be read, and tested, on its own.

/**
 * Whether the Mistral account takes the top of the page. Only a key that
 * needs attention does; a healthy one is a single row further down. Asked
 * once, when the page opens, so the section does not jump away from under a
 * finger the moment a check succeeds.
 */
export function accountStartsFirst(keyStatus: KeyStatus): boolean {
  return keyStatus !== 'valid';
}

/**
 * Whether the account row shows its panel: when the owner opened it, and
 * whenever the key stops being healthy while the page is up — a problem is
 * never left folded behind a row.
 */
export function accountRowOpen(openedByUser: boolean, keyStatus: KeyStatus): boolean {
  return openedByUser || keyStatus !== 'valid';
}

/** The same names in the same order: saving them again would change nothing. */
export function samePeople(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

/**
 * What the closed "speech recognition" row says: the current version or the
 * previous one, in the words the choices themselves use. An id the catalogue
 * does not know reads as the current version, which is what the store falls
 * back to.
 */
export function engineSummary(
  sttModel: string,
  models: ReadonlyArray<{ readonly id: string; readonly retires: string | null }>,
  ui: UiStrings,
): string {
  const selected = models.find(m => m.id === sttModel);
  return selected === undefined || selected.retires === null
    ? ui.settings.engineCurrent
    : ui.settings.enginePrevious;
}

interface Span {
  readonly top: number;
  readonly bottom: number;
}

/**
 * How far to scroll down so that something which just opened (a row's body,
 * a confirmation, a focused field) ends inside the visible part of the page.
 * Zero when it already does. Never so far that its own top would leave the
 * page: the row that was tapped stays under the eye.
 */
export function scrollToReveal(content: Span, viewport: Span): number {
  const overflow = content.bottom - viewport.bottom;
  if (overflow <= 0) return 0;
  const room = content.top - viewport.top;
  return Math.max(0, Math.min(overflow, room));
}

/**
 * How much of the page the keyboard covers. Some phones shrink the window to
 * make room for the keyboard and some draw it over the page; only the second
 * kind needs room added at the bottom, so this is measured rather than
 * assumed: the part of the page that reaches below the keyboard's top edge,
 * and never more than the keyboard itself.
 */
export function keyboardOverlap(
  pageBottom: number,
  windowHeight: number,
  keyboardHeight: number,
): number {
  if (keyboardHeight <= 0) return 0;
  const keyboardTop = windowHeight - keyboardHeight;
  return Math.max(0, Math.min(keyboardHeight, pageBottom - keyboardTop));
}
