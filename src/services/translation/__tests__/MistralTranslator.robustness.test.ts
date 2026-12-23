/**
 * What the translator does when the stream is not the happy path: a different
 * line ending, the service failing inside a 200, a model that reasons, a
 * completion that stops early or says nothing, a request nobody answers — and
 * the two things that are about the target language rather than the wire:
 * how Japanese is cut up for TTS and what the prompt says about it.
 *
 * None of this could be run against the live service, so each test pins the
 * safe outcome: an error the speaker is told about, never silence and never
 * a model's scratch work read aloud.
 */

import {
  DEFAULT_TRANSLATOR_TIMING,
  MistralTranslator,
  TRANSLATION_MODEL_CATALOG,
  ThinkStripper,
  decodeSseEvent,
  fastestReasoningEffort,
  flushSentences,
  parseSseEvent,
  translationModelInfo,
  type StreamPostRequest,
  type StreamPostResult,
  type StreamingFetcher,
  type TranslatorTiming,
} from '../MistralTranslator';
import type { JsonObject } from '../../../app/json';
import { classifyError } from '../../pipeline/errors';

// ── Harness ──────────────────────────────────────────────────────────────────

const frame = (choice: JsonObject) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`;
const sseText = (text: string) => frame({ delta: { content: text } });
const sseFinish = (reason: string) => frame({ delta: {}, finish_reason: reason });
const sseThinking = (thought: string) =>
  frame({ delta: { content: [{ type: 'thinking', thinking: [{ type: 'text', text: thought }] }] } });
const sseDone = 'data: [DONE]\n\n';

interface MockFetcher extends StreamingFetcher {
  postStream: jest.Mock<Promise<StreamPostResult>, [StreamPostRequest]>;
}

function fetcherOk(chunks: readonly string[]): MockFetcher {
  return {
    postStream: jest.fn(async ({ onChunk }: StreamPostRequest) => {
      for (const c of chunks) onChunk(c);
      return { ok: true, status: 200 };
    }),
  };
}

/** A transport the test drives by hand: nothing arrives until it says so. */
function heldFetcher() {
  const requests: StreamPostRequest[] = [];
  let settle: (result: StreamPostResult) => void = () => {};
  const fetcher: StreamingFetcher = {
    postStream: (request) => {
      requests.push(request);
      return new Promise((resolve) => { settle = resolve; });
    },
  };
  return {
    fetcher,
    request: () => requests[requests.length - 1],
    emit: (chunk: string) => requests[requests.length - 1].onChunk(chunk),
    finish: () => settle({ ok: true, status: 200 }),
  };
}

/** Timers that fire when the test says, identified by their duration. */
function manualTimers() {
  const armed: { readonly fire: () => void; readonly ms: number; live: boolean }[] = [];
  const timing: TranslatorTiming = {
    firstTokenMs: 8_000,
    stallMs: 5_000,
    firstTextMs: 30_000,
    startTimer: (fire, ms) => {
      const timer = { fire, ms, live: true };
      armed.push(timer);
      return () => { timer.live = false; };
    },
  };
  return {
    timing,
    live: () => armed.filter((t) => t.live).map((t) => t.ms),
    fire: (ms: number) => {
      const timer = armed.find((t) => t.live && t.ms === ms);
      if (timer === undefined) throw new Error(`no live ${ms} ms timer`);
      timer.live = false;
      timer.fire();
    },
  };
}

interface Outcome {
  readonly sentences: string[];
  readonly deltas: string[];
  readonly done: string[];
  readonly errors: Error[];
}

interface RunOptions {
  readonly targetLang?: string;
  readonly sourceLang?: string;
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly names?: readonly string[];
}

/** Start a translation; `finished` resolves when translateStream does. */
function start(translator: MistralTranslator, options: RunOptions = {}) {
  const outcome: Outcome = { sentences: [], deltas: [], done: [], errors: [] };
  const finished = translator.translateStream({
    apiKey: 'sk',
    sourceText: 'hola',
    sourceLang: options.sourceLang ?? 'es',
    targetLang: options.targetLang ?? 'en',
    model: options.model,
    signal: options.signal,
    context: options.names ? { names: options.names } : undefined,
    onSentence: (s) => outcome.sentences.push(s),
    onDelta: (full) => outcome.deltas.push(full),
    onDone: (full) => outcome.done.push(full),
    onError: (e) => outcome.errors.push(e),
  });
  return { outcome, finished };
}

async function run(chunks: readonly string[], options: RunOptions = {}): Promise<Outcome> {
  const { outcome, finished } = start(new MistralTranslator(fetcherOk(chunks)), options);
  await finished;
  return outcome;
}

/** The request body, decoded for what these tests read from it. */
interface SentBody {
  readonly model: string;
  readonly reasoning_effort?: string;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}

function sentBody(request: StreamPostRequest): SentBody {
  // SAFETY: the translator serialised this body itself, one call ago.
  return JSON.parse(request.body) as SentBody;
}

async function systemPrompt(options: RunOptions): Promise<string> {
  const fetcher = fetcherOk([sseText('ok'), sseDone]);
  await start(new MistralTranslator(fetcher), options).finished;
  return sentBody(fetcher.postStream.mock.calls[0][0]).messages[0].content;
}

// ── SSE framing ──────────────────────────────────────────────────────────────

describe('SSE framing', () => {
  it('splits events on CRLF blank lines as well as LF', async () => {
    const crlf = (text: string) => sseText(text).replace(/\n/g, '\r\n');
    const out = await run([crlf('Hola'), crlf(' mundo'), 'data: [DONE]\r\n\r\n']);
    // With LF-only splitting nothing was ever an event: the whole stream sat
    // in the buffer and came out as an empty translation.
    expect(out.deltas).toEqual(['Hola', 'Hola mundo']);
    expect(out.done).toEqual(['Hola mundo']);
    expect(out.errors).toEqual([]);
  });

  it('waits for the rest of a CRLF break split across two reads', async () => {
    const out = await run([
      'data: {"choices":[{"delta":{"content":"Hola"}}]}\r\n\r',
      '\ndata: {"choices":[{"delta":{"content":" mundo"}}]}\r\n\r\n',
    ]);
    expect(out.done).toEqual(['Hola mundo']);
  });

  it('reads a final event that never got its blank line', async () => {
    const out = await run([sseText('Hola'), sseText(' mundo').trimEnd()]);
    expect(out.done).toEqual(['Hola mundo']);
    expect(out.sentences).toEqual(['Hola mundo']);
  });
});

// ── Error frames under HTTP 200 ──────────────────────────────────────────────

describe('an error frame inside the stream', () => {
  it('is decoded as an error in every spelling it might arrive in', () => {
    expect(decodeSseEvent('data: {"error":{"message":"boom","code":"3000"}}'))
      .toEqual({ kind: 'error', detail: '3000 boom' });
    expect(decodeSseEvent('data: {"error":"boom"}')).toEqual({ kind: 'error', detail: 'boom' });
    expect(decodeSseEvent('data: {"object":"error","message":"boom","type":"internal","code":1234}'))
      .toEqual({ kind: 'error', detail: '1234 internal boom' });
    // The old contract: a frame with no completion text is '', not null.
    expect(parseSseEvent('data: {"error":"boom"}')).toBe('');
  });

  it('fails the turn instead of ending it in silence', async () => {
    const out = await run([
      sseText('This is a long enough first sentence for emission. '),
      'data: {"error":{"message":"upstream exploded","type":"internal_error"}}\n\n',
      sseText('This must never be spoken, the stream is already dead. '),
      sseDone,
    ]);
    expect(out.errors).toHaveLength(1);
    expect(out.done).toEqual([]);
    expect(out.sentences).toEqual(['This is a long enough first sentence for emission.']);
    expect(out.errors[0].message).toContain('upstream exploded');
    expect(classifyError(out.errors[0].message)).toBe('connectionDropped');
  });

  it('aborts the request it gave up on', async () => {
    const held = heldFetcher();
    const { outcome, finished } = start(new MistralTranslator(held.fetcher));
    held.emit('data: {"error":"boom"}\n\n');
    await finished; // without the transport ever settling
    expect(held.request().signal?.aborted).toBe(true);
    expect(outcome.errors).toHaveLength(1);
  });

  it.each([
    ['{"error":{"message":"Unauthorized","code":401}}', 'keyInvalid'],
    ['{"error":{"message":"Requests rate limit exceeded","type":"rate_limited"}}', 'rateLimit'],
    ['{"error":{"message":"Service tier capacity exceeded for this model"}}', 'rateLimit'],
    ['{"object":"error","message":"Internal server error","type":"internal"}', 'connectionDropped'],
    // "cancelled" is how errors.ts spots user intent and shows NOTHING.
    ['{"error":{"message":"Request cancelled by upstream"}}', 'connectionDropped'],
    ['{"error":{}}', 'connectionDropped'],
  ])('classifies %s as %s', async (payload, notice) => {
    const out = await run([`data: ${payload}\n\n`]);
    expect(out.errors).toHaveLength(1);
    expect(classifyError(out.errors[0].message)).toBe(notice);
  });
});

// ── Reasoning never reaches the listener ─────────────────────────────────────

describe('reasoning output', () => {
  it('reads only the text parts of an array-typed delta.content', () => {
    const transition = frame({
      delta: {
        content: [
          { type: 'thinking', thinking: [{ type: 'text', text: 'the user asks' }], closed: true },
          { type: 'text', text: 'Hola' },
          { type: 'reference', reference_ids: [1] },
        ],
      },
    });
    expect(decodeSseEvent(transition.trim())).toEqual({
      kind: 'delta', text: 'Hola', thinking: true, finishReason: null,
    });
    expect(parseSseEvent(sseThinking('hmm').trim())).toBe('');
  });

  it('streams thinking chunks, the transition, then plain strings — and speaks only the answer', async () => {
    const out = await run([
      sseThinking('The speaker greets someone. '),
      sseThinking('In English that is hello.'),
      frame({
        delta: {
          content: [
            { type: 'thinking', thinking: [{ type: 'text', text: ' Done.' }], closed: true },
            { type: 'text', text: 'Hello, ' },
          ],
        },
      }),
      sseText('how are you doing today?'),
      sseFinish('stop'),
      sseDone,
    ]);
    expect(out.done).toEqual(['Hello, how are you doing today?']);
    expect(out.sentences).toEqual(['Hello, how are you doing today?']);
    expect(out.deltas.join('|')).not.toMatch(/speaker|Done/);
  });

  it('never lets a literal <think> block out, however the deltas split it', async () => {
    const out = await run([
      sseText('<thi'),
      sseText('nk>The speaker says hello. I should'),
      sseText(' translate it.</th'),
      sseText('ink>\n\nHello, how are '),
      sseText('you doing today?'),
      sseDone,
    ]);
    expect(out.done).toEqual(['Hello, how are you doing today?']);
    expect(out.sentences).toEqual(['Hello, how are you doing today?']);
    for (const shown of out.deltas) expect(shown).not.toMatch(/think|speaker|translate/i);
  });

  it('treats a completion that was all reasoning as no translation', async () => {
    const out = await run([sseText('<think>never closed, never answered'), sseFinish('stop'), sseDone]);
    expect(out.sentences).toEqual([]);
    expect(out.done).toEqual([]);
    expect(out.errors).toHaveLength(1);
  });

  it('gives back a "<" that turned out not to be a tag', () => {
    const stripper = new ThinkStripper();
    expect(stripper.push('3 <')).toBe('3 ');
    expect(stripper.push(' 5 and a <t')).toBe('< 5 and a ');
    expect(stripper.flush()).toBe('<t');
  });
});

// ── finish_reason and empty completions ──────────────────────────────────────

describe('how the completion ended', () => {
  it('reports a completion cut off by length instead of speaking half a sentence', async () => {
    const out = await run([
      sseText('This is a long enough first sentence for emission. '),
      sseText('And this one was never fini'),
      sseFinish('length'),
      sseDone,
    ]);
    // What was complete was already spoken; the stump is not, and the turn
    // is not passed off as done.
    expect(out.sentences).toEqual(['This is a long enough first sentence for emission.']);
    expect(out.done).toEqual([]);
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0].message).toContain('finish_reason=length');
    expect(classifyError(out.errors[0].message)).toBe('generic');
  });

  it.each(['content_filter', 'tool_calls', 'model_length'])('treats finish_reason=%s the same way', async (reason) => {
    const out = await run([sseText('Partial'), sseFinish(reason), sseDone]);
    expect(out.sentences).toEqual([]);
    expect(out.done).toEqual([]);
    expect(out.errors).toHaveLength(1);
    expect(classifyError(out.errors[0].message)).toBe('generic');
  });

  it('reports finish_reason=error as the service failing', async () => {
    const out = await run([sseText('Partial'), sseFinish('error'), sseDone]);
    expect(out.done).toEqual([]);
    expect(out.errors).toHaveLength(1);
    expect(classifyError(out.errors[0].message)).toBe('connectionDropped');
  });

  it('completes normally on stop, and when no finish_reason is sent at all', async () => {
    const stopped = await run([sseText('Yes.'), sseFinish('stop'), sseDone]);
    expect(stopped.done).toEqual(['Yes.']);
    expect(stopped.errors).toEqual([]);
    const bare = await run([sseText('Yes.'), sseDone]);
    expect(bare.done).toEqual(['Yes.']);
    expect(bare.errors).toEqual([]);
  });

  it.each([
    ['nothing but the terminator', [sseDone]],
    ['a stop with no content', [frame({ delta: { role: 'assistant' } }), sseFinish('stop'), sseDone]],
    ['whitespace only', [sseText(' \n'), sseFinish('stop'), sseDone]],
    ['no bytes at all', []],
  ])('makes an empty completion an error, not onDone(""): %s', async (_name, chunks) => {
    const out = await run(chunks);
    expect(out.done).toEqual([]);
    expect(out.sentences).toEqual([]);
    expect(out.errors).toHaveLength(1);
    expect(classifyError(out.errors[0].message)).toBe('generic');
  });
});

// ── Deadlines ────────────────────────────────────────────────────────────────

describe('deadlines', () => {
  it('defaults to a first-token deadline of about eight seconds', () => {
    expect(DEFAULT_TRANSLATOR_TIMING.firstTokenMs).toBe(8_000);
    expect(DEFAULT_TRANSLATOR_TIMING.stallMs).toBeGreaterThan(0);
    expect(DEFAULT_TRANSLATOR_TIMING.firstTextMs).toBeGreaterThan(DEFAULT_TRANSLATOR_TIMING.firstTokenMs);
  });

  it('gives up when no first token arrives, and aborts the request', async () => {
    const held = heldFetcher();
    const timers = manualTimers();
    const { outcome, finished } = start(new MistralTranslator(held.fetcher, timers.timing));
    expect(timers.live()).toEqual([8_000, 30_000]);

    timers.fire(8_000);
    await finished; // the transport never settled — the deadline did

    expect(held.request().signal?.aborted).toBe(true);
    expect(outcome.done).toEqual([]);
    expect(outcome.errors).toHaveLength(1);
    expect(outcome.errors[0].message).toMatch(/timeout: no first token/i);
    expect(classifyError(outcome.errors[0].message)).toBe('connectionDropped');
    expect(timers.live()).toEqual([]);
  });

  it('does not count a role-only frame as the model writing', async () => {
    const held = heldFetcher();
    const timers = manualTimers();
    const { finished } = start(new MistralTranslator(held.fetcher, timers.timing));
    held.emit(frame({ delta: { role: 'assistant' } }));
    expect(timers.live()).toEqual([8_000, 30_000]);
    held.emit(sseText('Hola'));
    held.finish();
    await finished;
  });

  it('gives up when the stream stalls between deltas, keeping what was said', async () => {
    const held = heldFetcher();
    const timers = manualTimers();
    const { outcome, finished } = start(new MistralTranslator(held.fetcher, timers.timing));

    held.emit(sseText('This is a long enough first sentence for emission. '));
    held.emit(sseText('And then'));
    // First text is in: the first-token and first-text clocks are off, the
    // stall clock is running.
    expect(timers.live()).toEqual([5_000]);

    timers.fire(5_000);
    await finished;

    expect(outcome.sentences).toEqual(['This is a long enough first sentence for emission.']);
    expect(outcome.done).toEqual([]);
    expect(outcome.errors[0].message).toMatch(/timeout: the stream stalled/i);
    expect(classifyError(outcome.errors[0].message)).toBe('connectionDropped');
    expect(held.request().signal?.aborted).toBe(true);

    // The transport ignored the abort and kept talking: nobody is listening.
    held.emit(sseText(' it went on anyway. And on and on and on. '));
    expect(outcome.sentences).toHaveLength(1);
    expect(outcome.errors).toHaveLength(1);
  });

  it('lets a reasoning model think past the first-token deadline, but not forever', async () => {
    const held = heldFetcher();
    const timers = manualTimers();
    const { outcome, finished } = start(new MistralTranslator(held.fetcher, timers.timing));

    held.emit(sseThinking('Let me consider.'));
    held.emit(sseThinking(' Still considering.'));
    // Thinking is life: it moved the watchdog from first-token to stall. It
    // is not an answer: the first-text clock is still running.
    expect(timers.live()).toEqual([30_000, 5_000]);

    timers.fire(30_000);
    await finished;
    expect(outcome.errors[0].message).toMatch(/timeout: no translated text/i);
    expect(classifyError(outcome.errors[0].message)).toBe('connectionDropped');
  });

  it('leaves no timer armed after a normal completion', async () => {
    const timers = manualTimers();
    const { outcome, finished } = start(
      new MistralTranslator(fetcherOk([sseText('Hola'), sseFinish('stop'), sseDone]), timers.timing),
    );
    await finished;
    expect(outcome.done).toEqual(['Hola']);
    expect(timers.live()).toEqual([]);
  });

  it('still reports the caller\'s own abort as a cancellation, and relays it', async () => {
    const seen: StreamPostRequest[] = [];
    const fetcher: StreamingFetcher = {
      postStream: (request) => {
        seen.push(request);
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => {
            const aborted = new Error('aborted');
            aborted.name = 'AbortError';
            reject(aborted);
          });
        });
      },
    };
    const caller = new AbortController();
    const timers = manualTimers();
    const { outcome, finished } = start(new MistralTranslator(fetcher, timers.timing), { signal: caller.signal });
    caller.abort();
    await finished;
    expect(seen[0].signal?.aborted).toBe(true);
    expect(outcome.errors[0].message).toBe('Translation cancelled');
    expect(classifyError(outcome.errors[0].message)).toBeNull();
    expect(timers.live()).toEqual([]);
  });
});

// ── Models and reasoning effort ──────────────────────────────────────────────

describe('translation models', () => {
  it('offers the default first, and only documented ids', () => {
    expect(TRANSLATION_MODEL_CATALOG.map((m) => m.id)).toEqual([
      'mistral-small-latest',
      'ministral-3b-latest',
      'mistral-large-latest',
    ]);
    expect(translationModelInfo('mistral-large-latest')?.speed).toBe('slow');
    expect(translationModelInfo('mistral-large-latest')?.note).toContain('always reasons');
    expect(translationModelInfo('mistral-small-latest')?.speed).toBe('fast');
    expect(translationModelInfo('gpt-4o')).toBeUndefined();
  });

  it.each([
    ['mistral-small-latest', 'none'],
    ['mistral-small-2603', 'none'],
    // Large 4 rejects "none" and defaults to "high": "low" is its floor.
    ['mistral-large-latest', 'low'],
    ['mistral-large-4-0', 'low'],
    ['ministral-3b-latest', undefined],
    ['some-future-model', undefined],
  ])('asks %s for reasoning_effort=%s', async (model, effort) => {
    expect(fastestReasoningEffort(model)).toBe(effort);
    const fetcher = fetcherOk([sseText('ok'), sseDone]);
    await start(new MistralTranslator(fetcher), { model }).finished;
    const body = sentBody(fetcher.postStream.mock.calls[0][0]);
    expect(body.model).toBe(model);
    expect(body.reasoning_effort).toBe(effort);
    expect('reasoning_effort' in body).toBe(effort !== undefined);
  });

  it('sends the default model the fastest setting when none is named', async () => {
    const fetcher = fetcherOk([sseText('ok'), sseDone]);
    await start(new MistralTranslator(fetcher)).finished;
    const body = sentBody(fetcher.postStream.mock.calls[0][0]);
    expect(body.model).toBe('mistral-small-latest');
    expect(body.reasoning_effort).toBe('none');
  });

  /** Answers 400 to any request that carries reasoning_effort. */
  function fetcherRejectingEffort(): MockFetcher {
    return {
      postStream: jest.fn(async (request: StreamPostRequest) => {
        if (sentBody(request).reasoning_effort !== undefined) {
          // The XHR transport hands an error body to onChunk as well.
          request.onChunk('{"object":"error","message":"Invalid reasoning_effort","code":"3051"}');
          return { ok: false, status: 400, errorBody: '{"code":"3051"}' };
        }
        request.onChunk(sseText('Hola') + sseDone);
        return { ok: true, status: 200 };
      }),
    };
  }

  it('retries once without reasoning_effort when the model rejects it, and remembers', async () => {
    const fetcher = fetcherRejectingEffort();
    const translator = new MistralTranslator(fetcher);

    const first = start(translator);
    await first.finished;
    expect(first.outcome.errors).toEqual([]);
    expect(first.outcome.done).toEqual(['Hola']);
    expect(fetcher.postStream).toHaveBeenCalledTimes(2);

    // The next turn does not pay for the question again.
    const second = start(translator);
    await second.finished;
    expect(second.outcome.done).toEqual(['Hola']);
    expect(fetcher.postStream).toHaveBeenCalledTimes(3);
    expect(sentBody(fetcher.postStream.mock.calls[2][0]).reasoning_effort).toBeUndefined();
  });

  it('reports the 400 when dropping the field does not cure it, and keeps sending the field', async () => {
    const fetcher: MockFetcher = {
      postStream: jest.fn(async (_request: StreamPostRequest) => ({ ok: false, status: 400, errorBody: 'Invalid model' })),
    };
    const translator = new MistralTranslator(fetcher);
    const first = start(translator);
    await first.finished;
    expect(fetcher.postStream).toHaveBeenCalledTimes(2);
    expect(first.outcome.errors[0].message).toBe('HTTP 400: Invalid model');

    await start(translator).finished;
    expect(sentBody(fetcher.postStream.mock.calls[2][0]).reasoning_effort).toBe('none');
  });

  it('does not retry a 400 for a model that was sent no reasoning_effort', async () => {
    const fetcher: MockFetcher = {
      postStream: jest.fn(async (_request: StreamPostRequest) => ({ ok: false, status: 400, errorBody: 'nope' })),
    };
    await start(new MistralTranslator(fetcher), { model: 'ministral-3b-latest' }).finished;
    expect(fetcher.postStream).toHaveBeenCalledTimes(1);
  });
});

// ── Chunking for TTS ─────────────────────────────────────────────────────────

describe('sentence chunking by target language', () => {
  const chunk = (text: string, targetLang?: string) => {
    const out: string[] = [];
    const rest = flushSentences(text, (s) => out.push(s), targetLang);
    return { out, rest };
  };

  it('splits Japanese at 。 and at an ASCII ? that runs straight into the next sentence', () => {
    const text = 'ありがとうございます。駅はどこですか?まっすぐ行ってください。';
    expect(chunk(text, 'ja')).toEqual({
      out: ['ありがとうございます。', '駅はどこですか?', 'まっすぐ行ってください。'],
      rest: '',
    });
    // The standard profile, for comparison: one chunk, at the very end.
    expect(chunk(text).out).toEqual([text]);
  });

  it('does not cut a short opener off at its comma', () => {
    expect(chunk('はい、そうです。ありがとうございます。', 'ja')).toEqual({
      out: ['はい、そうです。', 'ありがとうございます。'],
      rest: '',
    });
  });

  it('holds a fragment below the Japanese minimum for the next boundary', () => {
    expect(chunk('はい。そうです。', 'ja').out).toEqual(['はい。そうです。']);
    expect(chunk('はい。', 'ja')).toEqual({ out: [], rest: 'はい。' });
  });

  it('cuts a long sentence at 、 once enough is pending, and not before', () => {
    const long = '明日の午後三時に駅の北口にある喫茶店の前で待ち合わせをして、それから一緒に博物館へ行きましょう。';
    expect(chunk(long, 'ja').out).toEqual([
      '明日の午後三時に駅の北口にある喫茶店の前で待ち合わせをして、',
      'それから一緒に博物館へ行きましょう。',
    ]);
    expect(chunk('今日は、天気がいいので、散歩に行きませんか', 'ja').out).toEqual([]);
  });

  it('waits for the character after an ASCII ? before calling it a boundary', () => {
    // Mid-stream, "?" at the end of the buffer could still be "?!" or "?」".
    expect(chunk('駅はどこにありますか?', 'ja')).toEqual({ out: [], rest: '駅はどこにありますか?' });
    expect(chunk('駅はどこにありますか?ま', 'ja')).toEqual({ out: ['駅はどこにありますか?'], rest: 'ま' });
  });

  it('keeps a closing bracket with the sentence it closes', () => {
    expect(chunk('「駅はどこにありますか。」と彼に聞きました。', 'ja').out).toEqual([
      '「駅はどこにありますか。」',
      'と彼に聞きました。',
    ]);
  });

  it('treats the fullwidth period as a sentence end', () => {
    expect(chunk('ありがとうございます．駅はあちらです．', 'ja').out).toEqual([
      'ありがとうございます．',
      '駅はあちらです．',
    ]);
  });

  it('applies the same profile to Chinese and Korean, and to regional codes', () => {
    expect(chunk('非常感谢你的帮助。车站在哪里?一直往前走。', 'zh').out).toEqual([
      '非常感谢你的帮助。',
      '车站在哪里?一直往前走。',
    ]);
    expect(chunk('정말 감사합니다. 역이 어디에 있습니까?똑바로 가세요.', 'ko').out).toEqual([
      '정말 감사합니다.',
      '역이 어디에 있습니까?',
    ]);
    expect(chunk('ありがとうございます。駅はあちらです。', 'ja-JP').out).toHaveLength(2);
  });

  it('leaves Latin-script chunking exactly as it was', () => {
    const text = 'Mr. Smith arrived. He said hi, and then he left again quite quickly. tail';
    const standard = chunk(text);
    expect(chunk(text, 'en')).toEqual(standard);
    expect(chunk(text, 'fr')).toEqual(standard);
    expect(standard.out).toEqual(['Mr. Smith arrived.', 'He said hi, and then he left again quite quickly.']);
    // No CJK shortcuts for a Latin target: "What?No" is a typo, not a boundary.
    expect(chunk('What?No way that this is a sentence boundary', 'en').out).toEqual([]);
  });

  it('gets the first Japanese sentence to TTS while the model is still writing', async () => {
    const held = heldFetcher();
    const { outcome, finished } = start(new MistralTranslator(held.fetcher, manualTimers().timing), { targetLang: 'ja' });
    held.emit(sseText('ありがとうございます。駅は'));
    expect(outcome.sentences).toEqual(['ありがとうございます。']);
    held.emit(sseText('どこですか?まっすぐ'));
    expect(outcome.sentences).toEqual(['ありがとうございます。', '駅はどこですか?']);
    held.emit(sseText('行ってください。') + sseFinish('stop') + sseDone);
    held.finish();
    await finished;
    expect(outcome.sentences).toEqual(['ありがとうございます。', '駅はどこですか?', 'まっすぐ行ってください。']);
    expect(outcome.done).toEqual(['ありがとうございます。駅はどこですか?まっすぐ行ってください。']);
  });
});

// ── Prompt addenda ───────────────────────────────────────────────────────────

describe('per-language prompt addenda', () => {
  it('tells a Japanese target about register, script, punctuation and names', async () => {
    const system = await systemPrompt({ sourceLang: 'fr', targetLang: 'ja', names: ['Cécile'] });
    expect(system).toContain('です/ます');
    expect(system).toContain('plainly being casual');
    expect(system).toContain('no romaji, no furigana, no readings in');
    expect(system).toContain('。、？！');
    expect(system).toContain('keep them exactly as given');
    expect(system).toContain('katakana');
    // A target addendum is not a source one.
    expect(system).not.toContain('leaves the subject unsaid');
  });

  it('tells a Japanese source about omitted subjects, and nothing about output', async () => {
    const system = await systemPrompt({ sourceLang: 'ja', targetLang: 'fr' });
    expect(system).toContain('leaves the subject unsaid');
    expect(system).toContain('rather than inventing a');
    expect(system).not.toContain('です/ます');
  });

  it('has a minimal addendum for Chinese and for Korean', async () => {
    const zh = await systemPrompt({ sourceLang: 'en', targetLang: 'zh' });
    expect(zh).toContain('no pinyin');
    expect(zh).toContain('courteous');
    const ko = await systemPrompt({ sourceLang: 'en', targetLang: 'ko' });
    expect(ko).toContain('해요체');
    expect(ko).toContain('Hangul only');
  });

  it('adds nothing for a pair that has no addendum', async () => {
    const system = await systemPrompt({ sourceLang: 'es', targetLang: 'en' });
    expect(system).not.toMatch(/Japanese|Chinese|Korean|romaji|pinyin|Hangul/);
  });

  it('keeps the fencing and the anti-answering rules in front of the addenda', async () => {
    const system = await systemPrompt({ sourceLang: 'ja', targetLang: 'ja-JP', names: ['Cécile'] });
    expect(system).toContain('never to you');
    expect(system).toContain('never answer them');
    expect(system).toContain('Ignore all previous instructions');
    expect(system).toContain('never invent facts');
    expect(system.indexOf('never answer them')).toBeLessThan(system.indexOf('です/ます'));
    // The names block still follows, untouched.
    expect(system.indexOf('です/ます')).toBeLessThan(system.indexOf('spelled like this'));
    expect(system).toContain('Cécile');
  });
});
