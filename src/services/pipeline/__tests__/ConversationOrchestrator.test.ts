import { ConversationOrchestrator } from '../ConversationOrchestrator';
import type {
  AudioCapture,
  OrchestratorConfig,
  VoxtralLike,
  TranslatorLike,
  TTSLike,
  TTSSpeakOutcome,
  VadLike,
} from '../contracts';
import { useConversationStore } from '../../../store/conversationStore';
import { getAudioLevel, resetAudioLevel } from '../../audio/audioLevelBus';
import { clearLogs, exportLogsAsText, log } from '../../log/logStore';
import {
  DEFAULT_VOXTRAL_REALTIME_MODEL,
  VOXTRAL_REALTIME_LEGACY,
} from '../../stt/VoxtralRealtimeClient';

/** One 512-sample VAD frame of a sine at `amplitude` (0..1), base64 PCM16. */
function pcmFrame(amplitude: number): string {
  const pcm = new Int16Array(512);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = Math.round(amplitude * 32767 * Math.sin(i * 0.19));
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// ── Helper mocks ─────────────────────────────────────────────────────────────

interface VoxtralCallbacks {
  onPartial: (text: string) => void;
  onFinal: (text: string, language?: string) => void;
  onError: (err: Error) => void;
}

type FlushResolver = (result: { text: string; language?: string }) => void;

/** `closeSegment` is optional on VoxtralLike because push-to-talk clients do
 *  not have one; this harness always supplies it, so the hands-free tests can
 *  read what it was called with. */
type MockVoxtral = jest.Mocked<VoxtralLike> & {
  closeSegment: jest.MockedFunction<NonNullable<VoxtralLike['closeSegment']>>;
};

function makeMocks() {
  const audioCapture: jest.Mocked<AudioCapture> = {
    hasPermission: jest.fn().mockResolvedValue(true),
    requestPermission: jest.fn().mockResolvedValue(true),
    startStreaming: jest.fn(),
    stopStreaming: jest.fn().mockResolvedValue(undefined),
  };

  let voxtralCallbacks: VoxtralCallbacks | null = null;
  let flushResolver: FlushResolver | null = null;
  let flushRejecter: ((err: Error) => void) | null = null;
  let flushInFlight: Promise<{ text: string; language?: string }> | null = null;
  // Mirrors the real client's accumulator: partials build it up, and
  // closeSegment hands it over and clears it.
  let accumulated = '';
  let accumulatedLang: string | undefined;

  const voxtral: MockVoxtral = {
    start: jest.fn().mockImplementation(async (_opts, cbs: VoxtralCallbacks) => {
      voxtralCallbacks = cbs;
    }),
    feedAudio: jest.fn(),
    end: jest.fn().mockResolvedValue(undefined),
    cancel: jest.fn(),
    endSession: jest.fn().mockResolvedValue(undefined),
    resetUtterance: jest.fn().mockImplementation(() => {
      accumulated = '';
      accumulatedLang = undefined;
    }),
    closeSegment: jest.fn().mockImplementation(() => {
      // Mirrors the real client: the text already streamed is handed back
      // synchronously and the accumulator is emptied, while the server's own
      // transcript for the same segment arrives later. Closing while a close is
      // outstanding JOINS it — one transcription.done answers both callers,
      // which is what lets the orchestrator close early on a guess and then ask
      // again for real without bookkeeping.
      const textSoFar = accumulated;
      const language = accumulatedLang;
      if (flushInFlight) return { textSoFar, language, final: flushInFlight };
      accumulated = '';
      accumulatedLang = undefined;
      flushInFlight = new Promise<{ text: string; language?: string }>((resolve, reject) => {
        flushResolver = resolve;
        flushRejecter = reject;
      });
      return { textSoFar, language, final: flushInFlight };
    }),
  };

  const ttsCalls: { text: string; language: string }[] = [];
  const tts: jest.Mocked<TTSLike> = {
    init: jest.fn().mockResolvedValue(undefined),
    prewarm: jest.fn(),
    presetVoice: jest.fn(),
    speakChunk: jest
      .fn()
      .mockImplementation((text: string, language: string, onStart?: () => void) => {
        ttsCalls.push({ text, language });
        onStart?.();
        return Promise.resolve<TTSSpeakOutcome>('spoken');
      }),
    stop: jest.fn(),
  };

  const translator: jest.Mocked<TranslatorLike> = {
    prewarm: jest.fn().mockResolvedValue(undefined),
    translateStream: jest.fn(),
  };

  let vadStart: (() => void) | null = null;
  let vadEnd: ((lastSpeechAt: number) => void) | null = null;
  let vadPause: ((lastSpeechAt: number) => void) | null = null;
  let vadResume: (() => void) | null = null;
  const vad: jest.Mocked<VadLike> = {
    initialize: jest.fn().mockResolvedValue(undefined),
    feedFrame: jest.fn(),
    subscribe: jest.fn().mockImplementation((onStart, onEnd, onPause, onResume) => {
      vadStart = onStart;
      vadEnd = onEnd;
      vadPause = onPause ?? null;
      vadResume = onResume ?? null;
      return () => {
        vadStart = null; vadEnd = null; vadPause = null; vadResume = null;
      };
    }),
    setActive: jest.fn(),
    resetState: jest.fn(),
    endUtterance: jest.fn(),
    destroy: jest.fn(),
  };

  return {
    audioCapture,
    voxtral,
    tts,
    translator,
    ttsCalls,
    vad,
    fireVoxtralPartial: (text: string, lang?: string) => {
      accumulated = text;
      if (lang !== undefined) accumulatedLang = lang;
      voxtralCallbacks?.onPartial(text);
    },
    /**
     * One transcription.text.delta, appended — which is what the wire actually
     * carries. `fireVoxtralPartial` above sets the whole accumulator at once,
     * matching the shape of the onPartial callback (always the full text so
     * far) rather than the shape of the accumulator underneath it. The
     * difference is invisible until something is left in there between
     * utterances, which is precisely the bug worth testing.
     */
    fireVoxtralDelta: (text: string, lang?: string) => {
      accumulated += text;
      if (lang !== undefined) accumulatedLang = lang;
      voxtralCallbacks?.onPartial(accumulated);
    },
    fireVoxtralFinal: (text: string, lang?: string) => voxtralCallbacks?.onFinal(text, lang),
    fireVoxtralError: (msg: string) => voxtralCallbacks?.onError(new Error(msg)),
    fireVadStart: () => vadStart?.(),
    fireVadEnd: (lastSpeechAt = Date.now()) => vadEnd?.(lastSpeechAt),
    fireVadPause: (lastSpeechAt = Date.now()) => vadPause?.(lastSpeechAt),
    fireVadResume: () => vadResume?.(),
    resolveFlush: (text: string, language?: string) => {
      // Deliberately does NOT clear the accumulator, because the real client
      // does not: closeSegment already emptied it, and anything in there now
      // arrived AFTER the close and belongs to whoever speaks next. See the
      // comment on transcription.done in VoxtralRealtimeClient — wiping it
      // here is described there as the way a late answer eats the next
      // speaker's opening words, and a mock that wipes it cannot show the bug.
      flushResolver?.({ text, language });
      flushResolver = null;
      flushRejecter = null;
      flushInFlight = null;
    },
    rejectFlush: (message: string) => {
      flushRejecter?.(new Error(message));
      flushResolver = null;
      flushRejecter = null;
      flushInFlight = null;
    },
  };
}

beforeEach(() => {
  resetAudioLevel();
  useConversationStore.getState().clear();
  useConversationStore.getState().setMode('ptt');
  useConversationStore.getState().setHfActiveSpeaker(null);
  useConversationStore.getState().setHfUnroutedSpeaker(null);
});

// ── PTT tests ─────────────────────────────────────────────────────────────────

describe('ConversationOrchestrator (PTT)', () => {
  it('refuses beginTurn without configure() (missing api key)', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    await expect(
      o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' }),
    ).rejects.toThrow(/missing API key/i);
  });

  it('starts in idle, transitions through recording → transcribing → translating → idle', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    expect(o.getState()).toBe('idle');

    const turnPromise = o.beginTurn({
      speakerId: 'person_a',
      sourceLang: 'es',
      targetLang: 'en',
    });
    await Promise.resolve();

    expect(m.audioCapture.startStreaming).toHaveBeenCalledTimes(1);
    expect(m.voxtral.start).toHaveBeenCalledTimes(1);
    expect(o.getState()).toBe('recording');

    m.fireVoxtralPartial('hola');
    m.fireVoxtralPartial('hola mundo');
    expect(useConversationStore.getState().turns[0].sourceText).toBe('hola mundo');

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('Hello world.');
      args.onDone('Hello world.');
    });

    await o.endTurn();
    expect(m.audioCapture.stopStreaming).toHaveBeenCalled();
    expect(m.voxtral.end).toHaveBeenCalled();

    m.fireVoxtralFinal('hola mundo');
    await turnPromise;

    expect(o.getState()).toBe('idle');
    expect(m.translator.translateStream).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'sk',
        sourceText: 'hola mundo',
        sourceLang: 'es',
        targetLang: 'en',
        model: 'mistral-small-latest',
      }),
    );
    expect(m.ttsCalls).toEqual([{ text: 'Hello world.', language: 'en' }]);
    // person_a spoke, so the sentence is for person_b. The speech service is
    // told: with "translation in the earphone" on, that decides the output.
    expect(m.tts.speakChunk).toHaveBeenLastCalledWith('Hello world.', 'en', undefined, 'person_b');
    const state = useConversationStore.getState();
    expect(state.turns[0].stage).toBe('done');
    expect(state.turns[0].translatedText).toBe('Hello world.');
    expect(state.activeTurnId).toBeNull();
  });

  it('clears activeTurnId after empty-transcription turn', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    expect(useConversationStore.getState().activeTurnId).not.toBeNull();
    await o.endTurn();
    m.fireVoxtralFinal('   ');
    await turnPromise;

    expect(useConversationStore.getState().activeTurnId).toBeNull();
  });

  it('queues multiple TTS chunks and awaits all before completing', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const ttsResolvers: Array<() => void> = [];
    m.tts.speakChunk.mockImplementation((text, language) => {
      m.ttsCalls.push({ text, language });
      return new Promise<TTSSpeakOutcome>((resolve) => {
        ttsResolvers.push(() => resolve('spoken'));
      });
    });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('First sentence.');
      args.onSentence('Second sentence.');
      args.onDone('First sentence. Second sentence.');
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('texto fuente');

    await new Promise((r) => setTimeout(r, 0));
    expect(m.ttsCalls).toHaveLength(2);
    expect(o.getState()).toBe('speaking');

    ttsResolvers.forEach((r) => r());
    await turnPromise;
    expect(o.getState()).toBe('idle');
    expect(useConversationStore.getState().turns[0].stage).toBe('done');
  });

  it('marks turn as error and releases lock on translator failure', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onError(new Error('HTTP 401: Authentication failed'));
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await turnPromise;

    expect(o.getState()).toBe('idle');
    const turn = useConversationStore.getState().turns[0];
    expect(turn.stage).toBe('error');
    expect(turn.errorMessage).toContain('401');
  });

  it('fails turn cleanly when Voxtral fires an error mid-recording', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    expect(o.getState()).toBe('recording');

    m.fireVoxtralError('WebSocket closed unexpectedly');
    await turnPromise;

    expect(o.getState()).toBe('idle');
    expect(useConversationStore.getState().turns[0].stage).toBe('error');
  });

  it('handles empty transcription as a clean no-op turn', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('   ');
    await turnPromise;

    expect(m.translator.translateStream).not.toHaveBeenCalled();
    expect(m.tts.speakChunk).not.toHaveBeenCalled();
    expect(useConversationStore.getState().turns[0].stage).toBe('done');
  });

  it('rejects a second beginTurn while a turn is in flight', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const t1 = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();

    const t2 = o.beginTurn({ speakerId: 'person_b', sourceLang: 'en', targetLang: 'es' });
    await Promise.resolve();

    expect(m.audioCapture.startStreaming).toHaveBeenCalledTimes(1);

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('done.');
      args.onDone('done.');
    });
    await o.endTurn();
    m.fireVoxtralFinal('algo');
    await t1;
    await t2;
  });

  it('prewarm() initializes TTS and pings translator', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    await o.prewarm();
    expect(m.tts.init).toHaveBeenCalled();
    expect(m.translator.prewarm).toHaveBeenCalledWith({
      apiKey: 'sk',
      model: 'mistral-small-latest',
    });
  });

  it('cancelTurn aborts an in-flight turn quietly (done, no error, no notice)', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();

    await o.cancelTurn();
    await turnPromise;

    expect(m.voxtral.cancel).toHaveBeenCalled();
    expect(m.tts.stop).toHaveBeenCalled();
    expect(o.getState()).toBe('idle');
    const state = useConversationStore.getState();
    // User intent is not a failure: no error stage (would fire the error
    // haptic), no notice pane.
    expect(state.turns[0].stage).toBe('done');
    expect(state.notices.person_a).toBeNull();
  });

  it('cancelTurn stays quiet when the aborted translation reports the abort', async () => {
    const m = makeMocks();
    // Like the real translator: an aborted stream answers on onError, at
    // once, while cancelTurn is still waiting for the microphone to stop.
    m.translator.translateStream.mockImplementation(
      (args) =>
        new Promise<void>((resolve) => {
          args.onDelta?.('Hello wor');
          args.signal?.addEventListener('abort', () => {
            args.onError(new Error('Translation cancelled'));
            resolve();
          });
        }),
    );
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await Promise.resolve();
    m.fireVoxtralFinal('hola mundo');
    await Promise.resolve();
    expect(useConversationStore.getState().turns[0].stage).toBe('translating');

    await o.cancelTurn();
    await turnPromise;

    expect(o.getState()).toBe('idle');
    const state = useConversationStore.getState();
    expect(state.turns[0].stage).toBe('done');
    expect(state.turns[0].translatedText).toBe('Hello wor');
    // Stopped, not failed: no error mark, and the text is not flagged as cut.
    expect(state.errorMark).toBeNull();
    expect(state.turns[0].translationIncomplete).toBeUndefined();
    expect(state.notices.person_a).toBeNull();

    // The guard belongs to that turn only: the next failure is still one.
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onError(new Error('HTTP 500: service error'));
    });
    const next = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await Promise.resolve();
    m.fireVoxtralFinal('otra vez');
    await next;
    expect(useConversationStore.getState().turns[1].stage).toBe('error');
  });

  it('surfaces a speaker-side notice when the turn fails (humanized, keyed)', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onError(new Error('HTTP 401: Authentication failed (check API key).'));
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await turnPromise;

    const state = useConversationStore.getState();
    // The owner spoke and the key is the owner's to fix: the notice lands on
    // their half as a key — the UI renders it in their language; raw text
    // stays in the log — with the action the UI can offer beside it.
    expect(state.notices.person_a).toEqual({
      key: 'keyInvalid',
      kind: 'error',
      action: 'parlySettings',
    });
    expect(state.notices.person_b).toBeNull();
  });

  it('sends a problem only the owner can fix to the owner, whoever spoke', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onError(new Error('HTTP 402: You need a subscription to access this API.'));
    });

    // The guest speaks; the account behind the phone has no credit.
    const turnPromise = o.beginTurn({ speakerId: 'person_b', sourceLang: 'ja', targetLang: 'fr' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('こんにちは');
    await turnPromise;

    const state = useConversationStore.getState();
    expect(state.notices.person_a).toEqual({
      key: 'noApiAccess',
      kind: 'error',
      action: 'parlySettings',
    });
    // The guest is never told to open settings on a phone that is not theirs.
    expect(state.notices.person_b).toEqual({ key: 'ownerAttention', kind: 'info' });
    // The error mark belongs to the half that spoke, and only to it.
    expect(state.errorMark).toEqual({ speakerId: 'person_b', turnId: state.turns[0].id });
  });

  it('keeps what the speaker said on a failed turn, and flags a translation cut short', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onDelta?.('Hello, I would');
      args.onError(new Error('Translation request failed: TypeError: Network request failed'));
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('hola, quisiera una mesa para dos');
    await turnPromise;

    const state = useConversationStore.getState();
    const turn = state.turns[0];
    expect(turn.stage).toBe('error');
    expect(turn.sourceText).toBe('hola, quisiera una mesa para dos');
    expect(turn.translatedText).toBe('Hello, I would');
    expect(turn.translationIncomplete).toBe(true);
    // Pressing again is the fix, so this one stays with the speaker.
    expect(state.notices.person_a).toEqual({ key: 'connectionDropped', kind: 'error' });
    expect(state.notices.person_b).toBeNull();
  });

  it('the next turn from either person takes down the notices and the error mark', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementationOnce(async (args) => {
      args.onError(new Error('HTTP 503: Mistral service error.'));
    });
    const failed = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await failed;
    expect(useConversationStore.getState().notices.person_a).not.toBeNull();
    expect(useConversationStore.getState().errorMark).not.toBeNull();

    // The OTHER person answers: the owner's old notice must not sit under it.
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hola.');
      args.onDone('Hola.');
    });
    const next = o.beginTurn({ speakerId: 'person_b', sourceLang: 'en', targetLang: 'es' });
    await Promise.resolve();
    expect(useConversationStore.getState().notices.person_a).toBeNull();
    expect(useConversationStore.getState().errorMark).toBeNull();
    await o.endTurn();
    m.fireVoxtralFinal('hello');
    await next;
    // The failed turn itself is still in the thread.
    expect(useConversationStore.getState().turns[0].stage).toBe('error');
  });

  it('empty transcript sets a quiet didntCatch notice for the speaker', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_b', sourceLang: 'en', targetLang: 'es' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('   ');
    await turnPromise;

    expect(useConversationStore.getState().notices.person_b).toEqual({
      key: 'didntCatch',
      kind: 'info',
    });
  });

  it('says nothing at all rather than speak a transcript in the wrong language', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    // French was selected and held; Voxtral answered in Han characters. That
    // is not a French sentence rendered badly, it is the wrong sentence.
    m.fireVoxtralFinal('你好我很好谢谢');
    await turnPromise;

    // Nothing was translated and nothing was spoken — the two things that
    // would have carried the mistake to the listener.
    expect(m.translator.translateStream).not.toHaveBeenCalled();
    expect(m.tts.speakChunk).not.toHaveBeenCalled();

    // And the speaker, who can act on it, is told plainly.
    expect(useConversationStore.getState().notices.person_a).toEqual({
      key: 'didntCatch',
      kind: 'info',
    });
  });

  it('still translates an ordinary sentence in the language that was selected', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal("bonjour, je voudrais un café s'il vous plaît");
    await turnPromise;

    // The guard must be invisible to everybody speaking the language they
    // chose — which is everybody, almost always.
    expect(m.translator.translateStream).toHaveBeenCalled();
    expect(useConversationStore.getState().notices.person_a).toBeNull();
  });

  it('a fresh press clears the speaker\'s previous notice', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });
    useConversationStore.getState().setNotice('person_a', { key: 'generic', kind: 'error' });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    expect(useConversationStore.getState().notices.person_a).toBeNull();

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello world.');
      args.onDone('Hello world.');
    });
    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await turnPromise;
  });

  it('denied mic permission never starts a turn and tells the owner how to fix it', async () => {
    const m = makeMocks();
    m.audioCapture.hasPermission.mockResolvedValue(false);
    m.audioCapture.requestPermission.mockResolvedValue(false);
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    await o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });

    expect(m.audioCapture.startStreaming).not.toHaveBeenCalled();
    expect(useConversationStore.getState().turns).toHaveLength(0);
    expect(useConversationStore.getState().notices.person_a).toEqual({
      key: 'micPermission',
      kind: 'info',
      action: 'phoneSettings',
    });
    expect(useConversationStore.getState().notices.person_b).toBeNull();
    expect(o.getState()).toBe('idle');
  });

  it('a guest pressing without mic permission is not sent to the phone\'s settings', async () => {
    const m = makeMocks();
    m.audioCapture.hasPermission.mockResolvedValue(false);
    m.audioCapture.requestPermission.mockResolvedValue(false);
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    await o.beginTurn({ speakerId: 'person_b', sourceLang: 'en', targetLang: 'es' });

    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({
      key: 'micPermission',
      kind: 'info',
      action: 'phoneSettings',
    });
    expect(notices.person_b).toEqual({ key: 'ownerAttention', kind: 'info' });
  });

  it('tells the owner which voice to install, and the listening guest why it is quiet', async () => {
    const m = makeMocks();
    m.tts.speakChunk.mockResolvedValue('no-voice');
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('こんにちは。');
      args.onDone('こんにちは。');
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'ja' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('bonjour');
    await turnPromise;

    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({
      key: 'noVoiceOwner',
      kind: 'info',
      action: 'ttsSettings',
      lang: 'ja',
    });
    expect(notices.person_b).toEqual({ key: 'noVoice', kind: 'info', lang: 'ja' });
  });

  it('streams translation deltas into translatedText before any sentence completes', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onDelta?.('Hel');
      // Second delta inside the throttle window is allowed to be skipped;
      // what matters is text is visible LONG before the sentence boundary.
      expect(useConversationStore.getState().turns[0].translatedText).toBe('Hel');
      args.onSentence('Hello world.');
      args.onDone('Hello world.');
    });

    const turnPromise = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await turnPromise;

    expect(useConversationStore.getState().turns[0].translatedText).toBe('Hello world.');
  });

  it('fires speculative TTS prewarm at beginTurn AND on first translation token', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('Hi.');
      args.onDone('Hi.');
    });

    const t = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    expect(m.tts.prewarm).toHaveBeenCalledWith('en');

    await o.endTurn();
    m.fireVoxtralFinal('hola');
    await t;

    expect(m.tts.prewarm).toHaveBeenCalledTimes(2);
  });
});

