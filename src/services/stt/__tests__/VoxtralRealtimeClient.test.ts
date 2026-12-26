/**
 * VoxtralRealtimeClient tests — WebSocket fully mocked via factory injection.
 */

import type { JsonObject } from '../../../app/json';
import { clearLogs, getLogs } from '../../log/logStore';
import {
  VoxtralRealtimeClient,
  DEFAULT_VOXTRAL_REALTIME_MODEL,
  TARGET_STREAMING_DELAY_MS,
  STREAMING_DELAY_ACCURATE_MS,
  STREAMING_DELAY_FAST_MS,
  VOXTRAL_REALTIME_3_1,
  VOXTRAL_REALTIME_LEGACY,
  isValidStreamingDelayMs,
  isVoxtral3Model,
  sessionHintsFor,
  type SocketFrame,
  type WebSocketLike,
  type WebSocketFactory,
} from '../VoxtralRealtimeClient';

// ── Fake WebSocket ────────────────────────────────────────────────────────────

interface FakeWs extends WebSocketLike {
  sent: string[];
  /** `payload` is the frame body, and only 'message' carries one. */
  fire(event: 'open' | 'message' | 'error' | 'close', payload?: SocketFrame): void;
}

function createFakeWs() {
  let capturedHeaders: Record<string, string> | null = null;
  let capturedUrl: string | null = null;

  const ws: FakeWs = {
    readyState: 1,
    sent: [],
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(data: string) { this.sent.push(data); },
    close() { /* noop — tests drive close via .fire('close') */ },
    fire(event, payload) {
      if (event === 'open') this.onopen?.({});
      else if (event === 'message') this.onmessage?.({ data: payload ?? '' });
      else if (event === 'error') this.onerror?.({});
      else if (event === 'close') this.onclose?.({});
    },
  };

  const factory: WebSocketFactory = (url, headers) => {
    capturedUrl = url;
    capturedHeaders = headers;
    return ws;
  };

  return {
    ws,
    factory,
    get capturedHeaders() { return capturedHeaders; },
    get capturedUrl() { return capturedUrl; },
  };
}

/** Build a callbacks object that records every event. */
function recording() {
  const partials: string[] = [];
  const finals: Array<{ text: string; language?: string }> = [];
  const errors: Error[] = [];
  return {
    partials,
    finals,
    errors,
    callbacks: {
      onPartial: (t: string) => partials.push(t),
      onFinal: (t: string, lang?: string) => finals.push({ text: t, language: lang }),
      onError: (e: Error) => errors.push(e),
    },
  };
}

// ── Helper to complete the handshake ─────────────────────────────────────────

