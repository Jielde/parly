import { uiStrings } from '../../../i18n/ui';
import type {
  RoutedSpeechEvent,
  RoutedSpeechNative,
  RoutedSpeechRequest,
  SpeechAcceptance,
} from '../../../services/tts/routedSpeechNative';
import { SPEAKER_TEST_TIMEOUT_MS, playSpeakerTest } from '../speakerTest';

/** Lets every promise already resolved run its continuations. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function fakePhone(acceptance: SpeechAcceptance = 'accepted') {
  const requests: RoutedSpeechRequest[] = [];
  const listeners = new Set<(event: RoutedSpeechEvent) => void>();
  const native: RoutedSpeechNative = {
    outputs: () => Promise.resolve({ earphone: { kind: 'wired', name: null }, speaker: true }),
    onOutputsChanged: () => () => undefined,
    voices: () => Promise.resolve([]),
    speak: (request) => {
      requests.push(request);
      return Promise.resolve(acceptance);
    },
    stop: () => undefined,
    onUtterance: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    native,
    requests,
    listening: () => listeners.size,
    emit: (event: RoutedSpeechEvent) => { for (const listener of listeners) listener(event); },
  };
}

describe('playSpeakerTest', () => {
  it('says the phrase on the loudspeaker, in the language given', async () => {
    const phone = fakePhone();

    const outcome = playSpeakerTest(phone.native, 'This is the phone speaker.', 'en');
    await settle();

    expect(phone.requests).toHaveLength(1);
    expect(phone.requests[0]).toMatchObject({
      text: 'This is the phone speaker.',
      output: 'speaker',
      voiceId: null,
      locale: 'en-US',
    });
    const { utteranceId } = phone.requests[0];
    phone.emit({ type: 'start', utteranceId });
    phone.emit({ type: 'finish', utteranceId, misrouted: false });

    await expect(outcome).resolves.toBe('played');
    expect(phone.listening()).toBe(0);
  });

  it('ignores what the phone says about other sentences', async () => {
    const phone = fakePhone();

    const outcome = playSpeakerTest(phone.native, 'Test.', 'en');
    await settle();
    phone.emit({ type: 'error', utteranceId: 'routed-1', message: 'x', audible: false });
    phone.emit({ type: 'finish', utteranceId: phone.requests[0].utteranceId, misrouted: false });

    await expect(outcome).resolves.toBe('played');
  });

  it('fails when the module does not take the phrase', async () => {
    const phone = fakePhone('refused');

    await expect(playSpeakerTest(phone.native, 'Test.', 'en')).resolves.toBe('failed');
    expect(phone.listening()).toBe(0);
  });

  it('fails when the phone could not play it, or played it somewhere else', async () => {
    const phone = fakePhone();

    const refused = playSpeakerTest(phone.native, 'Test.', 'en');
    await settle();
    phone.emit({
      type: 'error',
      utteranceId: phone.requests[0].utteranceId,
      message: 'the speaker output was refused',
      audible: false,
    });
    await expect(refused).resolves.toBe('failed');

    const elsewhere = playSpeakerTest(phone.native, 'Test.', 'en');
    await settle();
    phone.emit({ type: 'finish', utteranceId: phone.requests[1].utteranceId, misrouted: true });
    await expect(elsewhere).resolves.toBe('failed');
  });

  it('gives up on a phone that never answers', async () => {
    jest.useFakeTimers();
    try {
      const phone = fakePhone();

      const outcome = playSpeakerTest(phone.native, 'Test.', 'en');
      await settle();
      jest.advanceTimersByTime(SPEAKER_TEST_TIMEOUT_MS);

      await expect(outcome).resolves.toBe('failed');
      expect(phone.listening()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('has its words in every shipped language', () => {
    for (const code of ['en', 'fr', 'ja', 'es', 'de'] as const) {
      const { earphone } = uiStrings(code).settings;
      expect(earphone.testSpeaker).not.toBe('');
      expect(earphone.testSpeakerHint).not.toBe('');
      expect(earphone.testPhrase).not.toBe('');
      expect(earphone.testFailed).not.toBe('');
    }
  });
});
