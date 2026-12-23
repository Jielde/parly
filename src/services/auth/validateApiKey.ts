// validateApiKey — quick liveness check against Mistral.
//
// Hits GET /v1/models with the candidate key and a short timeout. The
// endpoint costs nothing and gates on Authorization, so it's the cleanest
// "does this key exist?" probe.
//
// It is not a "does this key work?" probe, though. Mistral's Free mode hands
// out keys that list models happily and then refuse every model request with
// HTTP 402 (code 2314, "You need a subscription to access this API.") until
// the account has pay-as-you-go credits or a plan that includes API usage. A
// green KEY VALID over a key that cannot transcribe a syllable is the worst
// thing this screen could say, so a key that lists models is then asked for
// one token of chat — the smallest request billing actually gates.

const MODELS_ENDPOINT = 'https://api.mistral.ai/v1/models';
const CHAT_ENDPOINT = 'https://api.mistral.ai/v1/chat/completions';
const TIMEOUT_MS = 6_000;
// Its own, shorter budget: the key is already known good by the time this
// runs, and a slow answer here must not turn a valid key into a spinner.
const ACCESS_TIMEOUT_MS = 5_000;
// One output token on the cheapest chat model the app already uses. On a
// billed account this costs a few millionths of a dollar per verification.
const ACCESS_PROBE_BODY = JSON.stringify({
  model: 'mistral-small-latest',
  max_tokens: 1,
  messages: [{ role: 'user', content: 'ok' }],
});

export type KeyValidation =
  | { readonly status: 'ok' }
  /** Cannot be a key at all — never sent anywhere. */
  | { readonly status: 'malformed' }
  /** Well-formed, and the server said no. */
  | { readonly status: 'invalid' }
  /** A real key on an account whose plan carries no API usage (or whose
   *  credits or spending limit ran out): it authenticates, and every model
   *  request comes back 402. Billing's to fix, not the paste's. */
  | { readonly status: 'noApiAccess' }
  | { readonly status: 'network' }
  | { readonly status: 'unknown'; readonly httpStatus: number };

/**
 * Whether `key` can be put in an `Authorization` header at all.
 *
 * This is a safety check before it is a validation one. An HTTP header value
 * may only hold printable ASCII, and Android's HTTP stack raises on anything
 * else from deep inside the networking layer, where no `catch` of ours is
 * standing. A pasted key is the one string in this app that arrives entirely
 * unexamined and goes straight into a header — a stray newline off the end of
 * a copy, a non-breaking space out of a web page, or the wrong clipboard
 * entry altogether, and it is the platform that decides what happens next.
 *
 * So nothing unexaminable is ever handed over. Trimming first means the
 * ordinary copy-with-trailing-newline still works; what remains must be one
 * solid run of printable ASCII, which every API key is and no accident is.
 * This was reported from a device as a crash: the diagnostics log had been
 * pasted into the key field, and a few kilobytes of newlines and em dashes
 * went out as a header on the next request. The app closed with no error and
 * no trail, because the failure was below the language.
 *
 * Deliberately not a format check: no prefix, no length floor, no alphabet
 * beyond "could be sent". Guessing at the shape of a key is how you lock
 * someone out of a perfectly good one the day the issuer changes it, and a
 * short wrong key is the server's to refuse — it gets a clear 401 and an
 * honest "rejected", which is the truth about it. The only bound is a ceiling
 * set where no credential could live: an oversized header is a hazard in its
 * own right, whatever it spells.
 */
export function isSendableKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return false;
  return /^[\x21-\x7e]+$/.test(trimmed);
}

export async function validateMistralApiKey(key: string): Promise<KeyValidation> {
  const trimmed = key.trim();
  if (!isSendableKey(trimmed)) return { status: 'malformed' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(MODELS_ENDPOINT, {
      method: 'GET',
      headers: { Authorization: `Bearer ${trimmed}` },
      signal: ctrl.signal,
    });
    if (res.status === 200) {
      return (await hasApiAccess(trimmed)) ? { status: 'ok' } : { status: 'noApiAccess' };
    }
    if (res.status === 401 || res.status === 403) return { status: 'invalid' };
    if (res.status === PAYMENT_REQUIRED) return { status: 'noApiAccess' };
    return { status: 'unknown', httpStatus: res.status };
  } catch {
    return { status: 'network' };
  } finally {
    clearTimeout(timer);
  }
}

const PAYMENT_REQUIRED = 402;

/**
 * Whether a key that already authenticated can make a model request.
 *
 * Only a 402 answers no. Everything else — a 429, a 5xx, a timeout, a model
 * id retired out from under us, a dropped connection — says nothing about
 * billing, and the key has already passed the check that is about the key. A
 * probe that could fail a good key on a bad afternoon would be worse than no
 * probe, so doubt resolves to yes and the first real turn gets to be the
 * judge.
 */
async function hasApiAccess(key: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ACCESS_TIMEOUT_MS);
  try {
    const res = await fetch(CHAT_ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: ACCESS_PROBE_BODY,
      signal: ctrl.signal,
    });
    return res.status !== PAYMENT_REQUIRED;
  } catch {
    return true;
  } finally {
    clearTimeout(timer);
  }
}
