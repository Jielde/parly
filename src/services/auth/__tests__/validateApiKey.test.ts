/**
 * The API key is the one string in this app that arrives entirely unexamined
 * and goes straight into an HTTP header. Reported from a device as a crash:
 * the diagnostics log had been pasted into the key field, and the app closed
 * with no error and no trail on the next request — the failure was below the
 * language, inside the platform's networking layer, where no catch of ours
 * is standing.
 */

import { isSendableKey, validateMistralApiKey } from '../validateApiKey';
import { globals } from '../../../testing/globals';

// What was actually in the key field: a few kilobytes of it, newlines
// throughout, and em dashes and arrows that are not ASCII at all.
const PASTED_LOG = [
  '2026-08-11T09:47:10.871Z    +117ms INFO   === Session start ===',
  '2026-08-11T09:47:19.099Z   +8345ms INFO   [pair] start: partner=en self=es',
  '2026-08-11T09:47:27.781Z  +17027ms INFO   [orch/hf] enabling — pair=es↔en',
].join('\n');

describe('isSendableKey — what may become an Authorization header', () => {
  it('refuses the diagnostics log somebody pasted into the key field', () => {
    expect(isSendableKey(PASTED_LOG)).toBe(false);
  });

  it('refuses anything with a line break in it, however short', () => {
    expect(isSendableKey('abcdefgh\nijklmnop')).toBe(false);
    expect(isSendableKey('abcdefgh\r\nijklmnop')).toBe(false);
  });

  it('refuses characters no header can carry', () => {
    // The ones a copy out of a web page or a chat window actually brings:
    // a non-breaking space, an em dash, a curly quote.
    expect(isSendableKey('abcdefgh ijklmnop')).toBe(false);
    expect(isSendableKey('abcdefgh—ijklmnop')).toBe(false);
    expect(isSendableKey('abcdefgh’ijklmnop')).toBe(false);
    expect(isSendableKey('abcdefgh ijklmnop')).toBe(false); // plain space
  });

  it('refuses nothing at all, and refuses more than any credential could be', () => {
    expect(isSendableKey('')).toBe(false);
    expect(isSendableKey('   ')).toBe(false);
    expect(isSendableKey('\n')).toBe(false);
    expect(isSendableKey('x'.repeat(513))).toBe(false);
  });

  it('lets a short wrong key through to be refused by the server', () => {
    // Not this guard's call. "asdf" can be sent, so it gets sent, and comes
    // back a clean 401 — which is the honest account of it. A length floor
    // here would be a guess at the shape of a credential, and the day the
    // issuer changes that shape the guess locks someone out.
    expect(isSendableKey('asdf')).toBe(true);
  });

  it('accepts an ordinary key, including one copied with a trailing newline', () => {
    const key = 'K7fQ2mXp9LzR4tYw8NcV5bH3jD6gS1aE';
    expect(isSendableKey(key)).toBe(true);
    expect(isSendableKey(`  ${key}\n`)).toBe(true);
  });

  it('does not guess at the shape of a key beyond being sendable', () => {
    // No prefix, no alphabet, no length anyone would recognise — the day the
    // issuer changes the format, a stricter check here locks people out of a
    // perfectly good key.
    expect(isSendableKey('sk-proj_0000-1111.2222~3333/4444+5555')).toBe(true);
    expect(isSendableKey('%^&*()[]{}<>?!@#$'.repeat(2))).toBe(true);
  });
});

/** What the validator puts on the wire — enough to tell the two probes apart. */
interface KeyRequest {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

const MODELS_URL = 'https://api.mistral.ai/v1/models';
const CHAT_URL = 'https://api.mistral.ai/v1/chat/completions';
const GOOD_KEY = 'K7fQ2mXp9LzR4tYw8NcV5bH3jD6gS1aE';

describe('validateMistralApiKey — a key that lists models may still be unable to use one', () => {
  const realFetch = globals.fetch;
  afterEach(() => { globals.fetch = realFetch; });

  /** A Mistral that answers each endpoint with a fixed status, or fails it. */
  function mistral(models: number, chat: number | Error) {
    const spy = jest.fn(async (url: string, _init: KeyRequest) => {
      if (url === MODELS_URL) return { status: models };
      if (chat instanceof Error) throw chat;
      return { status: chat };
    });
    globals.fetch = spy;
    return spy;
  }

  it('reports a Free-mode key as having no API access, not as valid', async () => {
    // Documented: such keys can be created and can list models; model
    // requests fail with 402 (code 2314) until billing is set up.
    mistral(200, 402);
    await expect(validateMistralApiKey(GOOD_KEY)).resolves.toEqual({ status: 'noApiAccess' });
  });

  it('asks for exactly one token of chat, with the same key, after the models check', async () => {
    const spy = mistral(200, 200);

    await expect(validateMistralApiKey(`  ${GOOD_KEY}\n`)).resolves.toEqual({ status: 'ok' });

    expect(spy.mock.calls.map(([url]) => url)).toEqual([MODELS_URL, CHAT_URL]);
    const [, init] = spy.mock.calls[1];
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${GOOD_KEY}`);
    expect(JSON.parse(init.body ?? '{}')).toMatchObject({ max_tokens: 1 });
  });

  it('never asks a rejected key for chat', async () => {
    const spy = mistral(401, 200);

    await expect(validateMistralApiKey(GOOD_KEY)).resolves.toEqual({ status: 'invalid' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reads a 402 from the models endpoint itself the same way', async () => {
    mistral(402, 200);
    await expect(validateMistralApiKey(GOOD_KEY)).resolves.toEqual({ status: 'noApiAccess' });
  });

  it.each([429, 400, 404, 422, 500, 503])(
    'does not fail a key that authenticated because the chat probe answered %i',
    async (status) => {
      // None of these is about billing. The key already passed the check
      // that is about the key; doubt resolves in its favour.
      mistral(200, status);
      await expect(validateMistralApiKey(GOOD_KEY)).resolves.toEqual({ status: 'ok' });
    },
  );

  it('does not fail a key that authenticated because the chat probe never answered', async () => {
    mistral(200, new Error('Network request failed'));
    await expect(validateMistralApiKey(GOOD_KEY)).resolves.toEqual({ status: 'ok' });
  });
});

describe('validateMistralApiKey — malformed never reaches the network', () => {
  const realFetch = globals.fetch;
  afterEach(() => { globals.fetch = realFetch; });

  it('reports malformed without sending anything at all', async () => {
    const fetchMock = jest.fn();
    globals.fetch = fetchMock;

    await expect(validateMistralApiKey(PASTED_LOG)).resolves.toEqual({ status: 'malformed' });

    // The whole point: the string never got as far as the platform.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still tells a rejected key apart from an unusable one', async () => {
    globals.fetch = jest.fn().mockResolvedValue({ status: 401 });

    // Well-formed and refused by the server is a different problem with a
    // different fix — that key exists, it just does not work any more.
    await expect(validateMistralApiKey('K7fQ2mXp9LzR4tYw8NcV5bH3jD6gS1aE'))
      .resolves.toEqual({ status: 'invalid' });
  });
});
