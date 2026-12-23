/**
 * "Translation in the earphone": which sentences leave the ordinary speech
 * path, where they go, and how they come back to it when the routed path
 * lets them down.
 *
 * Both collaborators are fakes handed to the service: the react-native-tts
 * path it wraps, and the native module that can pick an output. The fake
 * module answers nothing by itself; each test plays the phone's part.
 */

import type { TTSLike, TTSSpeakOutcome } from '../../pipeline/ConversationOrchestrator';
import type { InstalledVoice } from '../NativeTTSService';
import {
  ROUTE_RETRY_MS,
  RoutedTTSService,
  VOICES_WAIT_MS,
  engineSpeechRate,
  outputFor,
} from '../RoutedTTSService';
import type {
  AudioOutputs,
  RoutedSpeechEvent,
  RoutedSpeechNative,
  RoutedSpeechRequest,
  SpeechAcceptance,
} from '../routedSpeechNative';

const EARPHONE: AudioOutputs = {
  earphone: { kind: 'bluetooth', name: 'Buds' },
  speaker: true,
};
const NO_EARPHONE: AudioOutputs = { earphone: null, speaker: true };

const VOICES: readonly InstalledVoice[] = [
  { id: 'fr-fr-x-local', language: 'fr-FR', quality: 400, networkConnectionRequired: false, notInstalled: false },
  { id: 'ja-jp-x-local', language: 'ja-JP', quality: 400, networkConnectionRequired: false, notInstalled: false },
];

/** Lets every promise already resolved run its continuations. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

function fakePhone(
  initial: AudioOutputs,
  voices: () => Promise<readonly InstalledVoice[]> = () => Promise.resolve(VOICES),
) {
  let outputs = initial;
  let outputsListener: ((next: AudioOutputs) => void) | null = null;
  let utteranceListener: ((event: RoutedSpeechEvent) => void) | null = null;
  const requests: RoutedSpeechRequest[] = [];
  const answers: SpeechAcceptance[] = [];
  const stop = jest.fn();
  const native: RoutedSpeechNative = {
    outputs: () => Promise.resolve(outputs),
    onOutputsChanged: (listener) => {
      outputsListener = listener;
      return () => { outputsListener = null; };
    },
    voices,
    speak: (request) => {
      requests.push(request);
      return Promise.resolve(answers.shift() ?? 'accepted');
    },
    stop,
    onUtterance: (listener) => {
      utteranceListener = listener;
      return () => { utteranceListener = null; };
    },
  };
  return {
    native,
    requests,
    stop,
    /** Whether the service ever asked to be told about the outputs. */
    watched: () => outputsListener !== null,
    /** The next speak() is answered with this instead of 'accepted'. */
    answerNext: (acceptance: SpeechAcceptance) => { answers.push(acceptance); },
    plug: (next: AudioOutputs) => {
      outputs = next;
      outputsListener?.(next);
    },
    emit: (event: RoutedSpeechEvent) => utteranceListener?.(event),
    /** Plays request `index` from start to finish. */
    play: (index: number) => {
      const { utteranceId } = requests[index];
      utteranceListener?.({ type: 'start', utteranceId });
      utteranceListener?.({ type: 'finish', utteranceId, misrouted: false });
    },
  };
}

function fakePlain() {
  const said: string[] = [];
  const finishers: Array<(outcome: TTSSpeakOutcome) => void> = [];
  const plain: jest.Mocked<TTSLike> = {
    init: jest.fn().mockResolvedValue(undefined),
    prewarm: jest.fn(),
    presetVoice: jest.fn(),
    speakChunk: jest.fn().mockImplementation((text: string) => {
      said.push(text);
      return new Promise<TTSSpeakOutcome>((resolve) => { finishers.push(resolve); });
    }),
    stop: jest.fn(),
  };
  return {
    plain,
    said,
    /** Ends the oldest sentence still being said the ordinary way. */
    finish: (outcome: TTSSpeakOutcome = 'spoken') => finishers.shift()?.(outcome),
  };
}