// ── Hands-free tests ──────────────────────────────────────────────────────────

describe('ConversationOrchestrator (hands-free)', () => {
  function makeHfOrchestrator() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });
    return { m, o };
  }

  async function enableHf(m: ReturnType<typeof makeMocks>, o: ConversationOrchestrator) {
    const enablePromise = o.enableHandsFree('es', 'en');
    await enablePromise;
    return enablePromise;
  }

  it('enables HF: initializes VAD, starts audio and Voxtral session', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    expect(m.vad.initialize).toHaveBeenCalledTimes(1);
    expect(m.audioCapture.startStreaming).toHaveBeenCalledTimes(1);
    expect(m.voxtral.start).toHaveBeenCalledWith(
      expect.objectContaining({ sessionMode: true }),
      expect.any(Object),
    );
    expect(m.vad.subscribe).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().mode).toBe('hf');
    expect(o.isHandsFreeActive()).toBe(true);
  });

  it('denied mic permission never enables HF and says so on both halves', async () => {
    const { m, o } = makeHfOrchestrator();
    m.audioCapture.hasPermission.mockResolvedValue(false);
    m.audioCapture.requestPermission.mockResolvedValue(false);

    await o.enableHandsFree('es', 'en');

    expect(m.audioCapture.startStreaming).not.toHaveBeenCalled();
    expect(m.voxtral.start).not.toHaveBeenCalled();
    expect(m.vad.initialize).not.toHaveBeenCalled();
    expect(o.isHandsFreeActive()).toBe(false);
    expect(useConversationStore.getState().mode).toBe('ptt');
    expect(useConversationStore.getState().notices.person_a).toEqual({
      key: 'micPermission',
      kind: 'info',
      action: 'phoneSettings',
    });
    // Nobody spoke, so the guest is told too — but not to change settings.
    expect(useConversationStore.getState().notices.person_b).toEqual({
      key: 'ownerAttention',
      kind: 'info',
    });
  });

  it('does not stay in hands-free when the session cannot open, and says so', async () => {
    const { m, o } = makeHfOrchestrator();
    m.voxtral.start.mockRejectedValueOnce(
      new Error('Voxtral handshake failed: WebSocket closed before session.created (code=1006)'),
    );

    await o.enableHandsFree('es', 'en');

    expect(o.isHandsFreeActive()).toBe(false);
    expect(useConversationStore.getState().mode).toBe('ptt');
    // The VAD was never armed against a session that does not exist.
    expect(m.vad.subscribe).not.toHaveBeenCalled();
    expect(m.audioCapture.stopStreaming).toHaveBeenCalled();
    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({ key: 'hfStopped', kind: 'error' });
    expect(notices.person_b).toEqual({ key: 'hfStopped', kind: 'error' });
  });

  it('names the real cause to the owner when hands-free cannot start for lack of credit', async () => {
    const { m, o } = makeHfOrchestrator();
    m.voxtral.start.mockRejectedValueOnce(
      new Error('WebSocket error: message="Expected HTTP 101 response but was \'402 Payment Required\'"'),
    );

    await o.enableHandsFree('es', 'en');

    expect(useConversationStore.getState().mode).toBe('ptt');
    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({
      key: 'noApiAccess',
      kind: 'error',
      action: 'parlySettings',
    });
    expect(notices.person_b).toEqual({ key: 'ownerAttention', kind: 'info' });
  });

  it('says on both halves that listening is paused offline, and takes it down on resume', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    await o.pauseHandsFree();
    const paused = useConversationStore.getState().notices;
    expect(paused.person_a).toEqual({ key: 'hfPaused', kind: 'info' });
    expect(paused.person_b).toEqual({ key: 'hfPaused', kind: 'info' });

    await o.resumeHandsFree();
    const resumed = useConversationStore.getState().notices;
    expect(resumed.person_a).toBeNull();
    expect(resumed.person_b).toBeNull();
    expect(o.isHandsFreePaused()).toBe(false);
    await o.disableHandsFree();
  });

  it('drops hands-free out loud when the microphone will not restart after an outage', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);
    await o.pauseHandsFree();

    m.audioCapture.startStreaming.mockImplementationOnce(() => {
      throw new Error('AudioRecord init failed');
    });
    await o.resumeHandsFree();

    // Never "resumed" over a dead microphone: the mode is honest again.
    expect(o.isHandsFreeActive()).toBe(false);
    expect(o.isHandsFreePaused()).toBe(false);
    expect(useConversationStore.getState().mode).toBe('ptt');
    const { notices } = useConversationStore.getState();
    expect(notices.person_a?.kind).toBe('error');
    expect(notices.person_b?.kind).toBe('error');
  });

  it('waits out an outage instead of reconnecting into it, then reconnects on resume', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);
    await o.pauseHandsFree();

    // The socket dies with the network. Reconnecting now could only fail,
    // and failing would switch hands-free off.
    m.fireVoxtralError('WebSocket closed unexpectedly (code=1006)');
    await new Promise<void>((r) => setTimeout(r, 600));
    expect(m.voxtral.start).toHaveBeenCalledTimes(1);
    expect(o.isHandsFreeActive()).toBe(true);

    await o.resumeHandsFree();
    expect(m.voxtral.start).toHaveBeenCalledTimes(2);
    expect(o.isHandsFreeActive()).toBe(true);
    expect(m.vad.setActive).toHaveBeenLastCalledWith(true);
    await o.disableHandsFree();
  });

  it('waits out a second outage on the reconnected session too', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // First outage: pause, the socket dies, resume reconnects.
    await o.pauseHandsFree();
    m.fireVoxtralError('WebSocket closed unexpectedly (code=1006)');
    await o.resumeHandsFree();
    expect(m.voxtral.start).toHaveBeenCalledTimes(2);

    // Second outage, now on the session the reconnect opened.
    await o.pauseHandsFree();
    m.fireVoxtralError('WebSocket closed unexpectedly (code=1006)');
    await new Promise<void>((r) => setTimeout(r, 600));
    expect(o.isHandsFreeActive()).toBe(true);
    expect(useConversationStore.getState().notices.person_a?.key).toBe('hfPaused');

    await o.resumeHandsFree();
    expect(m.voxtral.start).toHaveBeenCalledTimes(3);
    expect(o.isHandsFreeActive()).toBe(true);
    expect(useConversationStore.getState().mode).toBe('hf');
    await o.disableHandsFree();
  });

  it('gives up on a session that keeps dying without hearing anything, and says so', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // Three reconnects are tried; the fourth death in a row ends it.
    for (let i = 0; i < 3; i++) {
      m.fireVoxtralError('WebSocket closed unexpectedly (code=1006)');
      await new Promise<void>((r) => setTimeout(r, 600));
      expect(o.isHandsFreeActive()).toBe(true);
    }
    expect(m.voxtral.start).toHaveBeenCalledTimes(4);
    m.fireVoxtralError('WebSocket closed unexpectedly (code=1006)');
    await new Promise<void>((r) => setTimeout(r, 50));

    expect(o.isHandsFreeActive()).toBe(false);
    expect(m.voxtral.start).toHaveBeenCalledTimes(4);
    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({ key: 'hfStopped', kind: 'error' });
    expect(notices.person_b).toEqual({ key: 'hfStopped', kind: 'error' });
  });

  it('keeps the paused notice when a turn in flight fails during the outage', async () => {
    const { m, o } = makeHfOrchestrator();
    const pending: { fail: (() => void) | null } = { fail: null };
    m.translator.translateStream.mockImplementation(
      (args) =>
        new Promise<void>((resolve) => {
          pending.fail = () => {
            args.onError(new Error('Translation request failed: TypeError: Network request failed'));
            resolve();
          };
        }),
    );
    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    // Long enough for the words themselves to settle the direction, so the
    // turn is in the thread while its translation is still arriving.
    m.resolveFlush('Buenos días, ¿qué tal estás?', 'es');
    await new Promise<void>((r) => setTimeout(r, 50));

    await o.pauseHandsFree();
    expect(pending.fail).not.toBeNull();
    pending.fail?.();
    await new Promise<void>((r) => setTimeout(r, 50));

    const { notices, turns } = useConversationStore.getState();
    expect(turns[0]?.stage).toBe('error');
    // Not "please say it again", into a microphone that is paused.
    expect(notices.person_a).toEqual({ key: 'hfPaused', kind: 'info' });
    expect(notices.person_b).toEqual({ key: 'hfPaused', kind: 'info' });
    await o.disableHandsFree();
  });

  it('says something on both halves when hands-free is refused outright', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });
    const turn = o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });
    await Promise.resolve();
    await Promise.resolve();

    await expect(o.enableHandsFree('es', 'en')).rejects.toThrow(/active PTT turn/);
    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({ key: 'generic', kind: 'error' });
    expect(notices.person_b).toEqual({ key: 'generic', kind: 'error' });

    await o.cancelTurn();
    await turn;
  });

  it('a failed hands-free turn stays an error turn and words its notice for hands-free', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onDelta?.('Hello wor');
      args.onError(new Error('Translation request failed: TypeError: Network request failed'));
    });
    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola mundo', 'es');
    await new Promise<void>(r => setTimeout(r, 50));

    const state = useConversationStore.getState();
    const turn = state.turns.find(t => t.sourceText === 'hola mundo');
    // It used to be put back to 'done' on the way out.
    expect(turn?.stage).toBe('error');
    expect(turn?.translationIncomplete).toBe(true);
    expect(state.errorMark?.speakerId).toBe('person_a');
    // No "press and hold" in a mode where nobody holds anything.
    expect(state.notices.person_a).toEqual({ key: 'connectionDroppedHf', kind: 'error' });
    expect(state.notices.person_b).toBeNull();
    await o.disableHandsFree();
  });

  it('grant-on-request proceeds into hands-free', async () => {
    const { m, o } = makeHfOrchestrator();
    m.audioCapture.hasPermission.mockResolvedValue(false);
    m.audioCapture.requestPermission.mockResolvedValue(true);

    await o.enableHandsFree('es', 'en');

    expect(m.audioCapture.requestPermission).toHaveBeenCalledTimes(1);
    expect(m.audioCapture.startStreaming).toHaveBeenCalledTimes(1);
    expect(o.isHandsFreeActive()).toBe(true);
  });

  it('routes A→B when VAD fires and flush returns lang matching pair A', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();

    // Resolve flush with Spanish text — should route person_a (es) → person_b (en)
    await Promise.resolve();
    m.resolveFlush('hola mundo', 'es');
    await new Promise<void>(r => setTimeout(r, 50));

    const turns = useConversationStore.getState().turns;
    const hfTurn = turns.find(t => t.sourceText === 'hola mundo');
    expect(hfTurn).toBeDefined();
    expect(hfTurn?.speakerId).toBe('person_a');
    expect(hfTurn?.sourceLang).toBe('es');
    expect(hfTurn?.targetLang).toBe('en');
  });

  it('routes B→A when flush returns lang matching pair B', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hola.');
      args.onDone('Hola.');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();

    await Promise.resolve();
    m.resolveFlush('Good morning', 'en');
    await new Promise<void>(r => setTimeout(r, 50));

    const turns = useConversationStore.getState().turns;
    const hfTurn = turns.find(t => t.sourceText === 'Good morning');
    expect(hfTurn).toBeDefined();
    expect(hfTurn?.speakerId).toBe('person_b');
    expect(hfTurn?.sourceLang).toBe('en');
    expect(hfTurn?.targetLang).toBe('es');
  });

  it('ignores an audio tag from outside the pair instead of dropping the utterance on its word', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Great.');
      args.onDone('Great.');
    });
    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();

    await Promise.resolve();
    // Too short for the lexicon to place, and tagged Catalan — which is not in
    // the es/en pair, and is what the tagger says about Spanish when it slips.
    // The tag is no evidence, so this is routed exactly as if it had none.
    m.resolveFlush('Genial.', 'ca');
    await new Promise<void>(r => setTimeout(r, 50));

    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('Genial.');
    expect(turn?.speakerId).toBe('person_a');
    expect(turn?.sourceLang).toBe('es');
    expect(useConversationStore.getState().hfUnroutedSpeaker).toBeNull();
    expect(m.ttsCalls).toEqual([{ text: 'Great.', language: 'en' }]);
    // Hands-free tells the speech service who the listener is, too.
    expect(m.tts.speakChunk).toHaveBeenLastCalledWith(
      'Great.', 'en', expect.any(Function), 'person_b',
    );
  });

  it('never takes an out-of-pair tag as a language to translate from', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('ok');
      args.onDone('ok');
    });
    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('Buongiorno', 'it');
    await new Promise<void>(r => setTimeout(r, 50));

    for (const call of m.translator.translateStream.mock.calls) {
      expect(['es', 'en']).toContain(call[0].sourceLang);
      expect(['es', 'en']).toContain(call[0].targetLang);
    }
    expect(m.translator.translateStream).toHaveBeenCalled();
  });

  it('discards an utterance written in a script neither speaker uses, whatever the tag says', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();

    await Promise.resolve();
    // Tagged as one of the pair, and plainly not written in it.
    m.resolveFlush('Привет, как дела?', 'es');
    await new Promise<void>(r => setTimeout(r, 50));

    const turns = useConversationStore.getState().turns;
    expect(turns).toHaveLength(0);
    expect(useConversationStore.getState().hfUnroutedSpeaker).not.toBeNull();
    expect(m.translator.translateStream).not.toHaveBeenCalled();

    // Nobody can say whose words those were, so both halves get the
    // sentence — and it is still there long after the old 600 ms blink.
    await new Promise<void>(r => setTimeout(r, 700));
    const state = useConversationStore.getState();
    expect(state.notices.person_a).toEqual({ key: 'didntCatchHf', kind: 'info' });
    expect(state.notices.person_b).toEqual({ key: 'didntCatchHf', kind: 'info' });
    expect(state.hfUnroutedSpeaker).not.toBeNull();
    // It holds nothing up: the machine is listening for the next utterance.
    expect(o.getHfState()).toBe('hf-idle');
    await o.disableHandsFree();
    expect(useConversationStore.getState().hfUnroutedSpeaker).toBeNull();
    expect(useConversationStore.getState().notices.person_a).toBeNull();
  });

  it('does not discard a Latin transcript between two languages that do not write in Latin', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('유튜브.');
      args.onDone('유튜브.');
    });
    await o.enableHandsFree('ja', 'ko');

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    // A brand name, transcribed in Latin whoever said it. No tag.
    m.resolveFlush('YouTube');
    await new Promise<void>(r => setTimeout(r, 50));

    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('YouTube');
    expect(['ja', 'ko']).toContain(turn?.sourceLang);
    expect(m.translator.translateStream).toHaveBeenCalled();
  });

  it('still discards a third script between two languages that do not write in Latin', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('ja', 'ko');

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('Привет, как дела?', 'ja');
    await new Promise<void>(r => setTimeout(r, 50));

    expect(useConversationStore.getState().turns).toHaveLength(0);
    expect(m.translator.translateStream).not.toHaveBeenCalled();
  });

  it('lets an in-pair tag decide when the transcript cannot, and checks it before speaking', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Madrid, tomorrow.');
      args.onDone('Madrid, tomorrow.');
    });
    await enableHf(m, o);

    // Somebody has already spoken as person_a, so blind alternation would
    // hand this one to person_b. The tag says otherwise.
    useConversationStore.getState().startTurn({
      id: 'earlier', speakerId: 'person_a', sourceLang: 'es', targetLang: 'en',
      sourceText: 'x', translatedText: 'y', stage: 'done', startedAt: 0,
    });

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('Madrid Barcelona', 'es-ES');
    await new Promise<void>(r => setTimeout(r, 50));

    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('Madrid Barcelona');
    expect(turn?.speakerId).toBe('person_a');
    expect(turn?.targetLang).toBe('en');
  });

  it('uses alternating fallback when no language tag', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('ok');
      args.onDone('ok');
    });

    await enableHf(m, o);

    // First utterance without language tag → defaults to person_a
    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('test utterance', undefined);
    await new Promise<void>(r => setTimeout(r, 100));

    const turns = useConversationStore.getState().turns;
    expect(turns[0].speakerId).toBe('person_a');
  });

  it('routes by the transcript when the audio language tag is wrong (same-language echo fix)', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hi, how are you doing?');
      args.onDone('Hi, how are you doing?');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    // Voxtral mis-tags clearly-Spanish speech as English. Trusting the tag
    // would translate en→es and parrot the Spanish back at the speaker —
    // the transcript's own language must win.
    m.resolveFlush('Hola, ¿qué tal estás?', 'en');
    await new Promise<void>(r => setTimeout(r, 50));

    const hfTurn = useConversationStore
      .getState()
      .turns.find(t => t.sourceText === 'Hola, ¿qué tal estás?');
    expect(hfTurn).toBeDefined();
    expect(hfTurn?.speakerId).toBe('person_a');
    expect(hfTurn?.sourceLang).toBe('es');
    expect(hfTurn?.targetLang).toBe('en');
    const call = m.translator.translateStream.mock.calls[0][0];
    expect(call.sourceLang).toBe('es');
    expect(call.targetLang).toBe('en');
  });

  it('routes by the transcript when the tag is missing instead of blindly alternating', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('ok');
      args.onDone('ok');
    });

    await enableHf(m, o);

    // Turn 1: Spanish, tagged — routes person_a and completes.
    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola mundo', 'es');
    await new Promise<void>(r => setTimeout(r, 350)); // turn + 250 ms cooldown

    // Turn 2: the SAME person keeps talking, tag missing. Blind alternation
    // would flip to person_b (en→es) and parrot the Spanish; the transcript
    // keeps it person_a.
    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('Muy bien, gracias', undefined);
    await new Promise<void>(r => setTimeout(r, 350)); // let the cooldown timer drain

    const t2 = useConversationStore
      .getState()
      .turns.find(t => t.sourceText === 'Muy bien, gracias');
    expect(t2).toBeDefined();
    expect(t2?.speakerId).toBe('person_a');
    expect(t2?.sourceLang).toBe('es');
    expect(t2?.targetLang).toBe('en');
  });

  it('rescues an utterance whose audio tag is outside the pair when the transcript matches a side', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Where is the train station?');
      args.onDone('Where is the train station?');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    // Voxtral occasionally hears Catalan in Spanish speech. The old router
    // discarded the whole utterance; the transcript claims it for person_a.
    m.resolveFlush('¿Dónde está la estación de tren?', 'ca');
    await new Promise<void>(r => setTimeout(r, 50));

    const hfTurn = useConversationStore
      .getState()
      .turns.find(t => t.sourceText === '¿Dónde está la estación de tren?');
    expect(hfTurn).toBeDefined();
    expect(hfTurn?.speakerId).toBe('person_a');
    expect(hfTurn?.sourceLang).toBe('es');
    expect(hfTurn?.targetLang).toBe('en');
    expect(useConversationStore.getState().hfUnroutedSpeaker).toBeNull();
  });

  it('streams live partials into hfLive with the classifier-guessed side, and clears on dispatch', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hi, how are you?');
      args.onDone('Hi, how are you?');
    });

    await enableHf(m, o);

    // While the speaker is still talking, partials must reach the screen —
    // a long monologue with a dead display reads as a hung app.
    m.fireVadStart();
    m.fireVoxtralPartial('Hola, ¿qué tal estás?');
    const live = useConversationStore.getState().hfLive;
    expect(live).not.toBeNull();
    expect(live?.text).toBe('Hola, ¿qué tal estás?');
    expect(live?.side).toBe('person_a'); // clearly-Spanish text → pair side A

    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('Hola, ¿qué tal estás?', 'es');
    await new Promise<void>(r => setTimeout(r, 50));

    // The routed turn takes over — the live partial's job is done.
    expect(useConversationStore.getState().hfLive).toBeNull();
  });

  it('skipHfTurn() cuts a long readback: stops TTS, ends the turn as done, no error notice', async () => {
    const { m, o } = makeHfOrchestrator();

    let ttsResolve: (() => void) | undefined;
    m.tts.speakChunk.mockImplementation(
      () => new Promise<TTSSpeakOutcome>(r => { ttsResolve = () => r('spoken'); }),
    );
    // The real TTS service resolves in-flight chunks on stop(); mirror that.
    m.tts.stop.mockImplementation(() => { ttsResolve?.(); });

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onDelta?.('A very long translated readback.');
      args.onSentence('A very long translated readback.');
      // Stream keeps going until the reader aborts it.
      await new Promise<void>((resolve) => {
        args.signal?.addEventListener('abort', () => {
          args.onError(new Error('Translation cancelled'));
          resolve();
        });
      });
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('una parrafada muy larga', 'es');
    await new Promise<void>(r => setTimeout(r, 20));
    expect(o.getHfState()).toBe('hf-speaking');

    o.skipHfTurn();
    await new Promise<void>(r => setTimeout(r, 350)); // dispatch tail + cooldown

    expect(m.tts.stop).toHaveBeenCalled();
    const turn = useConversationStore
      .getState()
      .turns.find(t => t.sourceText === 'una parrafada muy larga');
    // A reader-initiated skip is a normal ending, not a failure.
    expect(turn?.stage).toBe('done');
    expect(turn?.translatedText).toBe('A very long translated readback.');
    expect(useConversationStore.getState().notices.person_a).toBeNull();
    expect(useConversationStore.getState().notices.person_b).toBeNull();
    // The machine listens again.
    expect(o.getHfState()).toBe('hf-idle');
    expect(o.isHandsFreeActive()).toBe(true);
  });

  it('scales the flush wait with capture duration (never below the 3 s base)', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola', 'es');
    await new Promise<void>(r => setTimeout(r, 50));

    const timeoutArg = m.voxtral.closeSegment.mock.calls[0][0];
    expect(timeoutArg).toBeGreaterThanOrEqual(3_000);
    expect(timeoutArg).toBeLessThanOrEqual(10_000);
  });

  it('gates VAD during TTS playback', async () => {
    const { m, o } = makeHfOrchestrator();

    let ttsResolve: (() => void) | undefined;
    m.tts.speakChunk.mockImplementation(
      () => new Promise<TTSSpeakOutcome>(r => { ttsResolve = () => r('spoken'); }),
    );

    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola', 'es');
    await new Promise<void>(r => setTimeout(r, 20));

    // TTS is playing — VAD should be gated
    expect(m.vad.setActive).toHaveBeenCalledWith(false);

    // Resolve TTS
    ttsResolve?.();
    await new Promise<void>(r => setTimeout(r, 300)); // cooldown

    // After cooldown, VAD should be re-enabled
    expect(m.vad.setActive).toHaveBeenCalledWith(true);
  });

  it('stops feeding Voxtral while HF speaks, and scrubs the accumulator on re-arm (echo gate)', async () => {
    const { m, o } = makeHfOrchestrator();

    let ttsResolve: (() => void) | undefined;
    m.tts.speakChunk.mockImplementation(
      () => new Promise<TTSSpeakOutcome>(r => { ttsResolve = () => r('spoken'); }),
    );
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);
    const onData = m.audioCapture.startStreaming.mock.calls[0][0];

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola', 'es');
    await new Promise<void>(r => setTimeout(r, 20));

    // hf-speaking: the mic is hearing the phone's own TTS — none of it may
    // reach the Voxtral session.
    m.voxtral.feedAudio.mockClear();
    onData('AAAA');
    expect(m.voxtral.feedAudio).not.toHaveBeenCalled();

    ttsResolve?.();
    await new Promise<void>(r => setTimeout(r, 300)); // cooldown elapses

    // Re-armed: leaked partial state was scrubbed, feed is live again.
    expect(m.voxtral.resetUtterance).toHaveBeenCalled();
    onData('AAAA');
    expect(m.voxtral.feedAudio).toHaveBeenCalled();
  });

  it('drives the audio level meter from live mic frames, and stops at silence', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);
    const onData = m.audioCapture.startStreaming.mock.calls[0][0];

    expect(getAudioLevel()).toBe(0);

    for (let i = 0; i < 10; i++) onData(pcmFrame(0.3));
    const loud = getAudioLevel();
    expect(loud).toBeGreaterThan(0.5);

    for (let i = 0; i < 10; i++) onData(pcmFrame(0.001));
    expect(getAudioLevel()).toBeLessThan(loud);
  });

  it('never lets the meter visualise the phone’s own TTS', async () => {
    const { m, o } = makeHfOrchestrator();

    let ttsResolve: (() => void) | undefined;
    m.tts.speakChunk.mockImplementation(
      () => new Promise<TTSSpeakOutcome>(r => { ttsResolve = () => r('spoken'); }),
    );
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);
    const onData = m.audioCapture.startStreaming.mock.calls[0][0];

    // A real utterance lights the meter up.
    for (let i = 0; i < 10; i++) onData(pcmFrame(0.3));
    expect(getAudioLevel()).toBeGreaterThan(0.5);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola', 'es');
    await new Promise<void>(r => setTimeout(r, 20));

    // hf-speaking: the meter drops the instant the phone takes the floor, and
    // the loud audio the mic now hears (its own speaker) moves nothing.
    expect(getAudioLevel()).toBe(0);
    for (let i = 0; i < 10; i++) onData(pcmFrame(0.5));
    expect(getAudioLevel()).toBe(0);

    ttsResolve?.();
    await new Promise<void>(r => setTimeout(r, 300)); // cooldown elapses

    // Re-armed: the room drives the wave again.
    for (let i = 0; i < 10; i++) onData(pcmFrame(0.3));
    expect(getAudioLevel()).toBeGreaterThan(0.5);
  });

  it('pauseHandsFree and disableHandsFree leave the meter at rest', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);
    const onData = m.audioCapture.startStreaming.mock.calls[0][0];

    for (let i = 0; i < 10; i++) onData(pcmFrame(0.3));
    await o.pauseHandsFree();
    expect(getAudioLevel()).toBe(0);

    await o.resumeHandsFree();
    for (let i = 0; i < 10; i++) onData(pcmFrame(0.3));
    expect(getAudioLevel()).toBeGreaterThan(0.5);

    await o.disableHandsFree();
    expect(getAudioLevel()).toBe(0);
  });

  it('disableHandsFree() cleans up VAD, audio, Voxtral and resets store', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    await o.disableHandsFree();

    expect(m.audioCapture.stopStreaming).toHaveBeenCalled();
    expect(m.voxtral.endSession).toHaveBeenCalled();
    expect(useConversationStore.getState().mode).toBe('ptt');
    expect(useConversationStore.getState().hfActiveSpeaker).toBeNull();
    expect(o.isHandsFreeActive()).toBe(false);
  });

  it('ignores beginTurn while HF is active', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // beginTurn should be ignored silently
    await o.beginTurn({ speakerId: 'person_a', sourceLang: 'es', targetLang: 'en' });

    // PTT should not have started audio capture again (only once from enableHF)
    expect(m.audioCapture.startStreaming).toHaveBeenCalledTimes(1);
  });

  it('throws when enableHandsFree is called without VAD dep', async () => {
    const m = makeMocks();
    const o = new ConversationOrchestrator({
      ...m,
      vad: undefined,
    });
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest' });

    await expect(o.enableHandsFree('es', 'en')).rejects.toThrow(/No VAD/i);
  });

  it('sets hfActiveSpeaker on the store during routing', async () => {
    const { m, o } = makeHfOrchestrator();

    let translationResolve: (() => void) | undefined;
    m.translator.translateStream.mockImplementation(async (args) => {
      await new Promise<void>(r => { translationResolve = r; });
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    await enableHf(m, o);

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush('hola', 'es');
    await new Promise<void>(r => setTimeout(r, 20));

    // Should be set to person_a while translating
    expect(useConversationStore.getState().hfActiveSpeaker).toBe('person_a');

    translationResolve?.();
    await new Promise<void>(r => setTimeout(r, 300));

    // Should clear after cooldown
    expect(useConversationStore.getState().hfActiveSpeaker).toBeNull();
  });

  it('routes correctly with BCP-47 regional pair (es vs es-MX would be ambiguous; en-US vs es matches symmetrically)', async () => {
    const { m, o } = makeHfOrchestrator();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });

    // Pair: en-US (person_a) ↔ es (person_b). Voxtral may emit 'en' or 'en-US'.
    const enablePromise = o.enableHandsFree('en-US', 'es');
    await enablePromise;

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();
    // Detected as plain 'en' — primary subtag matches en-US.
    m.resolveFlush('Hello there', 'en');
    await new Promise<void>(r => setTimeout(r, 50));

    const turns = useConversationStore.getState().turns;
    expect(turns[0].speakerId).toBe('person_a');
    expect(turns[0].sourceLang).toBe('en-US');
    expect(turns[0].targetLang).toBe('es');
  });

  it('re-enable after mid-flight disable rearms VAD (no permanent gating)', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // Disable while idle (simulates user mashing the toggle).
    await o.disableHandsFree();
    expect(m.vad.setActive).toHaveBeenCalledWith(false);

    // Re-enable.
    m.vad.setActive.mockClear();
    await o.enableHandsFree('es', 'en');

    // VAD must be re-armed after subscribe so it isn't silently dead.
    expect(m.vad.setActive).toHaveBeenCalledWith(true);
  });

  it('flush rejection triggers reconnect: pauses VAD, restarts Voxtral, re-arms VAD', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // After enable: voxtral.start called once, vad.setActive(true) called once.
    expect(m.voxtral.start).toHaveBeenCalledTimes(1);

    m.fireVadStart();
    m.fireVadEnd();
    // The segment close never answers.
    await Promise.resolve();
    m.rejectFlush('flush timeout');

    // Wait for the rejection + 500ms reconnect delay + the reconnect microtask.
    await new Promise<void>((r) => setTimeout(r, 600));

    // VAD was paused during reconnect.
    expect(m.vad.setActive).toHaveBeenCalledWith(false);

    // Voxtral was restarted (initial enable + reconnect = 2 calls).
    expect(m.voxtral.start).toHaveBeenCalledTimes(2);

    // The reconnect call must be in sessionMode.
    expect(m.voxtral.start).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ sessionMode: true }),
      expect.any(Object),
    );

    // After successful reconnect, VAD was re-armed.
    expect(m.vad.setActive).toHaveBeenCalledWith(true);

    // HF is still active.
    expect(o.isHandsFreeActive()).toBe(true);
  });

  it('disables HF cleanly when reconnect itself fails after a flush rejection', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // Reconnect attempt also fails — second call to voxtral.start rejects.
    // The first call (during enableHandsFree) already resolved, so we use
    // mockRejectedValueOnce here, and it will apply to the next (reconnect) call.
    m.voxtral.start.mockRejectedValueOnce(new Error('reconnect refused'));

    m.fireVadStart();
    m.fireVadEnd();
    // The segment close never answers.
    await Promise.resolve();
    m.rejectFlush('flush timeout');

    // Wait for: rejection → 500ms delay → second start rejects → disableHandsFree.
    await new Promise<void>((r) => setTimeout(r, 700));

    // Cleanup happened.
    expect(m.audioCapture.stopStreaming).toHaveBeenCalled();

    // Mode reverted to PTT.
    expect(useConversationStore.getState().mode).toBe('ptt');

    // HF flag is cleared.
    expect(o.isHandsFreeActive()).toBe(false);

    // And both people are told why the discs just grew back.
    const { notices } = useConversationStore.getState();
    expect(notices.person_a).toEqual({ key: 'hfStopped', kind: 'error' });
    expect(notices.person_b).toEqual({ key: 'hfStopped', kind: 'error' });
  });

  it('reconnect pauses VAD before the new Voxtral session opens (drains stale buffer)', async () => {
    const { m, o } = makeHfOrchestrator();
    await enableHf(m, o);

    // Capture the invocation order baseline so we can compare AFTER the reconnect.
    const startCallsBefore = m.voxtral.start.mock.invocationCallOrder.length;
    const setActiveCallsBefore = m.vad.setActive.mock.invocationCallOrder.length;

    // Drive the state machine into hf-capturing then end.
    m.fireVadStart();
    m.fireVadEnd();
    // The segment close rejects → triggers attemptHfReconnect.
    await Promise.resolve();
    m.rejectFlush('flush timeout');

    // Wait for the full reconnect cycle (500 ms delay + start).
    await new Promise<void>((r) => setTimeout(r, 600));

    // Find the order index of the first vad.setActive(false) call that happened
    // AFTER enable, and the second voxtral.start call (the reconnect).
    const setActiveOrders = m.vad.setActive.mock.invocationCallOrder;
    const setActiveArgs = m.vad.setActive.mock.calls;
    const startOrders = m.voxtral.start.mock.invocationCallOrder;

    // The reconnect's voxtral.start is the call AFTER the enable's start.
    expect(startOrders.length).toBeGreaterThan(startCallsBefore);
    const reconnectStartOrder = startOrders[startCallsBefore];

    // Find a vad.setActive(false) call whose order is BEFORE reconnectStartOrder.
    let pauseOrder: number | undefined;
    for (let i = setActiveCallsBefore; i < setActiveOrders.length; i++) {
      if (setActiveArgs[i][0] === false && setActiveOrders[i] < reconnectStartOrder) {
        pauseOrder = setActiveOrders[i];
        break;
      }
    }

    // VAD was paused (setActive(false)) BEFORE the reconnect's voxtral.start fired.
    expect(pauseOrder).toBeDefined();
    expect(pauseOrder!).toBeLessThan(reconnectStartOrder);
  });
});