async function handshake(fake: ReturnType<typeof createFakeWs>, svc: VoxtralRealtimeClient, rec: ReturnType<typeof recording>, opts?: Partial<Parameters<VoxtralRealtimeClient['start']>[0]>) {
  const startPromise = svc.start({ apiKey: 'sk-test', ...opts }, rec.callbacks);
  fake.ws.fire('open');
  fake.ws.fire('message', JSON.stringify({ type: 'session.created', session: {} }));
  await startPromise;
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('VoxtralRealtimeClient', () => {
  it('opens the WebSocket with Bearer auth and model query param', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk-test' }, rec.callbacks);
    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({ type: 'session.created', session: {} }));
    await startPromise;

    expect(fake.capturedUrl).toContain('wss://api.mistral.ai/v1/audio/transcriptions/realtime');
    expect(fake.capturedUrl).toContain('model=voxtral-mini-transcribe-realtime-3-1');
    expect(fake.capturedHeaders).toEqual({ Authorization: 'Bearer sk-test' });
  });

  it('sends session.update with pcm_s16le @ 16kHz on open', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({ type: 'session.created', session: {} }));
    await startPromise;

    const sent = fake.ws.sent.map(s => JSON.parse(s));
    const sessionUpdate = sent.find(m => m.type === 'session.update');
    expect(sessionUpdate).toBeDefined();
    expect(sessionUpdate.session.audio_format).toEqual({
      encoding: 'pcm_s16le',
      sample_rate: 16000,
    });
  });

  it('includes target_streaming_delay_ms in session.update when sessionMode=true', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec, { sessionMode: true });

    const sent = fake.ws.sent.map(s => JSON.parse(s));
    const sessionUpdate = sent.find(m => m.type === 'session.update');
    expect(sessionUpdate?.session.target_streaming_delay_ms).toBe(TARGET_STREAMING_DELAY_MS);
  });

  // Push-to-talk used to leave the delay to the server default, which meant
  // the two modes transcribed under conditions that differed by an unknown
  // amount and neither was written down. Both are explicit now.
  it('includes target_streaming_delay_ms in PTT mode too', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    const sent = fake.ws.sent.map(s => JSON.parse(s));
    const sessionUpdate = sent.find(m => m.type === 'session.update');
    expect(sessionUpdate?.session.target_streaming_delay_ms).toBe(
      STREAMING_DELAY_ACCURATE_MS,
    );
  });

  it('defaults to the accurate delay and honours an explicit one', async () => {
    expect(TARGET_STREAMING_DELAY_MS).toBe(STREAMING_DELAY_ACCURATE_MS);

    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec, {
      sessionMode: true,
      targetStreamingDelayMs: STREAMING_DELAY_FAST_MS,
    });

    const sent = fake.ws.sent.map(s => JSON.parse(s));
    const sessionUpdate = sent.find(m => m.type === 'session.update');
    expect(sessionUpdate?.session.target_streaming_delay_ms).toBe(
      STREAMING_DELAY_FAST_MS,
    );
  });

  it('queues audio fed before session.created and drains on ready', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    svc.feedAudio('chunk1-b64');
    svc.feedAudio('chunk2-b64');

    expect(fake.ws.sent.filter(s => s.includes('input_audio.append'))).toHaveLength(0);

    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({ type: 'session.created', session: {} }));
    await startPromise;

    const appends = fake.ws.sent.map(s => JSON.parse(s)).filter(m => m.type === 'input_audio.append');
    expect(appends).toHaveLength(2);
    expect(appends[0].audio).toBe('chunk1-b64');
    expect(appends[1].audio).toBe('chunk2-b64');
  });

  it('accumulates text.delta events and fires onPartial with running total', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'hola' }));
    fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: ' mundo' }));

    expect(rec.partials).toEqual(['hola', 'hola mundo']);
  });

  it('fires onFinal on transcription.done with accumulated text when event omits it', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'hello' }));
    fake.ws.fire('message', JSON.stringify({ type: 'transcription.language', language: 'en' }));
    fake.ws.fire('message', JSON.stringify({ type: 'transcription.done' }));

    expect(rec.finals).toEqual([{ text: 'hello', language: 'en' }]);
  });

  it('prefers transcription.done.text over accumulated when provided', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'partial' }));
    fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'cleaned final' }));

    expect(rec.finals[0].text).toBe('cleaned final');
  });

  it('rejects start() on handshake timeout', async () => {
    jest.useFakeTimers();
    try {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
      jest.advanceTimersByTime(10_000);
      await expect(startPromise).rejects.toThrow(/handshake timeout/);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects start() on error event before session.created', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk-bad' }, rec.callbacks);
    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({
      type: 'error',
      error: { message: 'Invalid API key', code: 'unauthorized' },
    }));

    await expect(startPromise).rejects.toThrow(/Invalid API key/);
  });

  it('rejects start() if WebSocket closes before session.created', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    fake.ws.fire('open');
    fake.ws.fire('close');

    await expect(startPromise).rejects.toThrow(/closed before session/);
  });

  it('fires onError for runtime errors after session.created', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', JSON.stringify({
      type: 'error',
      error: { message: 'Server overload' },
    }));

    expect(rec.errors).toHaveLength(1);
    expect(rec.errors[0].message).toMatch(/Server overload/);
  });

  it('end() sends input_audio.flush + input_audio.end and waits for done', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    const endPromise = svc.end(5000);
    const types = fake.ws.sent.map(s => JSON.parse(s).type);
    expect(types).toContain('input_audio.flush');
    expect(types).toContain('input_audio.end');

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'ok' }));
    await endPromise;

    expect(rec.finals[0].text).toBe('ok');
  });

  it('end() during connecting keeps queued audio and flushes once the session opens (quick release)', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    expect(svc.currentState).toBe('connecting');
    // The whole short utterance ("sí") arrives before the handshake finishes.
    svc.feedAudio('quick-utterance-b64');
    const endPromise = svc.end();

    // Handshake completes AFTER the release — the audio must not be thrown away.
    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({ type: 'session.created', session: {} }));
    await startPromise;

    const types = fake.ws.sent.map(s => JSON.parse(s).type);
    expect(types).toContain('input_audio.append');
    expect(types).toContain('input_audio.flush');
    expect(types).toContain('input_audio.end');
    // Queue drains before the flush, so the server transcribes the utterance.
    expect(types.indexOf('input_audio.append')).toBeLessThan(types.indexOf('input_audio.flush'));

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'sí' }));
    await endPromise;
    expect(rec.finals[0].text).toBe('sí');
  });

  it('end() during connecting resolves and start() rejects when the handshake fails', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    const endPromise = svc.end();

    fake.ws.fire('close');

    await expect(startPromise).rejects.toThrow(/closed before session/);
    await endPromise;
    expect(svc.currentState).toBe('closed');
  });

  it('cancel() during connecting rejects pending start()', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk' }, rec.callbacks);
    expect(svc.currentState).toBe('connecting');

    svc.cancel();

    await expect(startPromise).rejects.toThrow(/handshake cancelled/);
    expect(svc.currentState).toBe('closed');
  });

  it('cancel() closes without firing onFinal', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'uh' }));
    svc.cancel();

    expect(rec.finals).toHaveLength(0);
    expect(svc.currentState).toBe('closed');
  });

  it('ignores non-string frames and malformed JSON gracefully', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();

    await handshake(fake, svc, rec);

    fake.ws.fire('message', '{not json');
    fake.ws.fire('message', new ArrayBuffer(4));
    fake.ws.fire('message', JSON.stringify({ no_type_field: true }));

    expect(rec.partials).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(svc.currentState).toBe('streaming');
  });

  // ── Session mode tests ──────────────────────────────────────────────────────

  describe('sessionMode', () => {
    it('stays open after transcription.done and resets accumulator', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      // First utterance
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'hello' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'hello' }));

      expect(rec.finals).toHaveLength(1);
      expect(svc.currentState).toBe('streaming'); // still open!

      // Second utterance — accumulator should have reset
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'world' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'world' }));

      expect(rec.finals).toHaveLength(2);
      expect(rec.finals[1].text).toBe('world');
      expect(svc.currentState).toBe('streaming');
    });

    it('closeSegment() answers with the server final when asked to wait', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      const closed = svc.closeSegment(3_000);
      // Verify flush was sent
      const types = fake.ws.sent.map(s => JSON.parse(s).type);
      expect(types).toContain('input_audio.flush');

      // Server responds
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.language', language: 'es' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'hola mundo' }));

      const result = await closed.final;
      expect(result.text).toBe('hola mundo');
      expect(result.language).toBe('es');
      expect(svc.currentState).toBe('streaming');
    });

    it('a second close joins the outstanding one instead of opening another', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      // The caller closes speculatively at a pause, then asks again for real
      // when the turn actually ends. The segment is already closed: a second
      // flush would only close an empty buffer and race the first answer.
      const speculative = svc.closeSegment(3_000);
      const forReal = svc.closeSegment(3_000);
      const flushes = () =>
        fake.ws.sent.map(s => JSON.parse(s).type).filter(t => t === 'input_audio.flush');
      expect(flushes()).toHaveLength(1);

      // One answer settles both callers.
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'de Madrid' }));
      expect((await speculative.final).text).toBe('de Madrid');
      expect((await forReal.final).text).toBe('de Madrid');

      // Once answered, the next ask is a genuinely new round trip.
      const next = svc.closeSegment(3_000);
      expect(flushes()).toHaveLength(2);
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'pero vivo aquí' }));
      expect((await next.final).text).toBe('pero vivo aquí');
    });

    it('three back-to-back utterances all resolve via closeSegment', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      const texts = ['first', 'second', 'third'];
      for (const t of texts) {
        const closed = svc.closeSegment();
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: t }));
        const result = await closed.final;
        expect(result.text).toBe(t);
        expect(svc.currentState).toBe('streaming');
      }

      expect(rec.finals).toHaveLength(3);
    });

    it('closeSegment().final rejects on timeout when nothing was ever transcribed', async () => {
      jest.useFakeTimers();
      try {
        const fake = createFakeWs();
        const svc = new VoxtralRealtimeClient(fake.factory);
        const rec = recording();

        await handshake(fake, svc, rec, { sessionMode: true });

        const closed = svc.closeSegment(3_000);
        jest.advanceTimersByTime(4_000);

        await expect(closed.final).rejects.toThrow(/timeout/);
      } finally {
        jest.useRealTimers();
      }
    });

    it('closeSegment().final salvages the segment on timeout instead of dropping the utterance', async () => {
      jest.useFakeTimers();
      try {
        const fake = createFakeWs();
        const svc = new VoxtralRealtimeClient(fake.factory);
        const rec = recording();

        await handshake(fake, svc, rec, { sessionMode: true });

        // A long utterance streamed in fine — only the final frame is late.
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.language', language: 'es' }));
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'una parrafada larga ' }));
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'que no debe perderse' }));

        const closed = svc.closeSegment(3_000);
        jest.advanceTimersByTime(4_000);

        const result = await closed.final;
        expect(result.text).toBe('una parrafada larga que no debe perderse');
        expect(result.language).toBe('es');
        // The session survives, and the accumulator is empty, so a late
        // transcription.done can't re-deliver the same words.
        expect(svc.currentState).toBe('streaming');
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'siguiente' }));
        const next = svc.closeSegment(3_000);
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'siguiente' }));
        await expect(next.final).resolves.toEqual({ text: 'siguiente', language: undefined });
      } finally {
        jest.useRealTimers();
      }
    });

    it('a tail that streams in after the close is salvaged with the head, not instead of it', async () => {
      jest.useFakeTimers();
      try {
        const fake = createFakeWs();
        const svc = new VoxtralRealtimeClient(fake.factory);
        const rec = recording();

        await handshake(fake, svc, rec, { sessionMode: true });
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'la primera mitad ' }));

        const closed = svc.closeSegment(3_000);
        expect(closed.textSoFar).toBe('la primera mitad ');
        // The server keeps catching up on audio it already had, then never
        // answers. Nobody can have started speaking while it owed us this.
        fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'y la segunda' }));
        jest.advanceTimersByTime(4_000);

        await expect(closed.final).resolves.toEqual({
          text: 'la primera mitad y la segunda',
          language: undefined,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('closeSegment().final rejects if WS closes while pending', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      const closed = svc.closeSegment(3_000);
      // Simulate unexpected WS close
      fake.ws.fire('close');

      await expect(closed.final).rejects.toThrow(/VoxtralRealtimeClient closed/);
    });

    it('endSession() closes the WS and transitions to closed', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      await svc.endSession();
      expect(svc.currentState).toBe('closed');

      const types = fake.ws.sent.map(s => JSON.parse(s).type);
      expect(types).toContain('input_audio.end');
    });

    it('resetUtterance() drops text accumulated since the last segment', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });

      // TTS echo leaks in while VAD is gated…
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'echo' }));
      // …the orchestrator scrubs it before re-arming…
      svc.resetUtterance();
      // …so the next real utterance starts clean.
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'real' }));

      expect(rec.partials).toEqual(['echo', 'real']);
    });

    it('closeSegment() throws if called outside sessionMode', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec); // PTT mode (no sessionMode)

      expect(() => svc.closeSegment()).toThrow(/sessionMode/);
    });

    it('closeSegment() hands back the streamed text without waiting for anything', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.language', language: 'es' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'Buenos ' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'días.' }));

      const closed = svc.closeSegment();

      expect(closed.textSoFar).toBe('Buenos días.');
      expect(closed.language).toBe('es');
      // The server still has to close the segment — we simply need not wait.
      expect(fake.ws.sent.map(s => JSON.parse(s).type)).toContain('input_audio.flush');
      // And the connection stays open for whoever speaks next.
      expect(svc.currentState).toBe('streaming');
    });

    it('a late final for a closed segment never eats the next speaker', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'Buenos días.' }));
      svc.closeSegment();

      // The next speaker is already talking when the server's answer to the
      // closed segment finally lands.
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'Good ' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'Buenos días.' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'morning.' }));

      // Their words survived the late done intact.
      expect(rec.partials.at(-1)).toBe('Good morning.');
      expect(svc.closeSegment().textSoFar).toBe('Good morning.');
    });

    it('a segment the server ends on its own still clears the accumulator', async () => {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      await handshake(fake, svc, rec, { sessionMode: true });
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'Buenos días.' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.done', text: 'Buenos días.' }));
      fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'Y tú?' }));

      expect(rec.partials.at(-1)).toBe('Y tú?');
    });
  });
});