/** Every service a test made, stopped afterwards so that no sentence left
 *  waiting keeps its timeout alive past the test. */
const services: RoutedTTSService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.stop();
});

async function setUp(
  options: {
    enabled?: boolean;
    outputs?: AudioOutputs;
    voices?: () => Promise<readonly InstalledVoice[]>;
  } = {},
) {
  const phone = fakePhone(options.outputs ?? EARPHONE, options.voices);
  const ordinary = fakePlain();
  let enabled = options.enabled ?? true;
  const service = new RoutedTTSService({
    plain: ordinary.plain,
    native: phone.native,
    enabled: () => enabled,
  });
  services.push(service);
  await service.init();
  await settle();
  return { service, phone, ordinary, setEnabled: (next: boolean) => { enabled = next; } };
}

/** Starts a sentence whose outcome the test does not look at. */
function say(
  service: RoutedTTSService,
  text: string,
  language: string,
  listener?: 'person_a' | 'person_b',
): void {
  service.speakChunk(text, language, undefined, listener).catch(() => undefined);
}

describe('where a sentence is played', () => {
  it('is the earphone for the owner and the loudspeaker for the guest', () => {
    expect(outputFor('person_a')).toBe('earphone');
    expect(outputFor('person_b')).toBe('speaker');
  });

  it('speaks at the rate react-native-tts gives the engine', () => {
    // The library turns its 0..1 scale into the engine's before speaking.
    expect(engineSpeechRate(0.55)).toBeCloseTo(1.2);
    expect(engineSpeechRate(0.5)).toBeCloseTo(1.0);
    expect(engineSpeechRate(0.25)).toBeCloseTo(0.5);
  });

  it('changes nothing while the setting is off, earphone or not', async () => {
    const { service, phone, ordinary } = await setUp({ enabled: false });

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    ordinary.finish();

    await expect(spoken).resolves.toBe('spoken');
    expect(ordinary.said).toEqual(['Bonjour.']);
    expect(phone.requests).toEqual([]);
    // Not even listening for devices: the module is never woken.
    expect(phone.watched()).toBe(false);
  });

  it('changes nothing while no earphone is connected', async () => {
    const { service, phone, ordinary } = await setUp({ outputs: NO_EARPHONE });

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    ordinary.finish();

    await expect(spoken).resolves.toBe('spoken');
    expect(ordinary.said).toEqual(['Bonjour.']);
    expect(phone.requests).toEqual([]);
  });

  it('plays what the guest said in the earphone, in the ranked voice', async () => {
    const { service, phone, ordinary } = await setUp();
    const onStart = jest.fn();

    const spoken = service.speakChunk('Bonjour.', 'fr', onStart, 'person_a');
    await settle();

    expect(phone.requests).toHaveLength(1);
    expect(phone.requests[0]).toMatchObject({
      text: 'Bonjour.',
      output: 'earphone',
      voiceId: 'fr-fr-x-local',
      locale: 'fr-FR',
    });
    expect(phone.requests[0].rate).toBeCloseTo(1.2);
    expect(onStart).not.toHaveBeenCalled();

    phone.emit({ type: 'start', utteranceId: phone.requests[0].utteranceId });
    expect(onStart).toHaveBeenCalledTimes(1);
    phone.emit({ type: 'finish', utteranceId: phone.requests[0].utteranceId, misrouted: false });

    await expect(spoken).resolves.toBe('spoken');
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });

  it('plays what the owner said on the loudspeaker, earphone or not', async () => {
    const { service, phone, ordinary } = await setUp();

    const spoken = service.speakChunk('こんにちは。', 'ja', undefined, 'person_b');
    await settle();

    expect(phone.requests[0]).toMatchObject({ output: 'speaker', voiceId: 'ja-jp-x-local' });
    phone.play(0);
    await expect(spoken).resolves.toBe('spoken');
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });

  it('lets the engine choose by locale when no voice is listed for the language', async () => {
    const { service, phone } = await setUp();

    say(service, 'Hola.', 'es', 'person_a');
    await settle();

    expect(phone.requests[0]).toMatchObject({ voiceId: null, locale: 'es-ES' });
  });

  it('leaves a sentence with no known listener on the ordinary path', async () => {
    const { service, phone, ordinary } = await setUp();

    say(service, 'Bonjour.', 'fr');
    await settle();

    expect(ordinary.said).toEqual(['Bonjour.']);
    expect(phone.requests).toEqual([]);
  });

  it('does not send the guest a sentence on a phone with no loudspeaker', async () => {
    const { service, phone, ordinary } = await setUp({
      outputs: { earphone: EARPHONE.earphone, speaker: false },
    });

    say(service, 'こんにちは。', 'ja', 'person_b');
    await settle();

    expect(ordinary.said).toEqual(['こんにちは。']);
    expect(phone.requests).toEqual([]);
  });

  it('skips empty text without asking anyone', async () => {
    const { service, phone, ordinary } = await setUp();

    await expect(service.speakChunk('  ', 'fr', undefined, 'person_a')).resolves.toBe('skipped');
    expect(phone.requests).toEqual([]);
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });
});