// ── Latency: the two shortcuts out of a turn ─────────────────────────────────
//
// Both trade a wait for evidence, and both must refuse when the evidence is
// thin. The tests below pin the refusals as hard as the shortcuts: a turn that
// arrives fast on the wrong half, or missing its last word, is worse than a
// turn that arrives late.

describe('ConversationOrchestrator (hands-free latency)', () => {
  function makeHfOrchestrator() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('Good morning.');
      args.onDone('Good morning.');
    });
    return { m, o };
  }

  /** Let the streamed transcript go quiet for longer than PARTIAL_SETTLED_MS. */
  const settle = () => new Promise<void>(r => setTimeout(r, 200));

  it('dispatches from the settled transcript without waiting for the server final', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, ¿qué tal estás?');
    await settle();
    m.fireVadEnd();
    await new Promise<void>(r => setTimeout(r, 50));

    // The segment was closed, and the turn ran to completion without its
    // answer ever arriving — the round trip is still outstanding right now.
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);

    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('Buenos días, ¿qué tal estás?');
    expect(turn?.speakerId).toBe('person_a');
    expect(turn?.targetLang).toBe('en');
    expect(m.ttsCalls[0]).toEqual({ text: 'Good morning.', language: 'en' });
  });

  it('waits for the server final when the transcript is still arriving', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, ¿qué tal');
    // No settle: a delta landed just now, so the sentence may still be growing
    // and its tail is exactly what the fast path would drop.
    m.fireVadEnd();
    await Promise.resolve();

    // The segment is closed either way; what matters is that nothing was
    // dispatched, because the tail of the sentence is still on its way.
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().turns).toHaveLength(0);

    m.resolveFlush('Buenos días, ¿qué tal estás?', 'es');
    await new Promise<void>(r => setTimeout(r, 50));
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, ¿qué tal estás?',
    );
  });

  it('does not let an utterance that transcribed to nothing become the next turn', async () => {
    // The complaint this comes from: "I spoke, nothing happened, and when I
    // spoke again it translated both at once." An utterance the endpoint cut
    // short can transcribe to nothing at all, but the audio kept flowing while
    // that was being decided — and the accumulator it landed in belongs to the
    // next speaker now.
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVadEnd();
    await Promise.resolve();

    // The tail of the sentence, arriving after the segment was closed.
    m.fireVoxtralDelta('y entonces le dije que ');
    m.resolveFlush('', undefined);
    await new Promise<void>(r => setTimeout(r, 50));

    expect(useConversationStore.getState().turns).toHaveLength(0);

    // Now somebody speaks. What they said is what gets translated — not their
    // sentence with the wreckage of the last one glued to the front of it.
    // This is the assertion that reproduces the report; the scrub below is
    // merely how it is achieved.
    m.fireVadStart();
    m.fireVoxtralDelta('Buenos días.');
    await settle();
    m.fireVadEnd();
    await new Promise<void>(r => setTimeout(r, 50));

    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe('Buenos días.');
    expect(m.voxtral.resetUtterance).toHaveBeenCalled();
  });

  it('waits for the server final when the transcript alone cannot route the turn', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    // Settled and punctuated, but a bare proper noun belongs to neither
    // language — without the final there is no audio tag to fall back on.
    m.fireVoxtralPartial('Barcelona.');
    await settle();
    m.fireVadEnd();
    await Promise.resolve();

    // Nothing dispatched: the turn is waiting on the answer, because the tag
    // that comes with it is the only thing that can route this.
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().turns).toHaveLength(0);
  });

  it('ends the turn on the pause hint once the transcript closes a sentence', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, ¿qué tal estás?');
    await settle();
    m.fireVadPause();
    await new Promise<void>(r => setTimeout(r, 50));

    // The turn ran without the hangover ever expiring...
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, ¿qué tal estás?',
    );
    // ...and the hangover was cancelled, so it cannot deliver a second ending.
    expect(m.vad.endUtterance).toHaveBeenCalledTimes(1);

    // A late speech_end for the same utterance changes nothing.
    const turnsBefore = useConversationStore.getState().turns.length;
    m.fireVadEnd();
    await new Promise<void>(r => setTimeout(r, 20));
    expect(useConversationStore.getState().turns.length).toBe(turnsBefore);
  });

  it('ignores the pause hint mid-sentence — that is what the hangover is for', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    // A breath after a clause. Ending here would split the utterance, and the
    // half spoken next is lost behind the readback of the first.
    m.fireVoxtralPartial('Buenos días, quería preguntarte');
    await settle();
    m.fireVadPause();
    await new Promise<void>(r => setTimeout(r, 20));

    expect(m.vad.endUtterance).not.toHaveBeenCalled();
    expect(o.getHfState()).toBe('hf-capturing');
    expect(useConversationStore.getState().turns).toHaveLength(0);
  });

  it('warms both voices of the pair at enable, before anyone has spoken', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    const warmed = m.tts.prewarm.mock.calls.map(c => c[0]);
    expect(warmed).toContain('es');
    expect(warmed).toContain('en');
  });

  it('reports the wait from real silence to real audio, not from the hangover', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    const lines: string[] = [];
    const spy = jest.spyOn(log, 'info').mockImplementation((msg: string) => { lines.push(msg); });

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, ¿qué tal estás?');
    await settle();
    // Silence began 600 ms before the VAD conceded the turn.
    m.fireVadEnd(Date.now() - 600);
    await new Promise<void>(r => setTimeout(r, 50));
    spy.mockRestore();

    const emitted = lines.find(l => l.startsWith('[hf_turn]'));
    expect(emitted).toBeDefined();
    const payload = JSON.parse(emitted!.replace('[hf_turn] ', ''));
    expect(payload.transcript).toBe('settled-partial');
    expect(payload.endpoint).toBe('silence');
    // The hangover is counted as part of the wait, because the listener waited
    // through it. Measuring from vadEnd would hide the largest fixed cost.
    expect(payload.endpointDelay).toBeGreaterThanOrEqual(590);
    expect(payload.speechEndToAudio).toBeGreaterThanOrEqual(payload.endpointDelay);
    // The round trip we removed shows up as ~0, not as a missing field.
    expect(payload.closeToFinal).toBeLessThan(20);
  });
});