// ── A key that cannot be a header ────────────────────────────────────────────

describe('VoxtralRealtimeClient — refusing a key that cannot be sent', () => {
  it('never opens the socket with a header the platform would raise on', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);

    // What was actually in the key field on the device that reported this.
    const pastedLog = '2026-08-11 INFO [orch/hf] enabling — pair=es↔en\n2026-08-11 INFO more';

    await expect(
      svc.start({ apiKey: pastedLog }, recording().callbacks),
    ).rejects.toThrow(/api key/i);

    // The handshake header is built by the platform, and an invalid value is
    // raised from inside it — past the point where the throw around the
    // constructor would see it, and past the point where the process
    // survives. So the socket is never reached at all.
    expect(fake.capturedUrl).toBeNull();
    expect(fake.capturedHeaders).toBeNull();
  });
});

// ── Voxtral 3.x ──────────────────────────────────────────────────────────────
//
// None of this has met the live service. What these pin down is the half that
// can be: what goes on the wire, and that every way the server might refuse it
// ends in a working session rather than a lost turn.

/** A factory handing out a fresh socket per connection, for reconnects. */
function createFakeWsSequence() {
  const sockets: FakeWs[] = [];
  const factory: WebSocketFactory = (url, headers) => {
    const fake = createFakeWs();
    fake.factory(url, headers);
    sockets.push(fake.ws);
    return fake.ws;
  };
  return { sockets, factory };
}

