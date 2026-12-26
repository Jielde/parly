import type { SavedTurn } from '../../../app/savedConversation';
import { useFollowStore } from '../../../store/followStore';
import type { TranslatorLike } from '../../pipeline/contracts';
import type { StreamingCallbacks, StreamingStartOptions } from '../../stt/VoxtralRealtimeClient';
import type { ClipRequest } from '../../stt/transcribeClip';
import { RecentAudio } from '../RecentAudio';
import { FollowSession, PAUSE_MS, type FollowConfig } from '../FollowSession';

const config: FollowConfig = {
  apiKey: 'sk',
  translationModel: 'mistral-small-latest',
  sttModel: 'voxtral-mini-transcribe-realtime-3-1',
  sttStreamingDelayMs: 480,
  people: [],
  ownerLanguage: 'fr',
  roomLanguages: ['ja', 'en'],
};

interface Socket {
  readonly options: StreamingStartOptions;
  readonly on: StreamingCallbacks;
  readonly fed: string[];
  readonly open: () => void;
  readonly fail: (e: Error) => void;
}

type Request = Parameters<TranslatorLike['translateStream']>[0];

function setup({ permission = true } = {}) {
  const sockets: Socket[] = [];
  const requests: Request[] = [];
  const said: string[] = [];
  const kept: SavedTurn[] = [];
  const calls: string[] = [];
  const clips: ClipRequest[] = [];
  /** Null: the second hearing fails, and the live transcript stands. */
  const second: { text: string | null } = { text: null };
  let mic = (_: string): void => {};
  const session = new FollowSession({
    capture: {
      hasPermission: async () => permission,
      requestPermission: async () => permission,
      startStreaming: (onData) => { calls.push('mic on'); mic = onData; },
      stopStreaming: async () => { calls.push('mic off'); },
    },
    createTranscriber: () => {
      const fed: string[] = [];
      return {
        start: (options, on) =>
          new Promise<void>((open, fail) => { sockets.push({ options, on, fed, open, fail }); }),
        feedAudio: (chunk) => { fed.push(chunk); },
        cancel: () => {},
      };
    },
    transcribeClip: async (clip) => {
      clips.push(clip);
      if (second.text === null) throw new Error('timeout');
      return second.text;
    },
    translator: { translateStream: async (r) => { requests.push(r); await new Promise(() => {}); } },
    voice: { open: () => {}, close: () => {}, silence: () => {}, say: (t) => { said.push(t); } },
    store: useFollowStore,
    releaseMicrophone: async () => { calls.push('released'); },
    history: { startNew: () => calls.push('new conversation'), keep: (t) => kept.push(t) },
  });
  return { session, sockets, requests, said, kept, calls, clips, second, speak: (chunk: string) => mic(chunk) };
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };
const lines = () => useFollowStore.getState().lines;
const status = () => useFollowStore.getState().status;

beforeEach(() => {
  jest.useFakeTimers();
  useFollowStore.setState({ status: 'off', lines: [], problem: null, readAloud: true });
});
afterEach(() => jest.useRealTimers());

async function listening() {
  const s = setup();
  await s.session.start(config);
  s.sockets[0].open();
  await settle();
  expect(status()).toBe('listening');
  return s;
}

it('takes the microphone over before opening it, and asks for voice labels', async () => {
  const s = await listening();
  expect(s.calls).toEqual(['released', 'new conversation', 'mic on']);
  expect(s.sockets[0].options).toMatchObject({ diarize: true, sessionMode: true, languages: ['ja', 'en', 'fr'] });
  s.session.stop();
});

it('keeps listening while a translation is read, and numbers the voices', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('何時に出発しますか。', 'speaker_4');
  s.sockets[0].on.onPiece?.('八時がいいです。', 'speaker_2');
  await settle();
  s.requests[0].onDone('À quelle heure partons-nous ?');
  await settle();
  expect(s.said).toEqual(['À quelle heure partons-nous ?']);
  s.speak('AAAA');
  expect(s.sockets[0].fed).toEqual(['AAAA']);
  expect(lines().map((l) => [l.voice, l.stage])).toEqual([[1, 'done'], [2, 'translating']]);
  s.session.stop();
});

it('says and keeps sentences in the order they were spoken', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('電車がまだ空いています。はい。', 'a');
  await settle();
  s.requests[1].onDone('Oui.');
  await settle();
  expect(s.said).toEqual([]);
  expect(lines()[1].translatedText).toBe('Oui.');
  s.requests[0].onDone('Le train est encore vide.');
  await settle();
  expect(s.said).toEqual(['Le train est encore vide.', 'Oui.']);
  expect(s.kept.map((t) => [t.translatedText, t.voice, t.sourceLang])).toEqual([
    ['Le train est encore vide.', 1, 'ja'],
    ['Oui.', 1, 'ja'],
  ]);
  s.session.stop();
});

it('ends a sentence nobody punctuated at the pause', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('そうですね', 'a');
  jest.advanceTimersByTime(PAUSE_MS - 1);
  expect(s.requests).toHaveLength(0);
  jest.advanceTimersByTime(1);
  await settle();
  expect(s.requests[0].sourceText).toBe('そうですね');
  s.session.stop();
});