describe('the queue', () => {
  it('hands sentences over in order and ends each on its own finish', async () => {
    const { service, phone } = await setUp();
    const ended: string[] = [];

    const first = service.speakChunk('Un.', 'fr', undefined, 'person_a').then(() => ended.push('un'));
    const second = service.speakChunk('Deux.', 'fr', undefined, 'person_a').then(() => ended.push('deux'));
    await settle();

    expect(phone.requests.map(r => r.text)).toEqual(['Un.', 'Deux.']);
    expect(phone.requests[0].utteranceId).not.toBe(phone.requests[1].utteranceId);
    expect(ended).toEqual([]);

    phone.play(0);
    await first;
    expect(ended).toEqual(['un']);

    phone.play(1);
    await second;
    expect(ended).toEqual(['un', 'deux']);
  });

  it('stop() silences both paths and releases every sentence waiting', async () => {
    const { service, phone, ordinary } = await setUp();

    const first = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    const second = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();
    phone.emit({ type: 'start', utteranceId: phone.requests[0].utteranceId });

    service.stop();

    await expect(first).resolves.toBe('spoken');
    await expect(second).resolves.toBe('spoken');
    expect(phone.stop).toHaveBeenCalledTimes(1);
    expect(ordinary.plain.stop).toHaveBeenCalledTimes(1);

    // Whatever the phone still says about them is about nothing awaited, and
    // must not send them round again.
    phone.emit({ type: 'error', utteranceId: phone.requests[1].utteranceId, message: 'stopped', audible: false });
    await settle();
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });

  it('stop() with nothing routed leaves the native module alone', async () => {
    const { service, phone, ordinary } = await setUp({ outputs: NO_EARPHONE });

    service.stop();

    expect(ordinary.plain.stop).toHaveBeenCalledTimes(1);
    expect(phone.stop).not.toHaveBeenCalled();
  });

  it('passes the warmup hooks straight through', async () => {
    const { service, ordinary } = await setUp();

    service.prewarm('fr');
    service.presetVoice('ja');

    expect(ordinary.plain.init).toHaveBeenCalledTimes(1);
    expect(ordinary.plain.prewarm).toHaveBeenCalledWith('fr');
    expect(ordinary.plain.presetVoice).toHaveBeenCalledWith('ja');
  });
});