const sentFrames = (ws: FakeWs) => ws.sent.map((frame) => JSON.parse(frame));
const sessionUpdates = (ws: FakeWs) => sentFrames(ws).filter((m) => m.type === 'session.update');
const frame = (body: JsonObject) => JSON.stringify(body);
const warnings = () => getLogs().filter((e) => e.level === 'warn').map((e) => e.message);

describe('VoxtralRealtimeClient — models', () => {
  it('defaults to the pinned 3.1 model', () => {
    expect(DEFAULT_VOXTRAL_REALTIME_MODEL).toBe('voxtral-mini-transcribe-realtime-3-1');
    expect(VOXTRAL_REALTIME_3_1).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
    expect(VOXTRAL_REALTIME_LEGACY).toBe('voxtral-mini-transcribe-realtime-2602');
  });

  it('tells the 3.x generation from the legacy one', () => {
    for (const model of [
      'voxtral-mini-transcribe-realtime-3-1',
      'voxtral-mini-transcribe-realtime-3-0',
      'voxtral-mini-transcribe-realtime-3',
      'voxtral-mini-transcribe-realtime-latest',
    ]) {
      expect(isVoxtral3Model(model)).toBe(true);
    }
    for (const model of [
      'voxtral-mini-transcribe-realtime-2602',
      'voxtral-mini-transcribe-realtime-26-02',
      // The legacy alias — close to the 3.x one, and not it.
      'voxtral-mini-realtime-latest',
      'voxtral-mini-transcribe-3-1',
      '',
    ]) {
      expect(isVoxtral3Model(model)).toBe(false);
    }
  });
});

describe('VoxtralRealtimeClient — streaming delay', () => {
  it('accepts the documented values and nothing else', () => {
    for (const ms of [80, 160, 240, 320, 480, 1200, 2400]) {
      expect(isValidStreamingDelayMs(ms)).toBe(true);
    }
    for (const ms of [0, -80, 40, 300, 500, 1280, 1600, 2320, 4800, 480.5, NaN]) {
      expect(isValidStreamingDelayMs(ms)).toBe(false);
    }
  });

  it('falls back to the default rather than send a delay the API refuses', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    clearLogs();

    await handshake(fake, svc, recording(), { targetStreamingDelayMs: 300 });

    expect(sessionUpdates(fake.ws)[0].session.target_streaming_delay_ms).toBe(
      STREAMING_DELAY_ACCURATE_MS,
    );
    expect(warnings().some((m) => m.includes('300'))).toBe(true);
  });
});