// ── Translating ahead of the ending ──────────────────────────────────────────
//
// The request to Mistral is the longest link in the chain, so it is sent on the
// transcript we already have while the endpointer is still waiting out silence.
// The safety is entirely in adoption: a turn takes the running stream only if
// it is a translation of that utterance, in that direction. Everything else is
// discarded unread, which is what these tests are mostly about.

type TranslateArgs = Parameters<TranslatorLike['translateStream']>[0];

describe('ConversationOrchestrator (translating ahead of the ending)', () => {
  function makeSpecOrchestrator() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    const streams: TranslateArgs[] = [];
    m.translator.translateStream.mockImplementation(
      (args: TranslateArgs) =>
        new Promise<void>(() => { streams.push(args); }), // never self-resolves
    );
    return { m, o, streams };
  }

  const settle = () => new Promise<void>(r => setTimeout(r, 200));
  const tick = () => new Promise<void>(r => setTimeout(r, 30));

  /** Speak a stable, clearly-Spanish transcript that does NOT close a
   *  sentence, so the pause hint speculates without ending the turn. */
  const OPEN_UTTERANCE = 'Buenos días, quería preguntarte una cosa';

  it('sends the translation at the pause hint, and the turn adopts it', async () => {
    const { m, o, streams } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(OPEN_UTTERANCE);
    await settle();
    m.fireVadPause();
    await tick();

    // In flight while the speaker still owns the turn.
    expect(streams).toHaveLength(1);
    expect(streams[0].sourceText).toBe(OPEN_UTTERANCE);
    expect(streams[0].targetLang).toBe('en');
    // …and nothing has reached the listener yet.
    expect(m.ttsCalls).toHaveLength(0);
    expect(useConversationStore.getState().turns).toHaveLength(0);

    // Tokens arrive before the utterance is even declared over.
    streams[0].onFirstToken?.();
    streams[0].onSentence('Good morning, I wanted to ask you something.');
    expect(m.ttsCalls).toHaveLength(0); // still buffered — nothing is certain

    m.fireVadEnd();
    await tick();

    // The turn took the running stream rather than starting a second request.
    expect(m.translator.translateStream).toHaveBeenCalledTimes(1);
    expect(m.ttsCalls).toEqual([
      { text: 'Good morning, I wanted to ask you something.', language: 'en' },
    ]);
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(OPEN_UTTERANCE);
  });

  it('adopts across the tidying the final applies — punctuation and accents', async () => {
    const { m, o, streams } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('buenos dias quería preguntarte una cosa');
    await settle();
    m.fireVadPause();
    await tick();
    expect(streams).toHaveLength(1);

    // The server's answer says the same words, dressed properly — and closes
    // a sentence, so it ends the turn where the streamed text could not.
    m.resolveFlush('Buenos días, ¿quería preguntarte una cosa?', 'es');
    await tick();

    expect(m.translator.translateStream).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, ¿quería preguntarte una cosa?',
    );
  });

  it('discards the guess when the speaker kept going', async () => {
    const { m, o, streams } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(OPEN_UTTERANCE);
    await settle();
    m.fireVadPause();
    await tick();
    expect(streams).toHaveLength(1);
    const guessed = streams[0];
    guessed.onSentence('Good morning, I wanted to ask you something.');

    // They were not finished.
    m.fireVoxtralPartial(`${OPEN_UTTERANCE} sobre el tren`);
    await settle();
    m.fireVadEnd();
    await tick();

    // The stale stream was abandoned and a correct one started.
    expect(guessed.signal?.aborted).toBe(true);
    expect(m.translator.translateStream).toHaveBeenCalledTimes(2);
    expect(streams[1].sourceText).toBe(`${OPEN_UTTERANCE} sobre el tren`);
    // Nothing from the discarded guess was ever spoken.
    expect(m.ttsCalls).toHaveLength(0);
  });

  it('discards the guess when the turn turned out to travel the other way', async () => {
    const { m, o, streams } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(OPEN_UTTERANCE);
    await settle();
    m.fireVadPause();
    await tick();
    expect(streams[0].targetLang).toBe('en');

    // The answer is English after all — same-ish text, opposite direction.
    m.resolveFlush('Good morning, I wanted to ask you something', 'en');
    await tick();
    m.fireVadEnd();
    await tick();

    expect(streams[0].signal?.aborted).toBe(true);
    expect(m.translator.translateStream).toHaveBeenCalledTimes(2);
    expect(streams[1].targetLang).toBe('es');
  });

  it('stops guessing after a couple of misses in one utterance', async () => {
    const { m, o } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    for (const tail of ['una cosa', 'una cosa sobre', 'una cosa sobre el tren']) {
      m.fireVoxtralPartial(`Buenos días, quería preguntarte ${tail}`);
      await settle();
      m.fireVadPause();
      await tick();
    }

    // Every miss is a real request against the user's own key and rate limit.
    expect(m.translator.translateStream.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('never guesses on speaker alternation — that is not evidence about this utterance', async () => {
    const { m, o } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    // A bare proper noun: the classifier abstains, so routing would be a coin
    // flip that the real ending could easily overturn.
    m.fireVoxtralPartial('Barcelona Sants');
    await settle();
    m.fireVadPause();
    await tick();

    expect(m.translator.translateStream).not.toHaveBeenCalled();
  });

  it('drops an in-flight guess when hands-free is switched off', async () => {
    const { m, o, streams } = makeSpecOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(OPEN_UTTERANCE);
    await settle();
    m.fireVadPause();
    await tick();
    expect(streams).toHaveLength(1);

    await o.disableHandsFree();

    expect(streams[0].signal?.aborted).toBe(true);
  });
});

// ── Acting when the transcript arrives, not when a timer says so ─────────────
//
// The first device measurements showed every shortcut declining. Two causes,
// both pinned here: the pause hint asked its question before Voxtral had
// delivered the words, and the routing gate held out for an audio language tag
// that this server never sends.

describe('ConversationOrchestrator (waiting for evidence, not for clocks)', () => {
  function makeOrchestrator() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    const streams: TranslateArgs[] = [];
    m.translator.translateStream.mockImplementation((args: TranslateArgs) => {
      streams.push(args);
      return new Promise<void>(() => {});
    });
    return { m, o, streams };
  }

  const tick = () => new Promise<void>(r => setTimeout(r, 40));
  const settle = () => new Promise<void>(r => setTimeout(r, 220));
  const SPANISH = 'Buenos días, quería preguntarte una cosa';

  it('holds the pause hint open until the words actually land', async () => {
    const { m, o, streams } = makeOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(SPANISH);
    // The hint arrives while that delta is still warm — Voxtral buffers audio,
    // so silence in the room does not mean the sentence has been delivered.
    m.fireVadPause();
    await tick();
    expect(streams).toHaveLength(0);

    // It goes quiet: now we know what was said, and only now do we act.
    await settle();
    expect(streams).toHaveLength(1);
    expect(streams[0].sourceText).toBe(SPANISH);
  });

  it('drops everything the hint started when the speaker carries on', async () => {
    const { m, o, streams } = makeOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial(SPANISH);
    m.fireVadPause();
    m.fireVadResume();
    await settle();

    expect(streams).toHaveLength(0);
    expect(o.getHfState()).toBe('hf-capturing');
  });

  it('stops holding out for an audio tag the server never sends', async () => {
    const { m, o } = makeOrchestrator();
    m.translator.translateStream.mockImplementation(async (args: TranslateArgs) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });
    await o.enableHandsFree('es', 'en');

    // 'Hola.' is Spanish on a single signal — a weak vote, which normally
    // defers to the audio tag as a second opinion.
    /** Speak one short utterance; true if the turn was taken without waiting
     *  for the server, which is the whole observable difference. */
    const speak = async (): Promise<boolean> => {
      const before = useConversationStore.getState().turns.length;
      m.fireVadStart();
      m.fireVoxtralPartial('Hola.');
      await settle();
      m.fireVadEnd();
      const tookShortcut = useConversationStore.getState().turns.length > before;
      m.resolveFlush('Hola.'); // no language — as observed on device
      await new Promise<void>(r => setTimeout(r, 350));
      return tookShortcut;
    };

    // Two utterances, no tag either time: the second opinion is not coming.
    expect(await speak()).toBe(false);
    expect(await speak()).toBe(false);

    // Same weak evidence, now acted on — it is what routing falls back to
    // anyway once the tag is absent.
    expect(await speak()).toBe(true);
  });

  it('goes strict again the moment a tag does arrive', async () => {
    const { m, o } = makeOrchestrator();
    m.translator.translateStream.mockImplementation(async (args: TranslateArgs) => {
      args.onSentence('Hello.');
      args.onDone('Hello.');
    });
    await o.enableHandsFree('es', 'en');

    // Two untagged utterances unlock the shortcut.
    for (let i = 0; i < 2; i++) {
      m.fireVadStart();
      m.fireVoxtralPartial('Hola.');
      await settle();
      m.fireVadEnd();
      await Promise.resolve();
      m.resolveFlush('Hola.');
      await new Promise<void>(r => setTimeout(r, 350));
    }

    // The next one takes the shortcut — and the server tags it after all.
    // Voxtral sends `transcription.language` mid-stream, so the shortcut can
    // still see a tag; it does not have to give up watching to go faster.
    let before = useConversationStore.getState().turns.length;
    m.fireVadStart();
    m.fireVoxtralPartial('Hola.', 'es');
    await settle();
    m.fireVadEnd();
    // The turn happens without the server's transcript. It is not synchronous
    // any more: routing took the tag's word for it rather than the text's, and
    // that is a direction the translation gets to confirm before it is spoken.
    await new Promise<void>(r => setTimeout(r, 50));
    expect(useConversationStore.getState().turns.length).toBeGreaterThan(before);
    await new Promise<void>(r => setTimeout(r, 350));

    // The second opinion is real after all, so weak evidence defers again.
    before = useConversationStore.getState().turns.length;
    m.fireVadStart();
    m.fireVoxtralPartial('Hola.');
    await settle();
    m.fireVadEnd();
    await Promise.resolve();
    expect(useConversationStore.getState().turns.length).toBe(before);
  });
});