it('leaves the owner’s own language alone', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('Je ne comprends pas ce que vous dites, mais merci. ', 'a');
  await settle();
  expect(s.requests).toHaveLength(0);
  expect(s.said).toEqual([]);
  expect(lines()[0].stage).toBe('done');
  expect(s.kept).toHaveLength(1);
  s.session.stop();
});

it('reconnects by itself, without mistaking the new voices for the old', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('はい。', 'speaker_1');
  s.sockets[0].on.onError(new Error('WebSocket closed unexpectedly'));
  expect(status()).toBe('reconnecting');
  jest.advanceTimersByTime(0);
  expect(s.sockets).toHaveLength(2);
  s.speak('BBBB');
  expect(s.sockets[1].fed).toEqual(['BBBB']);
  s.sockets[1].fail(new Error('handshake timeout'));
  await settle();
  jest.advanceTimersByTime(1_000);
  s.sockets[2].open();
  await settle();
  expect(status()).toBe('listening');
  s.sockets[2].on.onPiece?.('いいえ。', 'speaker_1');
  expect(lines().map((l) => l.voice)).toEqual([1, 2]);
  s.session.stop();
});

it('stops and says why when only the owner can fix it', async () => {
  const s = await listening();
  s.sockets[0].on.onError(new Error('HTTP 401'));
  expect(useFollowStore.getState()).toMatchObject({ status: 'off', problem: 'keyInvalid' });
  expect(s.calls).toContain('mic off');
});

it('tries a translation again, twice, then shows the original and goes on', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('はい。いいえ。', 'a');
  await settle();
  s.requests[0].onError(new Error('HTTP 500'));
  s.requests[1].onDone('Non.');
  await settle();
  jest.advanceTimersByTime(1_000);
  await settle();
  s.requests[2].onError(new Error('HTTP 429'));
  await settle();
  jest.advanceTimersByTime(4_000);
  await settle();
  s.requests[3].onError(new Error('HTTP 429'));
  await settle();
  expect(lines().map((l) => l.stage)).toEqual(['error', 'done']);
  expect(s.said).toEqual(['Non.']);
  s.session.stop();
});

it('keeps what was said just before the stop, silently, then closes the conversation', async () => {
  const s = await listening();
  s.sockets[0].on.onPiece?.('また明日', 'a');
  s.session.stop();
  expect(status()).toBe('off');
  await settle();
  s.requests[0].onDone('À demain.');
  await settle();
  expect(s.kept.map((t) => t.translatedText)).toEqual(['À demain.']);
  expect(s.said).toEqual([]);
  expect(s.calls.at(-1)).toBe('new conversation');
});

it('does not start behind the back of an owner who left, or refused the microphone', async () => {
  const left = setup();
  const starting = left.session.start(config);
  left.session.leave();
  await starting;
  expect(left.calls).not.toContain('mic on');
  expect(status()).toBe('off');

  const refused = setup({ permission: false });
  await refused.session.start(config);
  expect(useFollowStore.getState()).toMatchObject({ status: 'off', problem: 'micPermission' });
});

it('closes the microphone in the background, even while still connecting', async () => {
  const s = setup();
  const starting = s.session.start(config);
  // Android asking for the microphone: not a reason to give up.
  s.session.background();
  await starting;
  expect(status()).toBe('starting');
  expect(s.calls.at(-1)).toBe('mic on');
  s.session.background();
  expect(status()).toBe('off');
  expect(s.calls).toContain('mic off');
});

describe('the second hearing', () => {
  it('corrects a line before it is translated, shown and kept', async () => {
    const s = await listening();
    s.second.text = '髪まだ濡れとるね。';
    s.speak('AAAAAAAA');
    s.sockets[0].on.onPiece?.('今だ濡れとるね。', 'a');
    expect(lines()[0].sourceText).toBe('今だ濡れとるね。');
    await settle();
    expect(s.clips[0].pcm.length).toBeGreaterThan(0);
    // Two languages in the room: the model is left to tell which.
    expect(s.clips[0].language).toBeUndefined();
    expect(s.requests[0].sourceText).toBe('髪まだ濡れとるね。');
    expect(s.requests[0].context?.overheard).toBe(true);
    s.requests[0].onDone('Tu as encore les cheveux mouillés.');
    await settle();
    expect(lines()[0]).toMatchObject({ sourceText: '髪まだ濡れとるね。', stage: 'done' });
    expect(s.kept[0].sourceText).toBe('髪まだ濡れとるね。');
    s.session.stop();
  });

  it('is ignored when it fails or heard something else', async () => {
    const s = await listening();
    s.speak('AAAAAAAA');
    s.sockets[0].on.onPiece?.('昼ご飯は？', 'a');
    await settle();
    s.second.text = 'そうしましょう。';
    s.sockets[0].on.onPiece?.('どこで食べますか。', 'a');
    await settle();
    expect(s.requests.map((q) => q.sourceText)).toEqual(['昼ご飯は？', 'どこで食べますか。']);
    s.session.stop();
  });
});

it('keeps only the last seconds of audio', () => {
  const audio = new RecentAudio(1_000);
  for (let i = 0; i < 30; i += 1) audio.add(new Int16Array(1_600).fill(i));
  expect(audio.last(5_000)).toHaveLength(16_000);
  expect([...audio.last(100)].every((v) => v === 29)).toBe(true);
});
