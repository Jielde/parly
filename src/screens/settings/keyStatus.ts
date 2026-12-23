import type { UiStrings } from '../../i18n/ui/en';
import type { KeyValidation } from '../../services/auth/validateApiKey';
import type { KeyStatus } from '../../store/settingsStore';

/**
 * What a verification says about the stored key. One place, because two
 * screens verify (Settings on demand, the conversation in the background) and
 * a verdict one of them understood and the other dropped is how the card came
 * to say "Connected" above a line saying the key had no API access.
 *
 * A network failure or an unexpected HTTP status is not the key's fault and
 * leaves the status where it was.
 */
export function keyStatusAfter(result: KeyValidation, current: KeyStatus): KeyStatus {
  if (result.status === 'ok') return 'valid';
  if (result.status === 'invalid' || result.status === 'malformed') return 'invalid';
  if (result.status === 'noApiAccess') return 'noApiAccess';
  return current;
}

/**
 * What to do with a key that was typed but is not the stored one yet (the
 * setup guide's box, or "change key"), once it has been verified: the status
 * to store it under, or null to leave the stored key alone.
 *
 * The rule is that a key in use is never traded for a worse one. A key that
 * works always goes in. A real key on an account without billing goes in
 * unless the current key works. A key nobody could check (no network, a
 * server error) goes in only when there is no key at all — setting up offline
 * must not lose the paste — and a key Mistral refused never does.
 */
export function draftKeyOutcome(result: KeyValidation, current: KeyStatus): KeyStatus | null {
  if (result.status === 'ok') return 'valid';
  if (result.status === 'noApiAccess') return current === 'valid' ? null : 'noApiAccess';
  if (result.status === 'network' || result.status === 'unknown') {
    return current === 'none' ? 'unvalidated' : null;
  }
  return null;
}

/**
 * The status `draftKeyOutcome` should weigh a typed key against. The stored
 * status is trusted only while there is a stored key: the two are saved in
 * different places (the key in the keychain, the status with the settings),
 * so a keychain that came back empty leaves a 'valid' with nothing behind it —
 * and a paste nobody could check would then be dropped to protect a key that
 * is not there.
 */
export function statusOfStoredKey(storedKey: string, status: KeyStatus): KeyStatus {
  return storedKey.trim() === '' ? 'none' : status;
}

export interface ConnectionCard {
  readonly tone: 'ok' | 'warn' | 'error';
  readonly title: string;
  readonly subtitle: string;
}

/** The account card for a stored key, in the reader's language. */
export function connectionCardFor(keyStatus: KeyStatus, ui: UiStrings): ConnectionCard {
  if (keyStatus === 'valid') return { tone: 'ok', ...ui.key.cards.valid };
  if (keyStatus === 'invalid') return { tone: 'error', ...ui.key.cards.invalid };
  // Not "the key isn't working": a new key from the same account would fail
  // the same way, and that is the trip this wording exists to prevent.
  if (keyStatus === 'noApiAccess') return { tone: 'error', ...ui.key.cards.noApiAccess };
  return { tone: 'warn', ...ui.key.cards.unvalidated };
}

export interface ValidationLine {
  readonly tone: 'fgMuted' | 'ok' | 'warn' | 'error';
  readonly text: string;
}

/**
 * The sentence under a verification, or null before there is anything to say.
 *
 * Plain words, and each one ends on what to do next. An unexpected answer
 * from the server is "try again in a minute": its HTTP number means nothing
 * to the person reading and is in the log for whoever it does.
 */
export function validationLineFor(
  result: KeyValidation | null,
  validating: boolean,
  ui: UiStrings,
): ValidationLine | null {
  const lines = ui.key.lines;
  if (validating) return { tone: 'fgMuted', text: lines.checking };
  if (result === null) return null;
  if (result.status === 'ok') return { tone: 'ok', text: lines.ok };
  // Told apart from a refused key on purpose. "Refused" sends you to your
  // account looking for a revoked key; this one means the paste itself went
  // wrong — the wrong clipboard entry, or the whole diagnostics log, which is
  // what actually happened to somebody.
  if (result.status === 'malformed') return { tone: 'error', text: lines.malformed };
  if (result.status === 'invalid') return { tone: 'error', text: lines.invalid };
  // The key is real and Mistral knows it, but the account behind it cannot
  // make model requests (Free mode, or credits or a spending limit ran out).
  // Calling that "refused" sends people to regenerate a key that was never
  // the problem.
  if (result.status === 'noApiAccess') return { tone: 'error', text: lines.noApiAccess };
  if (result.status === 'network') return { tone: 'warn', text: lines.network };
  return { tone: 'warn', text: lines.unknown };
}

/**
 * Whether to show where billing is fixed: the one problem the user cannot
 * solve from this app. True after a fresh no-access verdict, and also when
 * the stored status already says so — the card above then asks for billing,
 * and the button that goes there must not depend on pressing "check" first.
 */
export function needsBillingHelp(
  result: KeyValidation | null,
  validating: boolean,
  stored: KeyStatus = 'none',
): boolean {
  if (validating) return false;
  if (result !== null) return result.status === 'noApiAccess';
  return stored === 'noApiAccess';
}

/**
 * Whether one edit of the key box looks like a paste rather than typing: a
 * whole run of characters arriving at once. A paste is the moment the key is
 * complete, so it is verified straight away instead of waiting for a button.
 */
export function looksLikePaste(previous: string, next: string): boolean {
  return next.trim().length >= 20 && next.length - previous.length >= 16;
}
