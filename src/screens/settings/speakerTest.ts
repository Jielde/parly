import { SPEECH_RATE, toTtsLocale } from '../../services/tts/NativeTTSService';
import { engineSpeechRate } from '../../services/tts/RoutedTTSService';
import type { RoutedSpeechNative } from '../../services/tts/routedSpeechNative';

export type SpeakerTestOutcome = 'played' | 'failed';

/** Longer than the phrase by far: a test nobody hears end must still end. */
export const SPEAKER_TEST_TIMEOUT_MS = 15_000;

let tests = 0;

/**
 * Says `phrase` on the phone's loudspeaker the way a translation for the
 * guest is said while an earphone is connected: same module, same output.
 *
 * It exists because of how Android keeps volume: one level per output. With
 * an earphone connected the volume keys move the earphone's level, and the
 * loudspeaker plays at whatever it was last left on, which the app can
 * neither read nor change. The owner can only find out by listening.
 */
export function playSpeakerTest(
  native: RoutedSpeechNative,
  phrase: string,
  language: string,
): Promise<SpeakerTestOutcome> {
  tests += 1;
  const utteranceId = `speaker-test-${tests}`;
  return new Promise<SpeakerTestOutcome>((resolve) => {
    const end = (outcome: SpeakerTestOutcome): void => {
      clearTimeout(cap);
      unsubscribe();
      resolve(outcome);
    };
    const cap = setTimeout(() => end('failed'), SPEAKER_TEST_TIMEOUT_MS);
    const unsubscribe = native.onUtterance((event) => {
      if (event.utteranceId !== utteranceId) return;
      if (event.type === 'finish') end(event.misrouted ? 'failed' : 'played');
      else if (event.type === 'error') end('failed');
    });
    native
      .speak({
        utteranceId,
        text: phrase,
        // The engine's own choice for the language: this tests the output,
        // not the voice.
        voiceId: null,
        locale: toTtsLocale(language),
        rate: engineSpeechRate(SPEECH_RATE),
        output: 'speaker',
      })
      .then(
        (acceptance) => { if (acceptance !== 'accepted') end('failed'); },
        () => end('failed'),
      );
  });
}
