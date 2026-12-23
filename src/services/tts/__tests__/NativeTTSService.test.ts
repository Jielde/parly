/**
 * Which installed voice reads a language.
 *
 * The engine lists voices in no useful order, and the first one for a base
 * language used to win — so the same phone could read Spanish as es-US with
 * es-ES installed, or wait on a network voice with an offline one beside it.
 *
 * `pickVoice` is pure and is tested as such. The last block goes through the
 * service against the react-native-tts stand-in from jest.setup.js (a native
 * module; there is nothing else to run against) to pin that the choice is
 * what actually reaches the engine, and that 'no-voice' still means what it
 * did.
 */

import Tts from 'react-native-tts';
import { nativeTTSService, pickVoice, type InstalledVoice } from '../NativeTTSService';

function voice(
  id: string,
  language: string,
  traits: Partial<Omit<InstalledVoice, 'id' | 'language'>> = {},
): InstalledVoice {
  return {
    id,
    language,
    quality: 300,
    networkConnectionRequired: false,
    notInstalled: false,
    ...traits,
  };
}

describe('pickVoice', () => {
  it('reads Japanese with the ja-JP voice, wherever it sits in the list', () => {
    const voices = [
      voice('en-us-x-sfg-local', 'en-US'),
      voice('ja-jp-x-htm-local', 'ja-JP'),
      voice('es-es-x-eea-local', 'es-ES'),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-htm-local');
    expect(pickVoice([...voices].reverse(), 'ja')?.id).toBe('ja-jp-x-htm-local');
  });

  it('prefers the locale the short code stands for over the first one listed', () => {
    const voices = [
      voice('es-us-x-sfb-local', 'es-US', { quality: 500 }),
      voice('es-es-x-eea-local', 'es-ES', { quality: 300 }),
      voice('pt-pt-x-jmn-local', 'pt-PT'),
      voice('pt-br-x-afs-local', 'pt-BR'),
    ];
    // Locale outranks quality: a better voice with the wrong accent is not
    // the better voice.
    expect(pickVoice(voices, 'es')?.id).toBe('es-es-x-eea-local');
    expect(pickVoice(voices, 'pt')?.id).toBe('pt-br-x-afs-local');
  });

  it('takes a full tag at its word', () => {
    const voices = [voice('pt-br-x-afs-local', 'pt-BR'), voice('pt-pt-x-jmn-local', 'pt-PT')];
    expect(pickVoice(voices, 'pt-PT')?.id).toBe('pt-pt-x-jmn-local');
    expect(pickVoice(voices, 'pt_pt')?.id).toBe('pt-pt-x-jmn-local');
  });

  it('matches locales however the engine spells them', () => {
    expect(pickVoice([voice('a', 'ja_JP'), voice('b', 'ja')], 'ja')?.id).toBe('a');
    expect(pickVoice([voice('b', 'JA'), voice('a', 'JA-jp')], 'ja')?.id).toBe('a');
  });

  it('prefers a voice that works on the device over one that needs the network', () => {
    const voices = [
      voice('ja-jp-x-htm-network', 'ja-JP', { networkConnectionRequired: true, quality: 500 }),
      voice('ja-jp-x-htm-local', 'ja-JP', { quality: 300 }),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-htm-local');
  });

  it('then prefers the higher quality', () => {
    const voices = [
      voice('ja-jp-x-jab-local', 'ja-JP', { quality: 200 }),
      voice('ja-jp-x-jad-local', 'ja-JP', { quality: 400 }),
      voice('ja-jp-x-jac-local', 'ja-JP', { quality: 300 }),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-jad-local');
  });

  it('breaks a dead tie the same way in any order', () => {
    const voices = [
      voice('ja-jp-x-jac-local', 'ja-JP'),
      voice('ja-jp-x-jab-local', 'ja-JP'),
      voice('ja-jp-x-jad-local', 'ja-JP'),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-jab-local');
    expect(pickVoice([...voices].reverse(), 'ja')?.id).toBe('ja-jp-x-jab-local');
  });

  it('does not let a voice with no quality figure win or lose on NaN', () => {
    const voices = [
      voice('ja-jp-x-nan-local', 'ja-JP', { quality: Number.NaN }),
      voice('ja-jp-x-jab-local', 'ja-JP', { quality: 100 }),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-jab-local');
  });

  it('falls back within the language when the wanted locale is not installed', () => {
    // A network voice in the right language still beats silence.
    const voices = [
      voice('en-in-x-ene-network', 'en-IN', { networkConnectionRequired: true }),
      voice('en-gb-x-gba-local', 'en-GB'),
    ];
    expect(pickVoice(voices, 'en')?.id).toBe('en-gb-x-gba-local');
    expect(pickVoice([voices[0]], 'en')?.id).toBe('en-in-x-ene-network');
  });

  it('skips voices that are listed but not installed', () => {
    const voices = [
      voice('ja-jp-x-jad-local', 'ja-JP', { notInstalled: true, quality: 500 }),
      voice('ja-jp-x-jab-local', 'ja-JP', { quality: 100 }),
    ];
    expect(pickVoice(voices, 'ja')?.id).toBe('ja-jp-x-jab-local');
    expect(pickVoice([voices[0]], 'ja')).toBeUndefined();
  });

  it('never answers a voice for another language', () => {
    const voices = [voice('en-us-x-sfg-local', 'en-US'), voice('jv-id-x-jvf-local', 'jv-ID')];
    expect(pickVoice(voices, 'ja')).toBeUndefined();
    expect(pickVoice([], 'ja')).toBeUndefined();
  });
});

describe('nativeTTSService — the chosen voice is the one the engine gets', () => {
  const tts = jest.mocked(Tts);

  it('applies the ranked voice, and still reports no-voice instead of a wrong one', async () => {
    tts.voices.mockResolvedValue([
      { ...voice('ja-jp-x-htm-network', 'ja-JP', { networkConnectionRequired: true }), name: 'n', latency: 400 },
      { ...voice('en-us-x-sfg-local', 'en-US'), name: 'e', latency: 200 },
      { ...voice('ja-jp-x-jab-local', 'ja-JP'), name: 'j', latency: 200 },
    ]);
    // Finish every utterance as soon as its listener is attached, so
    // speakChunk resolves the way it does when the engine plays the chunk.
    tts.addEventListener.mockImplementation((type, handler) => {
      if (type === 'tts-finish') queueMicrotask(() => handler({ utteranceId: 'utterance-1' }));
      return { remove: () => undefined };
    });

    await expect(nativeTTSService.speakChunk('こんにちは。', 'ja')).resolves.toBe('spoken');
    expect(tts.setDefaultVoice).toHaveBeenLastCalledWith('ja-jp-x-jab-local');
    expect(tts.setDefaultLanguage).not.toHaveBeenCalled();

    // No Korean voice, and the engine refuses the locale too: nothing is
    // spoken, and the Japanese voice is not borrowed for it.
    tts.speak.mockClear();
    tts.setDefaultLanguage.mockRejectedValue(new Error('lang_not_supported'));
    await expect(nativeTTSService.speakChunk('안녕하세요.', 'ko')).resolves.toBe('no-voice');
    expect(tts.speak).not.toHaveBeenCalled();
    expect(tts.setDefaultVoice).toHaveBeenCalledTimes(1);
    expect(nativeTTSService.hasVoiceFor('ko')).toBe(false);
    expect(nativeTTSService.hasVoiceFor('ja')).toBe(true);
  });

  it('asks the engine again once a voice has had time to be installed', async () => {
    // Follows the test above: Korean was refused a moment ago.
    expect(nativeTTSService.hasVoiceFor('ko')).toBe(false);
    tts.setDefaultLanguage.mockClear();
    tts.speak.mockClear();

    // Still fresh: the verdict is trusted, the engine is not asked.
    await expect(nativeTTSService.speakChunk('안녕하세요.', 'ko')).resolves.toBe('no-voice');
    expect(tts.setDefaultLanguage).not.toHaveBeenCalled();

    // The owner installs a Korean voice from Android's settings and comes
    // back. The list is read again and the new voice is the one applied.
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    try {
      tts.voices.mockResolvedValue([
        { ...voice('ja-jp-x-jab-local', 'ja-JP'), name: 'j', latency: 200 },
        { ...voice('ko-kr-x-ism-local', 'ko-KR'), name: 'k', latency: 200 },
      ]);
      await expect(nativeTTSService.speakChunk('안녕하세요.', 'ko')).resolves.toBe('spoken');
      expect(tts.setDefaultVoice).toHaveBeenLastCalledWith('ko-kr-x-ism-local');
      expect(nativeTTSService.hasVoiceFor('ko')).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
});

describe('nativeTTSService — event subscription', () => {
  it('calls addEventListener as a method of the engine, not detached from it', async () => {
    // The library's method reads `this`; called detached it threw on device
    // after every speak(), so no turn ever learned its audio had played.
    const tts = jest.mocked(Tts);
    const receivers: (typeof Tts)[] = [];
    tts.addEventListener.mockImplementation(function (this: typeof Tts, type, handler) {
      receivers.push(this);
      if (type === 'tts-finish') queueMicrotask(() => handler({ utteranceId: 'utterance-1' }));
      return { remove: () => undefined };
    });

    await expect(nativeTTSService.speakChunk('こんにちは。', 'ja')).resolves.toBe('spoken');
    expect(receivers.length).toBeGreaterThan(0);
    for (const receiver of receivers) expect(receiver).toBe(Tts);
  });
});