describe('when the routed path fails', () => {
  it('says the sentence the ordinary way, and the ones queued behind it, in order', async () => {
    const { service, phone, ordinary } = await setUp();

    const first = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    const second = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();
    expect(phone.requests).toHaveLength(2);

    // The phone refuses the output before a sound is made.
    phone.emit({
      type: 'error',
      utteranceId: phone.requests[0].utteranceId,
      message: 'the earphone output was refused',
      audible: false,
    });
    await settle();

    // Everything still queued natively is cancelled, so it cannot play over
    // the sentences being said again.
    expect(phone.stop).toHaveBeenCalledTimes(1);
    expect(ordinary.said).toEqual(['Un.', 'Deux.']);

    ordinary.finish();
    ordinary.finish('error');
    await expect(first).resolves.toBe('spoken');
    await expect(second).resolves.toBe('error');
  });

  it('rests routing afterwards, then tries again', async () => {
    const { service, phone, ordinary } = await setUp();
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      say(service, 'Un.', 'fr', 'person_a');
      await settle();
      phone.emit({ type: 'error', utteranceId: phone.requests[0].utteranceId, message: 'x', audible: false });
      await settle();
      ordinary.finish();
      await settle();

      // Next sentence: straight to the ordinary path, no native attempt.
      say(service, 'Deux.', 'fr', 'person_a');
      await settle();
      expect(phone.requests).toHaveLength(1);
      expect(ordinary.said).toEqual(['Un.', 'Deux.']);
      ordinary.finish();
      await settle();

      clock.mockReturnValue(now + ROUTE_RETRY_MS + 1);
      say(service, 'Trois.', 'fr', 'person_a');
      await settle();
      expect(phone.requests).toHaveLength(2);
      expect(phone.requests[1].text).toBe('Trois.');
    } finally {
      clock.mockRestore();
    }
  });

  it('tries again at once when the devices change', async () => {
    const { service, phone, ordinary } = await setUp();

    say(service, 'Un.', 'fr', 'person_a');
    await settle();
    phone.emit({ type: 'error', utteranceId: phone.requests[0].utteranceId, message: 'x', audible: false });
    await settle();
    ordinary.finish();
    await settle();

    phone.plug(NO_EARPHONE);
    phone.plug(EARPHONE);
    await settle();
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();

    expect(phone.requests.map(r => r.text)).toEqual(['Un.', 'Deux.']);
  });

  it('keeps resting when the phone only announces the same devices again', async () => {
    const { service, phone, ordinary } = await setUp();

    say(service, 'Un.', 'fr', 'person_a');
    await settle();
    phone.emit({ type: 'error', utteranceId: phone.requests[0].utteranceId, message: 'x', audible: false });
    await settle();
    ordinary.finish();
    await settle();

    // One Bluetooth connection is several device events, all saying the same.
    phone.plug(EARPHONE);
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();

    expect(phone.requests.map(r => r.text)).toEqual(['Un.']);
    expect(ordinary.said).toEqual(['Un.', 'Deux.']);
  });

  it('keeps the rest of a reply on the ordinary path while its start is re-said there', async () => {
    const { service, phone, ordinary } = await setUp();

    say(service, 'Un.', 'fr', 'person_a');
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();
    phone.emit({ type: 'error', utteranceId: phone.requests[0].utteranceId, message: 'x', audible: false });
    await settle();
    expect(ordinary.said).toEqual(['Un.', 'Deux.']);

    // The devices change while "Un." is still being re-said: routing may be
    // tried again, but not by a sentence of this reply.
    phone.plug(NO_EARPHONE);
    phone.plug(EARPHONE);
    await settle();
    say(service, 'Trois.', 'fr', 'person_a');
    await settle();

    expect(phone.requests.map(r => r.text)).toEqual(['Un.', 'Deux.']);
    expect(ordinary.said).toEqual(['Un.', 'Deux.']);

    // It is said after them, not over them.
    ordinary.finish();
    ordinary.finish();
    await settle();
    expect(ordinary.said).toEqual(['Un.', 'Deux.', 'Trois.']);
    expect(phone.requests).toHaveLength(2);
  });

  it('lets the sentence playing finish when the next one is not taken', async () => {
    const { service, phone, ordinary } = await setUp();

    const playing = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    phone.emit({ type: 'start', utteranceId: phone.requests[0].utteranceId });

    // The other direction, in a language the routed engine has no voice for,
    // and a second sentence of that reply right behind it.
    phone.answerNext('no-voice');
    const refused = service.speakChunk('안녕하세요.', 'ko', undefined, 'person_b');
    const behind = service.speakChunk('감사합니다.', 'ko', undefined, 'person_b');
    await settle();

    // "Bonjour." is not cut off, and nothing is said over it.
    expect(phone.stop).not.toHaveBeenCalled();
    expect(ordinary.said).toEqual([]);
    // The sentence behind the refused one was never offered to the module.
    expect(phone.requests.map(r => r.text)).toEqual(['Bonjour.', '안녕하세요.']);

    phone.emit({ type: 'finish', utteranceId: phone.requests[0].utteranceId, misrouted: false });
    await expect(playing).resolves.toBe('spoken');
    await settle();

    expect(ordinary.said).toEqual(['안녕하세요.', '감사합니다.']);
    ordinary.finish();
    ordinary.finish();
    await expect(refused).resolves.toBe('spoken');
    await expect(behind).resolves.toBe('spoken');
  });

  it('stop() releases a sentence waiting behind one that is playing', async () => {
    const { service, phone, ordinary } = await setUp();

    say(service, 'Bonjour.', 'fr', 'person_a');
    await settle();
    phone.emit({ type: 'start', utteranceId: phone.requests[0].utteranceId });
    phone.answerNext('refused');
    const waiting = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();

    service.stop();

    await expect(waiting).resolves.toBe('spoken');
    await settle();
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });

  it('does not start a sentence over once part of it was heard', async () => {
    const { service, phone, ordinary } = await setUp();

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    const { utteranceId } = phone.requests[0];
    phone.emit({ type: 'start', utteranceId });
    phone.emit({ type: 'error', utteranceId, message: 'audio write failed', audible: true });

    await expect(spoken).resolves.toBe('error');
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
    expect(phone.stop).not.toHaveBeenCalled();
  });

  it('falls back when the module does not take the sentence at all', async () => {
    const { service, phone, ordinary } = await setUp();
    phone.answerNext('refused');

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();

    expect(ordinary.said).toEqual(['Bonjour.']);
    ordinary.finish();
    await expect(spoken).resolves.toBe('spoken');
  });

  it('keeps one language off the routed path when the engine has no voice for it', async () => {
    const { service, phone, ordinary } = await setUp();
    phone.answerNext('no-voice');

    // The ordinary path makes its own finding, and that is what is reported.
    const korean = service.speakChunk('안녕하세요.', 'ko', undefined, 'person_a');
    await settle();
    expect(ordinary.said).toEqual(['안녕하세요.']);
    ordinary.finish('no-voice');
    await expect(korean).resolves.toBe('no-voice');

    // Korean is not asked of the module again...
    say(service, '감사합니다.', 'ko', 'person_a');
    await settle();
    expect(phone.requests).toHaveLength(1);
    ordinary.finish('no-voice');
    await settle();

    // ...while the other language of the conversation is still routed.
    say(service, 'こんにちは。', 'ja', 'person_b');
    await settle();
    expect(phone.requests).toHaveLength(2);
    expect(phone.requests[1]).toMatchObject({ text: 'こんにちは。', output: 'speaker' });
  });
});