describe('sessionHintsFor', () => {
  const M3 = VOXTRAL_REALTIME_3_1;

  it('gives the legacy model nothing, whatever is known', () => {
    expect(sessionHintsFor(VOXTRAL_REALTIME_LEGACY, ['fr', 'en'], ['Northwind'])).toBeNull();
  });

  it('is null when there is nothing to say', () => {
    expect(sessionHintsFor(M3)).toBeNull();
    expect(sessionHintsFor(M3, [], ['', '  '])).toBeNull();
  });

  it('pins one known language', () => {
    expect(sessionHintsFor(M3, ['fr'])).toEqual({ language: 'fr' });
    // The same language on both sides is one language, not two candidates.
    expect(sessionHintsFor(M3, ['fr', 'fr'])).toEqual({ language: 'fr' });
  });

  it('offers two known languages as candidates', () => {
    expect(sessionHintsFor(M3, ['fr', 'en'])).toEqual({ languages: ['fr', 'en'] });
  });

  it('drops the region and the case', () => {
    expect(sessionHintsFor(M3, ['pt-BR', 'EN_us'])).toEqual({ languages: ['pt', 'en'] });
  });

  it('never pins a two-language conversation to the one language it can hint', () => {
    // Hebrew and Swahili are not in the documented set.
    expect(sessionHintsFor(M3, ['fr', 'he'])).toBeNull();
    expect(sessionHintsFor(M3, ['sw'])).toBeNull();
  });

  it('keeps the documented exclusions out of `languages` but allows them alone', () => {
    expect(sessionHintsFor(M3, ['hi', 'en'])).toBeNull();
    for (const code of ['hi', 'pa', 'mr', 'gu']) {
      expect(sessionHintsFor(M3, [code])).toEqual({ language: code });
    }
    // Urdu is excluded from `languages` and not listed as supported at all.
    expect(sessionHintsFor(M3, ['ur'])).toBeNull();
  });

  it('sends no candidates past the documented five', () => {
    expect(sessionHintsFor(M3, ['fr', 'en', 'es', 'de', 'it'])?.languages).toHaveLength(5);
    expect(sessionHintsFor(M3, ['fr', 'en', 'es', 'de', 'it', 'pt'])).toBeNull();
  });

  it('tidies context bias and sends it with or without a language', () => {
    expect(sessionHintsFor(M3, [], [' Northwind ', '', 'Quillara', 'Northwind'])).toEqual({
      context_bias: ['Northwind', 'Quillara'],
    });
    // An unhintable language costs the language hint, not the vocabulary.
    expect(sessionHintsFor(M3, ['he'], ['Northwind'])).toEqual({ context_bias: ['Northwind'] });
    const many = Array.from({ length: 150 }, (_, i) => `term${i}`);
    expect(sessionHintsFor(M3, ['en'], many)?.context_bias).toHaveLength(100);
  });
});