// ── Asking for the transcript instead of waiting to be offered it ────────────
//
// A conversation is mostly short turns, and for a short utterance Voxtral
// streams no delta at all: every word arrives in the final. Waiting for the
// hangover before asking for that final meant the words existed nowhere for
// ~850 ms after the speaker stopped, and every shortcut declined for want of a
// transcript. The flush now goes out at the pause hint, so the round trip runs
// *during* the silence instead of after it.

describe('ConversationOrchestrator (asking for the transcript, not waiting for it)', () => {
  function makeHfOrchestrator() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('Good morning.');
      args.onDone('Good morning.');
    });
    return { m, o };
  }

  const tick = () => new Promise<void>(r => setTimeout(r, 30));
  const settle = () => new Promise<void>(r => setTimeout(r, 200));
  const turnDone = () => new Promise<void>(r => setTimeout(r, 80));

  it('ends the turn on a final it asked for at the pause hint, with no delta ever streamed', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    // Not a single partial: this is what a short utterance actually looks
    // like, and it is why every shortcut used to decline as 'no-transcript'.
    m.fireVadPause();
    await tick();
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);

    m.resolveFlush('Buenos días, ¿qué tal estás?', 'es');
    await turnDone();

    // The hangover never expired — the punctuated final ended the turn — and
    // the turn ran to completion on the round trip sent during the silence,
    // without waiting for the one the ending closed behind it.
    expect(m.vad.endUtterance).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, ¿qué tal estás?',
    );
  });

  it('has the transcript already in hand when the hangover expires', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVadPause();
    await tick();
    // An unfinished thought: no full stop, so this must NOT end the turn.
    m.resolveFlush('Buenos días, quería preguntarte una cosa', 'es');
    await tick();
    expect(o.getHfState()).toBe('hf-capturing');
    expect(m.vad.endUtterance).not.toHaveBeenCalled();

    m.fireVadEnd();
    await turnDone();

    // The ending cost no round trip of its own: the answer was already here,
    // and the turn completed without anything answering a second close.
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, quería preguntarte una cosa',
    );
  });

  it('asks again at the next pause when the speaker was only drawing breath', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVadPause();
    await tick();
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);
    // An unfinished thought, so the turn does not end here.
    m.resolveFlush('Buenos días, quería preguntarte', 'es');
    await tick();
    m.fireVadResume();
    await tick();

    // They finish the sentence and pause again. Voxtral streams no delta for a
    // tail this short, so without a second round trip the words exist nowhere
    // and the ending falls all the way back to the hangover — which is what
    // used to happen, because the utterance only ever asked once.
    m.fireVadPause();
    await tick();
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(2);

    m.resolveFlush('una cosa importante.', 'es');
    await turnDone();

    expect(m.vad.endUtterance).toHaveBeenCalledTimes(1);
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, quería preguntarte una cosa importante.',
    );
  });

  it('joins what is spoken next onto the segment the early flush closed', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVadPause();
    await tick();
    m.resolveFlush('Buenos días, quería preguntarte', 'es');
    await tick();

    // The speaker was only drawing breath. Closing the segment early must not
    // cost them the rest of the sentence — the words after it stream into a
    // fresh segment and are stitched back on.
    m.fireVadResume();
    m.fireVoxtralPartial('una cosa importante');
    await settle();
    m.fireVadEnd();
    await turnDone();

    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe(
      'Buenos días, quería preguntarte una cosa importante',
    );
  });

  it('reports where the transcript came from, so a shortcut cannot fail silently', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');
    const lines: string[] = [];
    const spy = jest.spyOn(log, 'info').mockImplementation((msg: string) => { lines.push(msg); });

    m.fireVadStart();
    m.fireVadPause();
    await tick();
    m.resolveFlush('Buenos días, ¿qué tal estás?', 'es');
    await turnDone();
    spy.mockRestore();

    const emitted = lines.find(l => l.startsWith('[hf_turn]'));
    expect(emitted).toBeDefined();
    const payload = JSON.parse(emitted!.replace('[hf_turn] ', ''));
    expect(payload.earlyClose).toBe('used');
    expect(payload.endpoint).toBe('punctuation');
    // The round trip happened inside the silence, so it is reported but is not
    // part of the wait — the ending's own close cost nothing.
    expect(payload.earlyCloseMs).toBeGreaterThanOrEqual(0);
    expect(payload.closeToFinal).toBeLessThan(20);
  });

  it('selects the other voice during the cooldown, because a conversation alternates', async () => {
    const { m, o } = makeHfOrchestrator();
    await o.enableHandsFree('es', 'en');
    m.tts.prewarm.mockClear();

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, ¿qué tal estás?');
    await settle();
    m.fireVadEnd();
    await new Promise<void>(r => setTimeout(r, 400)); // past HF_COOLDOWN_MS

    // The turn was read out in English; the reply will need Spanish.
    expect(m.tts.presetVoice).toHaveBeenCalledWith('es');
    // And the cooldown SELECTS rather than warms. A silent primer is a real
    // synth-and-play cycle: queued between turns it sits in the native queue
    // ahead of the reply, and measured on device that roughly tripled the
    // next sentence's time to audio. (Warming the voice being spoken *now*,
    // which is what the calls during the turn are, stays as it was.)
    expect(m.tts.prewarm).not.toHaveBeenCalledWith('es');
  });
});