describe('when the routed engine is slow to start', () => {
  const never = (): Promise<readonly InstalledVoice[]> => new Promise(() => undefined);

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('stop() releases a sentence still waiting for the voice list', async () => {
    const { service, phone, ordinary } = await setUp({ voices: never });

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    expect(phone.requests).toEqual([]);

    service.stop();

    await expect(spoken).resolves.toBe('spoken');
    await settle();
    expect(phone.requests).toEqual([]);
    expect(ordinary.plain.speakChunk).not.toHaveBeenCalled();
  });

  it('says the sentence the ordinary way after a short wait, and the next ones at once', async () => {
    const { service, phone, ordinary } = await setUp({ voices: never });

    const first = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    const second = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();
    expect(ordinary.said).toEqual([]);

    jest.advanceTimersByTime(VOICES_WAIT_MS);
    await settle();

    expect(ordinary.said).toEqual(['Un.', 'Deux.']);
    expect(phone.requests).toEqual([]);
    ordinary.finish();
    ordinary.finish();
    await expect(first).resolves.toBe('spoken');
    await expect(second).resolves.toBe('spoken');

    // The engine is still silent: nobody waits for it a second time.
    say(service, 'Trois.', 'fr', 'person_a');
    await settle();
    expect(ordinary.said).toEqual(['Un.', 'Deux.', 'Trois.']);
  });

  it('routes again once the voice list has arrived', async () => {
    let arrive: (voices: readonly InstalledVoice[]) => void = () => undefined;
    const late = (): Promise<readonly InstalledVoice[]> =>
      new Promise((resolve) => { arrive = resolve; });
    const { service, phone, ordinary } = await setUp({ voices: late });

    say(service, 'Un.', 'fr', 'person_a');
    await settle();
    jest.advanceTimersByTime(VOICES_WAIT_MS);
    await settle();
    expect(ordinary.said).toEqual(['Un.']);
    ordinary.finish();
    await settle();

    arrive(VOICES);
    await settle();
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();

    expect(phone.requests.map(r => r.text)).toEqual(['Deux.']);
    expect(phone.requests[0].voiceId).toBe('fr-fr-x-local');
  });
});

