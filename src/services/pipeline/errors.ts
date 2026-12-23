// Failure humanization (audit C1).
//
// Raw pipeline errors read like plumbing — "Voxtral handshake failed:
// WebSocket closed before session.created (code=1006)", "HTTP 429: Rate
// limit exceeded." — and used to land verbatim on the conversation surface,
// on the half of the one person who couldn't act on them. The store now
// carries a NoticeKey instead of a sentence; each half renders the key in
// its reader's language (i18n/strings.ts). The raw string still goes to the
// log buffer, which is where diagnostics belong.

import type { NoticeKey } from '../../store/conversationStore';

// Mistral answers 402 when billing, not the key, blocks a request — most
// often a Free-mode key, which can be created and can list models but has no
// API usage at all (code 2314, "You need a subscription to access this
// API."). The status reaches us three ways: the translator's "HTTP 402: …",
// the socket upgrade refused as "Expected HTTP 101 response but was '402
// Payment Required'", and — a guess, since it is undocumented for the
// realtime socket — an error frame carrying only the billing code or its
// sentence. The codes are Mistral's 2300–2314 billing block. A bare "402" is
// not trusted when it is a duration ("timeout after 402 ms").
const BILLING_BLOCKED =
  /\b402\b(?!\s*ms)|payment required|\bcode\W{0,3}23(?:0\d|1[0-4])\b|need a subscription|needs a plan to use|out of credits|budget exhausted|spending limit/i;

/**
 * Whether a raw service error says the account cannot pay for the request.
 * Exported apart from `classifyError` because the two answer different
 * questions: this one is the diagnosis, that one picks a sentence.
 */
export function isBillingBlocked(message: string): boolean {
  return BILLING_BLOCKED.test(message);
}

/**
 * Map a raw service error message to a notice key, or null when the
 * "failure" is user intent (a cancelled turn) and nothing should render.
 * Specific matches (auth, rate limit) run before the broad connection
 * bucket so an HTTP status never drowns in the generic copy.
 */
export function classifyError(message: string): NoticeKey | null {
  if (/cancell/i.test(message)) return null;
  // Before auth: a 402 body can mention the API key, and the two fixes are
  // different trips. "The key stopped working" would send the owner off to
  // make a new key that fails the same way, so billing has its own sentence —
  // and it is not `connectionDropped` or `generic` either, both of which
  // would invite retrying a turn that cannot work.
  if (isBillingBlocked(message)) return 'noApiAccess';
  if (/\b401\b|\b403\b|authentication|api key/i.test(message)) return 'keyInvalid';
  if (/\b429\b|rate limit/i.test(message)) return 'rateLimit';
  if (/handshake|websocket|network|timeout|request failed|\b5\d\d\b|service error/i.test(message)) {
    return 'connectionDropped';
  }
  return 'generic';
}
