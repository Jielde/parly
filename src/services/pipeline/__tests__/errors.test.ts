import { classifyError, isBillingBlocked } from '../errors';

describe('classifyError', () => {
  it('maps auth failures to keyInvalid', () => {
    expect(classifyError('HTTP 401: Authentication failed (check API key).')).toBe('keyInvalid');
    expect(classifyError('HTTP 403: forbidden')).toBe('keyInvalid');
  });

  it('maps rate limiting to rateLimit', () => {
    expect(classifyError('HTTP 429: Rate limit exceeded.')).toBe('rateLimit');
  });

  it('maps connection plumbing to connectionDropped', () => {
    expect(
      classifyError('Voxtral handshake failed: WebSocket closed before session.created (code=1006)'),
    ).toBe('connectionDropped');
    expect(classifyError('Translation request failed: TypeError: Network request failed')).toBe(
      'connectionDropped',
    );
    expect(classifyError('Voxtral WebSocket handshake timeout')).toBe('connectionDropped');
    expect(classifyError('HTTP 503: Mistral service error.')).toBe('connectionDropped');
  });

  describe('a key with no API access (HTTP 402)', () => {
    // Mistral's Free mode issues keys that list models and then refuse every
    // model request. Each of these is a way that refusal can reach us.
    const blocked = [
      // The translator: `HTTP ${status}: ${first 200 chars of the body}`.
      'HTTP 402: {"object":"error","message":"You need a subscription to access this API.","type":"billing_no_api_budget_configured","code":"2314"}',
      'HTTP 402: request failed',
      // The socket upgrade, as OkHttp words it on Android.
      'WebSocket error: message="Expected HTTP 101 response but was \'402 Payment Required\'"',
      'Voxtral handshake failed: WebSocket closed before session.created (code=1006 reason="Payment Required")',
      // An error frame on an accepted socket: the sentence, or only the code.
      'You need a subscription to access this API.',
      'Voxtral error (code=2314)',
      // The other billing conditions behind the same status.
      'Out of credits. Top up your balance to restore access.',
      'API budget exhausted.',
      'Your organization needs a plan to use the API. Choose one on https://admin.mistral.ai/subscription/upgrade',
      'API key spending limit of 5 EUR reached.',
    ];

    it.each(blocked)('recognises %s', (message) => {
      expect(isBillingBlocked(message)).toBe(true);
      // Its own sentence: not "the key stopped working" (the key is fine),
      // and never "connection dropped, try again", which cannot work.
      expect(classifyError(message)).toBe('noApiAccess');
    });

    it('wins over the connection bucket and over auth wording in the body', () => {
      expect(classifyError('WebSocket error: HTTP 402 during handshake')).toBe('noApiAccess');
      expect(isBillingBlocked('HTTP 402: this API key has no budget')).toBe(true);
    });

    it('does not mistake durations or unrelated codes for billing', () => {
      expect(isBillingBlocked('closeSegment timeout after 402 ms')).toBe(false);
      expect(isBillingBlocked('closeSegment timeout after 2314 ms')).toBe(false);
      expect(isBillingBlocked('Voxtral error (code=1500)')).toBe(false);
      expect(isBillingBlocked('HTTP 401: Authentication failed (check API key).')).toBe(false);
      expect(isBillingBlocked('HTTP 429: Rate limit exceeded.')).toBe(false);
      expect(classifyError('closeSegment timeout after 402 ms')).toBe('connectionDropped');
    });

    it('still lets a cancelled turn stay silent', () => {
      expect(classifyError('Translation cancelled (HTTP 402)')).toBeNull();
    });
  });

  it('suppresses user cancellation entirely', () => {
    expect(classifyError('Translation cancelled')).toBeNull();
    expect(classifyError('Voxtral handshake cancelled')).toBeNull();
  });

  it('falls back to generic for anything unrecognized', () => {
    expect(classifyError('Pipeline error: undefined is not a function')).toBe('generic');
  });

  it('specific matches win over the broad connection bucket', () => {
    // Contains both "request failed"-ish plumbing AND a 401 — auth wins.
    expect(classifyError('WebSocket error: HTTP 401 during handshake')).toBe('keyInvalid');
  });
});