describe('VoxtralRealtimeClient — 3.x session fields', () => {
  it('sends language, or languages, and context_bias under their wire names', async () => {
    const one = createFakeWs();
    const svcOne = new VoxtralRealtimeClient(one.factory);
    const startOne = svcOne.start(
      { apiKey: 'sk', languages: ['fr'], contextBias: ['Northwind'] },
      recording().callbacks,
    );
    one.ws.fire('open');
    one.ws.fire('message', frame({ type: 'session.created', session: {} }));
    one.ws.fire('message', frame({ type: 'session.updated', session: {} }));
    await startOne;
    expect(sessionUpdates(one.ws)).toEqual([{
      type: 'session.update',
      session: {
        audio_format: { encoding: 'pcm_s16le', sample_rate: 16000 },
        target_streaming_delay_ms: STREAMING_DELAY_ACCURATE_MS,
        language: 'fr',
        context_bias: ['Northwind'],
      },
    }]);

    const two = createFakeWs();
    const svcTwo = new VoxtralRealtimeClient(two.factory);
    const startTwo = svcTwo.start({ apiKey: 'sk', languages: ['fr', 'en'] }, recording().callbacks);
    two.ws.fire('open');
    two.ws.fire('message', frame({ type: 'session.created', session: {} }));
    two.ws.fire('message', frame({ type: 'session.updated', session: {} }));
    await startTwo;
    const session = sessionUpdates(two.ws)[0].session;
    expect(session.languages).toEqual(['fr', 'en']);
    // Mutually exclusive on the server: never both.
    expect(session).not.toHaveProperty('language');
    expect(session).not.toHaveProperty('context_bias');
  });

  it('sends the legacy model the two fields it takes and nothing else', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);

    // session.created alone is enough: nothing optional is outstanding.
    await handshake(fake, svc, recording(), {
      model: VOXTRAL_REALTIME_LEGACY,
      languages: ['fr', 'en'],
      contextBias: ['Northwind'],
    });

    expect(Object.keys(sessionUpdates(fake.ws)[0].session).sort()).toEqual([
      'audio_format',
      'target_streaming_delay_ms',
    ]);
  });

  it('holds audio until the hints are answered — the session locks at the first chunk', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr', 'en'] }, recording().callbacks);
    svc.feedAudio('AAAA');
    fake.ws.fire('open');
    fake.ws.fire('message', frame({ type: 'session.created', session: {} }));

    expect(svc.currentState).toBe('connecting');
    expect(sentFrames(fake.ws).some((m) => m.type === 'input_audio.append')).toBe(false);

    fake.ws.fire('message', frame({ type: 'session.updated', session: {} }));
    await startPromise;

    expect(svc.currentState).toBe('streaming');
    expect(sentFrames(fake.ws).map((m) => m.type)).toEqual(['session.update', 'input_audio.append']);
  });

  it('retries once without the hints when the server refuses them, on the same socket', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);
    const rec = recording();
    clearLogs();

    const startPromise = svc.start(
      { apiKey: 'sk', languages: ['fr', 'en'], contextBias: ['Northwind'] },
      rec.callbacks,
    );
    svc.feedAudio('AAAA');
    const ws = seq.sockets[0];
    ws.fire('open');
    ws.fire('message', frame({ type: 'session.created', session: {} }));
    ws.fire('message', frame({
      type: 'error',
      error: { message: { languages: 'Extra inputs are not permitted' }, code: 3001 },
    }));

    // Not failed, not ready: the retry is out and audio is still held.
    expect(svc.currentState).toBe('connecting');
    const updates = sessionUpdates(ws);
    expect(updates).toHaveLength(2);
    expect(Object.keys(updates[1].session).sort()).toEqual([
      'audio_format',
      'target_streaming_delay_ms',
    ]);
    expect(sentFrames(ws).some((m) => m.type === 'input_audio.append')).toBe(false);

    ws.fire('message', frame({ type: 'session.updated', session: {} }));
    await startPromise;

    expect(seq.sockets).toHaveLength(1);
    expect(svc.currentState).toBe('streaming');
    expect(sentFrames(ws).filter((m) => m.type === 'input_audio.append')).toHaveLength(1);
    expect(rec.errors).toHaveLength(0);
    expect(warnings().some((m) => m.includes('hints refused'))).toBe(true);
  });

  it('fails the handshake when the retry is refused as well', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, recording().callbacks);
    fake.ws.fire('open');
    fake.ws.fire('message', frame({ type: 'session.created', session: {} }));
    fake.ws.fire('message', frame({ type: 'error', error: { message: 'no hints', code: 1 } }));
    fake.ws.fire('message', frame({ type: 'error', error: { message: 'no session', code: 2 } }));

    await expect(startPromise).rejects.toThrow(/no session/);
    expect(sessionUpdates(fake.ws)).toHaveLength(2);
  });

  it('reconnects once without the hints when the server hangs up on them', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr', 'en'] }, rec.callbacks);
    svc.feedAudio('AAAA');
    seq.sockets[0].fire('open');
    seq.sockets[0].fire('message', frame({ type: 'session.created', session: {} }));
    seq.sockets[0].fire('close');

    expect(seq.sockets).toHaveLength(2);
    const second = seq.sockets[1];
    second.fire('open');
    second.fire('message', frame({ type: 'session.created', session: {} }));
    second.fire('message', frame({ type: 'session.updated', session: {} }));
    await startPromise;

    expect(sessionUpdates(second)[0].session).not.toHaveProperty('languages');
    // The audio fed during the first attempt was not lost with its socket.
    expect(sentFrames(second).filter((m) => m.type === 'input_audio.append')).toHaveLength(1);
    expect(rec.errors).toHaveLength(0);

    // A stale event from the abandoned socket changes nothing.
    seq.sockets[0].fire('close');
    expect(svc.currentState).toBe('streaming');
  });

  it('still reconnects when the server refuses the hints and then hangs up', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);
    const rec = recording();

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr', 'ja'] }, rec.callbacks);
    svc.feedAudio('AAAA');
    const first = seq.sockets[0];
    first.fire('open');
    first.fire('message', frame({ type: 'session.created', session: {} }));
    first.fire('message', frame({
      type: 'error',
      error: { message: 'Invalid language alpha2 code', code: 3001 },
    }));
    // The same-socket retry went out on a socket the server then closed.
    expect(sessionUpdates(first)).toHaveLength(2);
    first.fire('close');

    expect(seq.sockets).toHaveLength(2);
    const second = seq.sockets[1];
    second.fire('open');
    second.fire('message', frame({ type: 'session.created', session: {} }));
    second.fire('message', frame({ type: 'session.updated', session: {} }));
    await startPromise;

    expect(Object.keys(sessionUpdates(second)[0].session).sort()).toEqual([
      'audio_format',
      'target_streaming_delay_ms',
    ]);
    expect(sentFrames(second).filter((m) => m.type === 'input_audio.append')).toHaveLength(1);
    expect(svc.currentState).toBe('streaming');
    expect(rec.errors).toHaveLength(0);
  });

  it('fails when the reconnect after a refusal is refused or hung up on as well', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, recording().callbacks);
    seq.sockets[0].fire('open');
    seq.sockets[0].fire('message', frame({ type: 'session.created', session: {} }));
    seq.sockets[0].fire('message', frame({ type: 'error', error: { message: 'no hints', code: 1 } }));
    seq.sockets[0].fire('close');
    seq.sockets[1].fire('open');
    seq.sockets[1].fire('message', frame({ type: 'session.created', session: {} }));
    seq.sockets[1].fire('message', frame({ type: 'error', error: { message: 'no session', code: 2 } }));

    await expect(startPromise).rejects.toThrow(/no session/);
    expect(seq.sockets).toHaveLength(2);
    expect(sessionUpdates(seq.sockets[1])).toHaveLength(1);
  });

  it('gives up when the reconnect is hung up on too', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);

    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, recording().callbacks);
    seq.sockets[0].fire('open');
    seq.sockets[0].fire('close');
    seq.sockets[1].fire('open');
    seq.sockets[1].fire('close');

    await expect(startPromise).rejects.toThrow(/closed before session/);
    expect(seq.sockets).toHaveLength(2);
  });

  it('does not reconnect for a socket that never got to send hints', async () => {
    const seq = createFakeWsSequence();
    const svc = new VoxtralRealtimeClient(seq.factory);

    // Closed before open — a refused key, a dead network. Not the hints.
    const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, recording().callbacks);
    seq.sockets[0].fire('close');

    await expect(startPromise).rejects.toThrow(/closed before session/);
    expect(seq.sockets).toHaveLength(1);
  });

  it('sends audio anyway when session.updated never comes, and survives a late refusal', async () => {
    jest.useFakeTimers();
    try {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, rec.callbacks);
      svc.feedAudio('AAAA');
      fake.ws.fire('open');
      fake.ws.fire('message', frame({ type: 'session.created', session: {} }));
      jest.advanceTimersByTime(1_000);
      await startPromise;

      expect(svc.currentState).toBe('streaming');
      expect(sentFrames(fake.ws).filter((m) => m.type === 'input_audio.append')).toHaveLength(1);

      // The refusal arrives after audio: too late to retry, and not fatal —
      // the session runs on its defaults.
      fake.ws.fire('message', frame({ type: 'error', error: { message: 'bad language', code: 1 } }));
      expect(rec.errors).toHaveLength(0);
      expect(svc.currentState).toBe('streaming');

      // That licence is spent: the next error is a real one.
      fake.ws.fire('message', frame({ type: 'error', error: { message: 'Server overload', code: 2 } }));
      expect(rec.errors).toHaveLength(1);
      expect(svc.currentState).toBe('closed');
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the socket on the documented "fields cannot be changed" refusal', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec, { sessionMode: true });

    fake.ws.fire('message', frame({
      type: 'error',
      error: { message: 'Session fields cannot be changed after audio has started.', code: 1 },
    }));

    expect(rec.errors).toHaveLength(0);
    expect(svc.currentState).toBe('streaming');
    fake.ws.fire('message', frame({ type: 'transcription.text.delta', text: 'still here' }));
    expect(rec.partials).toEqual(['still here']);
  });

  it('once words arrive, an error is no longer taken for a refused hint', async () => {
    jest.useFakeTimers();
    try {
      const fake = createFakeWs();
      const svc = new VoxtralRealtimeClient(fake.factory);
      const rec = recording();

      const startPromise = svc.start({ apiKey: 'sk', languages: ['fr'] }, rec.callbacks);
      fake.ws.fire('open');
      fake.ws.fire('message', frame({ type: 'session.created', session: {} }));
      jest.advanceTimersByTime(1_000);
      await startPromise;

      fake.ws.fire('message', frame({ type: 'transcription.text.delta', text: 'bonjour' }));
      fake.ws.fire('message', frame({ type: 'error', error: { message: 'Server overload', code: 2 } }));

      expect(rec.errors).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reads an object-valued error message instead of reporting code only', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);

    const startPromise = svc.start({ apiKey: 'sk' }, recording().callbacks);
    fake.ws.fire('open');
    fake.ws.fire('message', frame({
      type: 'error',
      error: { message: { detail: 'extra_forbidden' }, code: 3001 },
    }));

    await expect(startPromise).rejects.toThrow(/extra_forbidden/);
  });
});