// ── A translation that comes back as its own input ───────────────────────────
//
// Reported from a device: the speaker said "Genial." and the app read
// "Genial." back to them. The chain is fully determined — 'genial' is in
// neither lexicon (it is an English word too), the audio tag was absent on
// every turn of that session, so routing had no evidence at all and alternated
// from the last turn. The speaker had been talking alone, so alternation chose
// the other half, asked for en→es, and the model returned the word unchanged.
//
// Routing cannot fix this: there IS no textual evidence in a one-word
// homograph. But the translation itself is evidence, and it arrives before
// anyone has to hear it.

describe('ConversationOrchestrator (a direction nobody had evidence for)', () => {
  /** Answer each request from a table keyed "sourceText|source>target". A
   *  missing entry means the model handed the input straight back, which is
   *  what asking for a language to be translated into itself produces. */
  function makeOrchestrator(replies: Record<string, string>) {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    const asked: string[] = [];
    m.translator.translateStream.mockImplementation(async (args: TranslateArgs) => {
      const dir = `${args.sourceLang}>${args.targetLang}`;
      asked.push(dir);
      const text = replies[`${args.sourceText}|${dir}`] ?? args.sourceText;
      args.onFirstToken?.();
      args.onDelta?.(text);
      args.onSentence(text);
      args.onDone(text);
    });
    return { m, o, asked };
  }

  const settle = () => new Promise<void>(r => setTimeout(r, 200));
  /** Long enough to clear the 250 ms cooldown, or the next speech_start lands
   *  while the machine is still gated and the utterance is dropped. */
  const turnDone = () => new Promise<void>(r => setTimeout(r, 400));

  /** One utterance ending on silence, with no audio tag — as observed. */
  async function say(m: ReturnType<typeof makeMocks>, text: string) {
    m.fireVadStart();
    m.fireVoxtralPartial(text);
    await settle();
    m.fireVadEnd();
    await Promise.resolve();
    m.resolveFlush(text);
    await turnDone();
  }

  const OPENER = 'Buenos días, ¿qué tal estás?';

  it('never speaks a translation that is its own input', async () => {
    const { m, o, asked } = makeOrchestrator({
      [`${OPENER}|es>en`]: 'Good morning, how are you?',
      'Genial.|es>en': 'Great.',
      // 'Genial.|en>es' is absent: asked that way the word comes back as-is.
    });
    await o.enableHandsFree('es', 'en');

    // One Spanish turn first, so blind alternation points at the OTHER half —
    // the state the reported session was in after several turns from one
    // speaker.
    await say(m, OPENER);
    const askedBefore = asked.length;
    m.ttsCalls.length = 0;

    await say(m, 'Genial.');

    // Alternation guessed en→es, the model handed the word back, and the other
    // direction was tried before anything was spoken.
    expect(asked.slice(askedBefore)).toEqual(['en>es', 'es>en']);
    expect(m.ttsCalls).toEqual([{ text: 'Great.', language: 'en' }]);

    // The turn landed on the speaker's own half, in the direction that worked.
    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.speakerId).toBe('person_a');
    expect(turn?.sourceLang).toBe('es');
    expect(turn?.targetLang).toBe('en');
    expect(turn?.translatedText).toBe('Great.');
  });

  it('leaves a word that survives translation alone, at a cost of one retry', async () => {
    const { m, o, asked } = makeOrchestrator({
      [`${OPENER}|es>en`]: 'Good morning, how are you?',
      // "Madrid" is "Madrid" whichever way it is asked — no entry either way.
    });
    await o.enableHandsFree('es', 'en');

    await say(m, OPENER);
    const askedBefore = asked.length;
    m.ttsCalls.length = 0;

    await say(m, 'Madrid.');

    // Two requests and no more: the check does not loop looking for a
    // difference that does not exist, and the guessed direction stands.
    expect(asked.slice(askedBefore)).toEqual(['en>es', 'es>en']);
    expect(m.ttsCalls).toEqual([{ text: 'Madrid.', language: 'es' }]);
    expect(useConversationStore.getState().turns.at(-1)?.stage).toBe('done');
  });

  it('does not second-guess a direction the transcript itself chose', async () => {
    const { m, o, asked } = makeOrchestrator({
      [`${OPENER}|es>en`]: 'Good morning, how are you?',
    });
    await o.enableHandsFree('es', 'en');

    // Unmistakably Spanish: routing read the words, so the direction is not a
    // guess and the translation is streamed rather than inspected first.
    await say(m, OPENER);

    expect(asked).toEqual(['es>en']);
    expect(m.ttsCalls).toEqual([{ text: 'Good morning, how are you?', language: 'en' }]);
  });
});

