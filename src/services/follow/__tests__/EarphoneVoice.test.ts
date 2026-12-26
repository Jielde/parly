import type {
  AudioOutputs,
  RoutedSpeechEvent,
  RoutedSpeechNative,
  RoutedSpeechRequest,
  SpeechAcceptance,
} from '../../tts/routedSpeechNative';
import { EarphoneVoice, MAX_BEHIND_S, secondsToSay } from '../EarphoneVoice';

const IN: AudioOutputs = { earphone: { kind: 'bluetooth', name: 'Buds' }, speaker: true };
const OUT: AudioOutputs = { earphone: null, speaker: true };

function fakeNative(outputs: AudioOutputs = IN) {
  const spoken: RoutedSpeechRequest[] = [];
  const state: { acceptance: SpeechAcceptance; stops: number } = { acceptance: 'accepted', stops: 0 };
  let onOutputs = (_: AudioOutputs): void => {};
  let onEvent = (_: RoutedSpeechEvent): void => {};
  const native: RoutedSpeechNative = {
    outputs: async () => outputs,
    onOutputsChanged: (l) => { onOutputs = l; return () => { onOutputs = () => {}; }; },
    voices: async () => [],
    speak: async (request) => { spoken.push(request); return state.acceptance; },
    stop: () => { state.stops += 1; },
    onUtterance: (l) => { onEvent = l; return () => { onEvent = () => {}; }; },
  };
  return {
    native,
    spoken,
    state,
    plug: (o: AudioOutputs) => onOutputs(o),
    finish: (misrouted = false) =>
      onEvent({ type: 'finish', utteranceId: spoken.at(-1)?.utteranceId ?? '', misrouted }),
  };
}

const settle = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const sentence = (seconds: number, mark: string) => mark + 'x'.repeat(seconds * 15 - 1);

async function opened(phone: ReturnType<typeof fakeNative>) {
  const states: string[] = [];
  const voice = new EarphoneVoice(phone.native, (s) => states.push(s));
  voice.open('fr');
  await settle();
  return { voice, states };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('says one sentence after the other, in the earphone', async () => {
  const phone = fakeNative();
  const { voice, states } = await opened(phone);
  expect(states.at(-1)).toBe('ready');
  voice.say('un');
  voice.say('deux');
  expect(phone.spoken.map((s) => s.text)).toEqual(['un']);
  phone.finish();
  expect(phone.spoken.map((s) => [s.text, s.output])).toEqual([['un', 'earphone'], ['deux', 'earphone']]);
  voice.close();
});

it('speeds up when late, and past that skips the oldest', async () => {
  const phone = fakeNative();
  const { voice } = await opened(phone);
  voice.say('un');
  for (const mark of ['a', 'b', 'c', 'd']) voice.say(sentence(6, mark));
  phone.finish();
  // 24 s were waiting: a and b had to go for the rest to fit.
  expect(MAX_BEHIND_S).toBeLessThan(18);
  expect(phone.spoken[1].text[0]).toBe('c');
  expect(phone.spoken[1].rate / phone.spoken[0].rate).toBeCloseTo(1.45);
  phone.finish();
  expect(phone.spoken[2].text[0]).toBe('d');
  expect(phone.spoken[2].rate / phone.spoken[0].rate).toBeCloseTo(1.25);
  voice.close();
});

it('never speaks without an earphone, and falls silent when it goes', async () => {
  const phone = fakeNative(OUT);
  const { voice, states } = await opened(phone);
  expect(states.at(-1)).toBe('no-earphone');
  voice.say('un');
  expect(phone.spoken).toHaveLength(0);
  phone.plug(IN);
  voice.say('deux');
  voice.say('trois');
  expect(phone.spoken).toHaveLength(1);
  phone.plug(OUT);
  expect(phone.state.stops).toBe(1);
  phone.finish();
  expect(phone.spoken).toHaveLength(1);
  voice.close();
});

it('gives up on a phone that plays it elsewhere, until another earphone comes', async () => {
  const phone = fakeNative();
  const { voice, states } = await opened(phone);
  voice.say('un');
  voice.say('deux');
  phone.finish(true);
  expect(states.at(-1)).toBe('unavailable');
  expect(phone.spoken).toHaveLength(1);
  phone.plug(OUT);
  phone.plug(IN);
  expect(states.at(-1)).toBe('ready');
  voice.close();
});

it('reports a missing voice', async () => {
  const phone = fakeNative();
  phone.state.acceptance = 'no-voice';
  const { voice, states } = await opened(phone);
  voice.say('un');
  await settle();
  expect(states.at(-1)).toBe('no-voice');
  voice.close();
});

it('goes on after a sentence whose end is never reported', async () => {
  const phone = fakeNative();
  const { voice } = await opened(phone);
  voice.say('un');
  voice.say('deux');
  jest.advanceTimersByTime(9_000);
  expect(phone.spoken.map((s) => s.text)).toEqual(['un', 'deux']);
  voice.close();
});

it('knows Japanese takes longer to say, letter for letter', () => {
  expect(secondsToSay('あ'.repeat(14))).toBeCloseTo(2);
  expect(secondsToSay('x'.repeat(30))).toBeCloseTo(2);
});