describe('VoxtralRealtimeClient — language tag', () => {
  it('reads audio_language from transcription.language', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec);

    fake.ws.fire('message', frame({ type: 'transcription.language', audio_language: 'fr' }));
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'bonjour' }));

    expect(rec.finals).toEqual([{ text: 'bonjour', language: 'fr' }]);
  });

  it('still reads the old `language` spelling of that event', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec);

    fake.ws.fire('message', frame({ type: 'transcription.language', language: 'es' }));
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'hola' }));

    expect(rec.finals).toEqual([{ text: 'hola', language: 'es' }]);
  });

  it('reads the language carried on transcription.done, and prefers it', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec);

    fake.ws.fire('message', frame({ type: 'transcription.language', audio_language: 'es' }));
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'bonjour', language: 'fr' }));

    expect(rec.finals).toEqual([{ text: 'bonjour', language: 'fr' }]);
  });

  it('a null language on transcription.done leaves the earlier reading standing', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec);

    fake.ws.fire('message', frame({ type: 'transcription.language', audio_language: 'es' }));
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'hola', language: null }));

    expect(rec.finals).toEqual([{ text: 'hola', language: 'es' }]);
  });

  it('hands the done language to closeSegment() without leaking it into the next segment', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    await handshake(fake, svc, rec, { sessionMode: true });

    fake.ws.fire('message', frame({ type: 'transcription.text.delta', text: 'bonjour' }));
    const first = svc.closeSegment();
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'Bonjour.', language: 'fr' }));
    await expect(first.final).resolves.toEqual({ text: 'Bonjour.', language: 'fr' });

    fake.ws.fire('message', frame({ type: 'transcription.text.delta', text: 'hello' }));
    const second = svc.closeSegment();
    expect(second.language).toBeUndefined();
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'Hello.' }));
    await expect(second.final).resolves.toEqual({ text: 'Hello.', language: undefined });
  });
});