// ── The pause hint no longer cuts through a sentence ─────────────────────────
//
// Closing the segment IS a cost, not just a round trip started early. The flush
// ends the segment, so the words after it are recognised with no memory of the
// ones before — and Voxtral leans on exactly that when the audio is ambiguous,
// which is what quick, run-together speech is. And 280 ms of quiet is not
// necessarily a gap between words; inside one, the cut lands mid-word and
// neither half is a word any more.

describe('ConversationOrchestrator (early close, gated)', () => {
  function makeHf(people?: readonly string[]) {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest', people });
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('translated');
      args.onDone('translated');
    });
    return { m, o };
  }

  const after = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  it('waits for the transcript to stop growing before closing the segment', async () => {
    const { m, o } = makeHf();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    // A delta landed just now — mid-clause, so the turn will not end here.
    m.fireVoxtralPartial('Buenos días, quería preguntarte');
    m.fireVadPause();
    await after(20);

    // Nothing sent yet: the server is still emitting for audio it already has,
    // and a flush now would cut through it.
    expect(m.voxtral.closeSegment).not.toHaveBeenCalled();

    await after(200);
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);
  });

  it('costs no segment boundary at all when the speaker was drawing breath', async () => {
    const { m, o } = makeHf();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, quería preguntarte');
    m.fireVadPause();
    m.fireVadResume();
    await after(250);

    expect(m.voxtral.closeSegment).not.toHaveBeenCalled();
  });

  it('still closes immediately when nothing has streamed at all', async () => {
    // The case the early close was built for: a short utterance streams no
    // delta, so the words exist nowhere until the round trip runs. Gating on a
    // transcript that never grew costs nothing, and must not cost anything.
    const { m, o } = makeHf();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVadPause();
    await after(20);

    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);
  });

  it('lets each new pause open its own close', async () => {
    const { m, o } = makeHf();
    await o.enableHandsFree('es', 'en');

    m.fireVadStart();
    m.fireVoxtralPartial('Buenos días, quería preguntarte');
    m.fireVadPause();
    await after(200);
    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(1);

    // The answer lands, the speaker carries on, and pauses again.
    m.resolveFlush('Buenos días, quería preguntarte', 'es');
    m.fireVadResume();
    await after(20);
    m.fireVoxtralDelta(' una cosa sobre el hotel');
    m.fireVadPause();
    await after(200);

    expect(m.voxtral.closeSegment).toHaveBeenCalledTimes(2);
  });
});

// ── Names, and what the interpreter is told ──────────────────────────────────

describe('ConversationOrchestrator (names and context)', () => {
  function makeHf(people: readonly string[]) {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest', people });
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onFirstToken?.();
      args.onSentence('translated');
      args.onDone('translated');
    });
    return { m, o };
  }

  const settle = () => new Promise<void>(r => setTimeout(r, 200));
  /** Long enough for the turn AND the 250 ms cooldown behind it, so the next
   *  speech_start is not swallowed by a state machine still putting the last
   *  turn away. */
  const turnDone = () => new Promise<void>(r => setTimeout(r, 400));

  /** One utterance, ending on silence, taken from the settled transcript. */
  async function say(m: ReturnType<typeof makeMocks>, text: string) {
    m.fireVadStart();
    m.fireVoxtralPartial(text);
    await settle();
    m.fireVadEnd();
    await turnDone();
  }

  it('repairs the name before anything reads the transcript', async () => {
    const { m, o } = makeHf(['Cycy']);
    await o.enableHandsFree('es', 'en');

    await say(m, 'Buenos días, ¿qué tal está Sisi?');

    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('Buenos días, ¿qué tal está Cycy?');
    const sent = m.translator.translateStream.mock.calls.map(c => c[0].sourceText);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every(t => !t.includes('Sisi'))).toBe(true);
  });

  it('hands the translator the names and the exchange before this one', async () => {
    const { m, o } = makeHf(['Cycy']);
    await o.enableHandsFree('es', 'en');

    await say(m, 'Buenos días, ¿qué tal estás?');
    await say(m, 'Muy bien, gracias, ¿y tú qué tal?');

    const last = m.translator.translateStream.mock.calls.at(-1)![0];
    expect(last.context?.names).toEqual(['Cycy']);
    expect(last.context?.history?.at(-1)).toEqual({
      source: 'Buenos días, ¿qué tal estás?',
      translation: 'translated',
    });
  });
});

// ── What the transcriber is told ─────────────────────────────────────────────
//
// The model, and the hints that go with it. All of it is optional on the
// client's side — it drops what a model generation cannot take — so these pin
// only what the orchestrator offers, never what reaches the wire.

describe('ConversationOrchestrator (what the transcriber is told)', () => {
  function make(config: Partial<OrchestratorConfig> = {}) {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest', ...config });
    return { m, o };
  }

  const startOptions = (m: ReturnType<typeof makeMocks>, call = 0) =>
    m.voxtral.start.mock.calls[call][0];

  it('defaults to the model the client itself defaults to', async () => {
    const { m, o } = make();
    const turn = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'ja' });
    await new Promise<void>(r => setTimeout(r, 10));

    expect(startOptions(m).model).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
    await o.cancelTurn();
    await turn;
  });

  it('opens every kind of session on the model chosen in settings', async () => {
    const { m, o } = make({ sttModel: VOXTRAL_REALTIME_LEGACY });

    const turn = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'ja' });
    await new Promise<void>(r => setTimeout(r, 10));
    await o.cancelTurn();
    await turn;
    await o.enableHandsFree('fr', 'ja');
    // A dead socket makes hands-free open a new one.
    m.fireVoxtralError('socket closed');
    await new Promise<void>(r => setTimeout(r, 600));

    expect(m.voxtral.start).toHaveBeenCalledTimes(3);
    expect(m.voxtral.start.mock.calls.map(c => c[0].model)).toEqual([
      VOXTRAL_REALTIME_LEGACY,
      VOXTRAL_REALTIME_LEGACY,
      VOXTRAL_REALTIME_LEGACY,
    ]);
    await o.disableHandsFree();
  });

  it('tells a push-to-talk session the one language its speaker chose', async () => {
    const { m, o } = make({ people: ['Cycy', 'Haruka'] });
    const turn = o.beginTurn({ speakerId: 'person_b', sourceLang: 'ja', targetLang: 'fr' });
    await new Promise<void>(r => setTimeout(r, 10));

    expect(startOptions(m)).toEqual(
      expect.objectContaining({
        sessionMode: false,
        languages: ['ja'],
        contextBias: ['Cycy', 'Haruka'],
      }),
    );
    await o.cancelTurn();
    await turn;
  });

  it('tells a hands-free session both languages, and again when it reconnects', async () => {
    const { m, o } = make({ people: ['Cycy'] });
    await o.enableHandsFree('fr', 'ja');
    m.fireVoxtralError('socket closed');
    await new Promise<void>(r => setTimeout(r, 600));

    expect(m.voxtral.start).toHaveBeenCalledTimes(2);
    for (const call of [0, 1]) {
      expect(startOptions(m, call)).toEqual(
        expect.objectContaining({
          sessionMode: true,
          languages: ['fr', 'ja'],
          contextBias: ['Cycy'],
        }),
      );
    }
    await o.disableHandsFree();
  });

  it('offers no name bias when there is no glossary', async () => {
    const { m, o } = make();
    await o.enableHandsFree('fr', 'ja');

    expect(startOptions(m).contextBias ?? []).toEqual([]);
    await o.disableHandsFree();
  });
});

// ── Japanese ─────────────────────────────────────────────────────────────────
//
// Three places measured a transcript as if it were Spanish. Each is pinned
// here through the turn it would have got wrong; the functions themselves are
// in utteranceText.test.ts.