describe('when the earphone comes and goes', () => {
  it('starts routing at the next sentence after it connects', async () => {
    const { service, phone, ordinary } = await setUp({ outputs: NO_EARPHONE });

    const before = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    await settle();
    expect(ordinary.said).toEqual(['Un.']);
    ordinary.finish();
    await before;

    phone.plug(EARPHONE);
    await settle();

    const after = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();
    expect(phone.requests.map(r => r.text)).toEqual(['Deux.']);
    expect(phone.requests[0].voiceId).toBe('fr-fr-x-local');
    phone.play(0);
    await expect(after).resolves.toBe('spoken');
  });

  it('keeps a reply already under way on the path it started on', async () => {
    const { service, phone, ordinary } = await setUp({ outputs: NO_EARPHONE });

    say(service, 'Un.', 'fr', 'person_a');
    await settle();
    phone.plug(EARPHONE);
    await settle();

    // "Un." is still being said by the ordinary engine: a routed "Deux."
    // would play over it.
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();

    expect(ordinary.said).toEqual(['Un.', 'Deux.']);
    expect(phone.requests).toEqual([]);
  });

  it('goes back to the ordinary path at the next sentence after it disconnects', async () => {
    const { service, phone, ordinary } = await setUp();

    const routed = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    await settle();
    expect(phone.requests).toHaveLength(1);

    phone.plug(NO_EARPHONE);
    const plain = service.speakChunk('Deux.', 'fr', undefined, 'person_a');
    await settle();

    // Not yet: the routed sentence is still playing, on whatever output the
    // system moved it to.
    expect(ordinary.said).toEqual([]);

    phone.play(0);
    await expect(routed).resolves.toBe('spoken');
    await settle();

    expect(ordinary.said).toEqual(['Deux.']);
    expect(phone.requests).toHaveLength(1);
    expect(phone.stop).not.toHaveBeenCalled();
    ordinary.finish();
    await expect(plain).resolves.toBe('spoken');
  });

  it('follows the setting from one sentence to the next', async () => {
    const { service, phone, ordinary, setEnabled } = await setUp();

    setEnabled(false);
    const off = service.speakChunk('Un.', 'fr', undefined, 'person_a');
    await settle();
    expect(ordinary.said).toEqual(['Un.']);
    ordinary.finish();
    await off;

    setEnabled(true);
    say(service, 'Deux.', 'fr', 'person_a');
    await settle();
    expect(phone.requests.map(r => r.text)).toEqual(['Deux.']);
  });
});

describe('without the native module', () => {
  it('is the ordinary path and nothing else', async () => {
    const ordinary = fakePlain();
    const service = new RoutedTTSService({ plain: ordinary.plain, native: null, enabled: () => true });
    await service.init();

    const spoken = service.speakChunk('Bonjour.', 'fr', undefined, 'person_a');
    await settle();
    ordinary.finish();

    await expect(spoken).resolves.toBe('spoken');
    service.stop();
    expect(ordinary.plain.stop).toHaveBeenCalledTimes(1);
  });
});