describe('VoxtralRealtimeClient — events it does not use', () => {
  it('ignores flush_done and turn.* without taking them for a segment end', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    clearLogs();
    await handshake(fake, svc, rec, { sessionMode: true });

    fake.ws.fire('message', frame({ type: 'transcription.text.delta', text: 'one two' }));
    const closing = svc.closeSegment();
    for (const type of [
      'transcription.flush_done',
      'turn.start',
      'turn.eager_end',
      'turn.resume',
      'turn.end',
      'transcription.segment',
    ]) {
      fake.ws.fire('message', frame({ type, text: 'not a final', time_s: 1 }));
    }

    expect(rec.finals).toHaveLength(0);
    expect(rec.errors).toHaveLength(0);
    expect(svc.currentState).toBe('streaming');
    expect(warnings().filter((m) => m.includes('unknown server event'))).toHaveLength(0);

    // The legacy pair is still what closes a segment.
    expect(sentFrames(fake.ws).filter((m) => m.type === 'input_audio.flush')).toHaveLength(1);
    expect(sentFrames(fake.ws).some((m) => m.type === 'input_audio.flush_now')).toBe(false);
    fake.ws.fire('message', frame({ type: 'transcription.done', text: 'One, two.' }));
    await expect(closing.final).resolves.toMatchObject({ text: 'One, two.' });
  });

  it('logs an unknown event type once, however often it arrives', async () => {
    const fake = createFakeWs();
    const svc = new VoxtralRealtimeClient(fake.factory);
    const rec = recording();
    clearLogs();
    await handshake(fake, svc, rec, { sessionMode: true });

    for (let i = 0; i < 3; i++) {
      fake.ws.fire('message', frame({ type: 'transcription.something_new' }));
    }
    fake.ws.fire('message', frame({ type: 'another.thing' }));

    const unknown = warnings().filter((m) => m.includes('unknown server event'));
    expect(unknown).toHaveLength(2);
    expect(unknown[0]).toContain('transcription.something_new');
    expect(unknown[1]).toContain('another.thing');
    expect(rec.errors).toHaveLength(0);
    expect(svc.currentState).toBe('streaming');
  });
});

describe('voice labels', () => {
  async function session(diarize: boolean) {
    const fake = createFakeWs();
    const client = new VoxtralRealtimeClient(fake.factory);
    const pieces: Array<[string, string | null]> = [];
    const rec = recording();
    const started = client.start(
      { apiKey: 'k', sessionMode: true, languages: ['ja', 'fr'], diarize },
      { ...rec.callbacks, onPiece: (text, voice) => pieces.push([text, voice]) },
    );
    fake.ws.fire('open');
    fake.ws.fire('message', JSON.stringify({ type: 'session.created' }));
    return { fake, client, pieces, started, partials: rec.partials };
  }
  const segment = JSON.stringify({ type: 'transcription.segment', text: 'はい', speaker_id: 'speaker_2' });
  const updated = JSON.stringify({ type: 'session.updated' });

  it('are asked for and handed on with each piece', async () => {
    const s = await session(true);
    s.fake.ws.fire('message', updated);
    await s.started;
    expect(JSON.parse(s.fake.ws.sent[0]).session.diarize).toBe(true);
    s.fake.ws.fire('message', segment);
    expect(s.pieces).toEqual([['はい', 'speaker_2']]);
    expect(s.partials).toEqual(['はい']);
    s.client.cancel();
  });

  it('are neither asked for nor read otherwise', async () => {
    const s = await session(false);
    s.fake.ws.fire('message', updated);
    await s.started;
    expect(JSON.parse(s.fake.ws.sent[0]).session).not.toHaveProperty('diarize');
    s.fake.ws.fire('message', segment);
    expect(s.pieces).toEqual([]);
    s.client.cancel();
  });

  it('are done without when the server refuses them', async () => {
    const s = await session(true);
    s.fake.ws.fire('message', JSON.stringify({ type: 'error', error: { message: 'no diarize' } }));
    expect(JSON.parse(s.fake.ws.sent[1]).session).not.toHaveProperty('diarize');
    s.fake.ws.fire('message', updated);
    await s.started;
    s.fake.ws.fire('message', JSON.stringify({ type: 'transcription.text.delta', text: 'はい' }));
    expect(s.pieces).toEqual([['はい', null]]);
    s.client.cancel();
  });
});