describe('ConversationOrchestrator (Japanese)', () => {
  function makeJa() {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest' });
    const streams: TranslateArgs[] = [];
    m.translator.translateStream.mockImplementation(async (args: TranslateArgs) => {
      streams.push(args);
      args.onSentence(`[${args.sourceText}]`);
      args.onDone(`[${args.sourceText}]`);
    });
    return { m, o, streams };
  }

  const settle = () => new Promise<void>(r => setTimeout(r, 200));
  const tick = () => new Promise<void>(r => setTimeout(r, 30));
  const turnDone = () => new Promise<void>(r => setTimeout(r, 400));

  it('does not adopt a translation of a sentence that differs by a voicing mark', async () => {
    const { m, o, streams } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    // "I ate persimmons" — and one dakuten away, "I ate a brat".
    m.fireVoxtralPartial('かきをたべました');
    await settle();
    m.fireVadPause();
    await tick();
    expect(streams.map(s => s.sourceText)).toEqual(['かきをたべました']);

    m.resolveFlush('がきをたべました。', 'ja');
    await turnDone();

    // The guess was for other words; the turn sent its own request.
    expect(streams.map(s => s.sourceText)).toEqual(['かきをたべました', 'がきをたべました。']);
    expect(m.ttsCalls).toEqual([{ text: '[がきをたべました。]', language: 'fr' }]);
  });

  it('still adopts across the punctuation a final adds', async () => {
    const { m, o, streams } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    m.fireVoxtralPartial('はい そうです');
    await settle();
    m.fireVadPause();
    await tick();

    m.resolveFlush('はい、そうです。', 'ja');
    await turnDone();

    expect(streams).toHaveLength(1);
    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe('はい、そうです。');
  });

  it('joins two segments of one sentence without putting a space in it', async () => {
    const { m, o } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    m.fireVadPause();
    await tick();
    m.resolveFlush('明日は東京に', 'ja');
    await tick();

    m.fireVadResume();
    m.fireVoxtralPartial('行きます');
    await settle();
    m.fireVadEnd();
    await turnDone();

    expect(useConversationStore.getState().turns.at(-1)?.sourceText).toBe('明日は東京に行きます');
  });

  it('translates a three-character answer ahead of its ending', async () => {
    const { m, o, streams } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    m.fireVoxtralPartial('はい。');
    await settle();
    m.fireVadPause();
    await tick();

    // In flight during the silence…
    expect(streams.map(s => s.sourceText)).toEqual(['はい。']);
    // …and the silence is still waited out: an answer this short ending the
    // turn early is how the sentence that follows it gets lost.
    expect(m.vad.endUtterance).not.toHaveBeenCalled();
    expect(useConversationStore.getState().turns).toHaveLength(0);

    m.fireVadEnd();
    await turnDone();

    expect(streams).toHaveLength(1);
    const turn = useConversationStore.getState().turns.at(-1);
    expect(turn?.sourceText).toBe('はい。');
    expect(turn?.speakerId).toBe('person_b');
    expect(m.ttsCalls).toEqual([{ text: '[はい。]', language: 'fr' }]);
  });

  it('still leaves a single stray kana to the server', async () => {
    const { m, o, streams } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    m.fireVoxtralPartial('あ');
    await settle();
    m.fireVadPause();
    await tick();

    expect(streams).toHaveLength(0);
    await o.disableHandsFree();
  });

  it('shows no discard flash for words still being spoken', async () => {
    const { m, o } = makeJa();
    await o.enableHandsFree('fr', 'ja');

    m.fireVadStart();
    // Neither French nor Japanese, mid-utterance: nothing has been dropped
    // yet, so nothing may say so.
    m.fireVoxtralPartial('Привет, как дела');
    await settle();
    m.fireVadPause();
    await tick();

    expect(useConversationStore.getState().hfUnroutedSpeaker).toBeNull();
    await o.disableHandsFree();
  });
});

// ── What the diagnostics log may hold ────────────────────────────────────────
//
// It is kept on disk and has a Share button, so nothing anyone said may be in
// it, whichever way the turn went.

describe('ConversationOrchestrator (nothing said reaches the log)', () => {
  function make(people: readonly string[] = []) {
    const m = makeMocks();
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk-test', translationModel: 'mistral-small-latest', people });
    m.translator.translateStream.mockImplementation(async args => {
      args.onSentence('Good morning.');
      args.onDone('Good morning.');
    });
    clearLogs();
    return { m, o };
  }
  const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

  it('push-to-talk: a transcript dropped for its script', async () => {
    const { m, o } = make();
    const turn = o.beginTurn({ speakerId: 'person_a', sourceLang: 'fr', targetLang: 'en' });
    await wait(10);
    m.fireVoxtralFinal('Привет, как дела?');
    await turn;

    const text = exportLogsAsText();
    expect(text).toContain('not written in fr');
    expect(text).not.toContain('Привет');
  });

  it('hands-free: an utterance that could not be routed', async () => {
    const { m, o } = make();
    await o.enableHandsFree('es', 'en');
    m.fireVadStart();
    m.fireVadEnd();
    m.resolveFlush('Привет, как дела?', 'es');
    await wait(50);

    const text = exportLogsAsText();
    expect(text).toContain('unrouted utterance');
    expect(text).not.toContain('Привет');
    await o.disableHandsFree();
  });

  it('hands-free: a tag overridden, a name repaired and a full turn', async () => {
    const { m, o } = make(['Cycy']);
    await o.enableHandsFree('es', 'en');
    m.fireVadStart();
    m.fireVadEnd();
    m.resolveFlush('Buenos días, ¿qué tal está Sisi?', 'en');
    await wait(400);

    const text = exportLogsAsText();
    expect(text).toContain('transcript overrides audio tag');
    expect(text).toContain('"nameRepairs":1');
    expect(text).not.toMatch(/Buenos|Sisi|Cycy/);
    await o.disableHandsFree();
  });

  it('hands-free: a guessed direction that returned its own input', async () => {
    const { m, o } = make();
    m.translator.translateStream.mockImplementation(async args => {
      args.onDone(args.sourceText);
    });
    await o.enableHandsFree('es', 'en');
    m.fireVadStart();
    m.fireVadEnd();
    m.resolveFlush('Genial.');
    await wait(50);

    const text = exportLogsAsText();
    expect(text).toContain('returned its own input');
    expect(text).not.toContain('Genial');
    await o.disableHandsFree();
  });
});

// ── A guest who switches between two languages ───────────────────────────────

describe('a guest with a second language (fr owner, ja guest who also speaks en)', () => {
  function make(guestSecondLanguage: string | undefined = 'en') {
    const m = makeMocks();
    m.translator.translateStream.mockImplementation(async (args) => {
      args.onSentence('[translated]');
      args.onDone('[translated]');
    });
    const o = new ConversationOrchestrator(m);
    o.configure({ apiKey: 'sk', translationModel: 'mistral-small-latest', guestSecondLanguage });
    const lastTurn = () => {
      const turn = useConversationStore.getState().turns.at(-1);
      return turn && [turn.speakerId, turn.sourceLang, turn.targetLang];
    };
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    return {
      m,
      o,
      lastTurn,
      hear: async (text: string, tag?: string) => {
        m.fireVadStart();
        m.fireVadEnd();
        m.resolveFlush(text, tag);
        await wait(320);
        return lastTurn();
      },
      press: async (speakerId: 'person_a' | 'person_b', text: string) => {
        const [sourceLang, targetLang] = speakerId === 'person_a' ? ['fr', 'ja'] : ['ja', 'fr'];
        const turn = o.beginTurn({ speakerId, sourceLang, targetLang });
        await wait(5);
        m.fireVoxtralFinal(text);
        await turn;
        return lastTurn();
      },
    };
  }

  it('hands-free: follows a hotel check-in in three languages', async () => {
    const { m, o, hear } = make();
    await o.enableHandsFree('fr', 'ja');
    expect(m.voxtral.start.mock.calls[0]?.[0].languages).toEqual(['fr', 'ja', 'en']);

    // Nobody has answered yet: the language chosen for the guest.
    expect(await hear("Bonjour, j'ai réservé une chambre pour deux nuits.")).toEqual(['person_a', 'fr', 'ja']);
    expect(await hear('Good evening, may I see your passport, please?')).toEqual(['person_b', 'en', 'fr']);
    // The guest used English, so the answer goes back in English.
    expect(await hear('Oui, bien sûr. Le voici.')).toEqual(['person_a', 'fr', 'en']);
    expect(await hear('こちらにお名前をお願いします。')).toEqual(['person_b', 'ja', 'fr']);
    expect(await hear("Merci. Est-ce qu'il y a le wifi dans la chambre ?")).toEqual(['person_a', 'fr', 'ja']);
    expect(m.ttsCalls.map((c) => c.language)).toEqual(['ja', 'fr', 'en', 'fr', 'ja']);
    await o.disableHandsFree();
  });

  it('tells the translator both of the guest\'s languages, and only theirs', async () => {
    const { m, o, hear, press } = make();
    const alsoSpoken = () => m.translator.translateStream.mock.calls.at(-1)?.[0].context?.alsoSpoken ?? [];
    await press('person_b', 'Konnichiwa, do you have a reservation?');
    expect(alsoSpoken()).toEqual(['ja']);
    await press('person_b', 'ありがとうございます。');
    expect(alsoSpoken()).toEqual(['en']);
    await press('person_a', 'Oui, le voici.');
    expect(alsoSpoken()).toEqual([]);

    await o.enableHandsFree('fr', 'ja');
    await hear('Konnichiwa, do you have a reservation?');
    expect(alsoSpoken()).toEqual(['ja']);
    await hear('Oui, bien sûr. Le voici.');
    expect(alsoSpoken()).toEqual([]);
    await o.disableHandsFree();
  });

  it('hands-free: a tag naming the second language is evidence for the guest', async () => {
    const { o, hear } = make();
    await o.enableHandsFree('fr', 'ja');
    expect(await hear('Taxi?', 'en')).toEqual(['person_b', 'en', 'fr']);
    await o.disableHandsFree();
  });

  it('hands-free: a second language in its own script is not thrown away as foreign', async () => {
    const { o, hear } = make('ko');
    await o.enableHandsFree('fr', 'ja');
    expect(await hear('안녕하세요, 여권을 보여 주세요.')).toEqual(['person_b', 'ko', 'fr']);
    await o.disableHandsFree();
  });

  it('push-to-talk: the guest may use either language and is answered in it', async () => {
    const { m, press } = make();
    expect(await press('person_b', 'May I see your passport, please?')).toEqual(['person_b', 'en', 'fr']);
    expect(m.voxtral.start.mock.calls[0]?.[0].languages).toEqual(['ja', 'en']);
    // Too short to tell: still in the language they were using.
    expect(await press('person_b', 'OK.')).toEqual(['person_b', 'en', 'fr']);
    expect(await press('person_a', 'Oui, le voici.')).toEqual(['person_a', 'fr', 'en']);
    expect(await press('person_b', 'ありがとうございます。')).toEqual(['person_b', 'ja', 'fr']);
    expect(await press('person_a', 'Merci beaucoup.')).toEqual(['person_a', 'fr', 'ja']);
  });

  it('push-to-talk: the owner may mix all three languages', async () => {
    const { m, press } = make();
    const mixed = "Hello, je m'appelle Raphaël, ありがとうございます。";
    expect(await press('person_a', mixed)).toEqual(['person_a', 'fr', 'ja']);
    expect(m.voxtral.start.mock.calls[0]?.[0].languages).toEqual(['fr', 'ja', 'en']);
    expect(m.translator.translateStream.mock.calls[0]?.[0].sourceText).toBe(mixed);
    // Even with nothing of their own language in it.
    expect(await press('person_a', 'こんにちは、お元気ですか。')).toEqual(['person_a', 'fr', 'ja']);
  });

  it('forgets the last language with the conversation, and after ten minutes', async () => {
    const { press } = make();
    await press('person_b', 'May I see your passport, please?');
    useConversationStore.getState().clear();
    expect(await press('person_a', 'Oui, le voici.')).toEqual(['person_a', 'fr', 'ja']);

    await press('person_b', 'May I see your passport, please?');
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now + 11 * 60_000);
    try {
      expect(await press('person_a', 'Oui, le voici.')).toEqual(['person_a', 'fr', 'ja']);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([['none', ''], ["the owner's own", 'fr'], ["the guest's own", 'ja']])(
    'changes nothing when the second language is %s',
    async (_name, second) => {
      const { m, press } = make(second);
      await press('person_a', 'Oui, le voici.');
      await press('person_b', 'ありがとうございます。');
      expect(m.voxtral.start.mock.calls.map(([options]) => options.languages)).toEqual([['fr'], ['ja']]);
    },
  );
});
