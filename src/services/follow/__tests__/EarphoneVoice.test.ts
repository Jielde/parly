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
    /** The end of the sentence with this text. */
    finish: (text: string, misrouted = false) =>
      onEvent({
        type: 'finish',
        utteranceId: spoken.filter((s) => s.text === text).at(-1)?.utteranceId ?? '',
        misrouted,
      }),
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

it('hands the phone one sentence ahead, in order, in the earphone', async () => {
  const phone = fakeNative();
  const { voice, states } = await opened(phone);
  expect(states.at(-1)).toBe('ready');
  for (const text of ['un', 'deux', 'trois']) voice.say(text);
  expect(phone.spoken.map((s) => s.text)).toEqual(['un', 'deux']);
  phone.finish('un');
  expect(phone.spoken.map((s) => [s.text, s.output])).toEqual([
    ['un', 'earphone'],
    ['deux', 'earphone'],
    ['trois', 'earphone'],
  ]);
  voice.close();
});

it('speeds up as soon as it is late, and slows down once it is not', async () => {
  const phone = fakeNative();
  const { voice } = await opened(phone);
  const speed = (i: number) => phone.spoken[i].rate / phone.spoken[0].rate;
  const [first, second, third] = [sentence(3, 'a'), sentence(3, 'b'), sentence(3, 'c')];
  voice.say(first);
  jest.advanceTimersByTime(2_000);
  voice.say(second); // 1 s of the first is left
  expect(speed(1)).toBeCloseTo(1.25);
  voice.say(third);
  phone.finish(first); // 2.4 s of the second are left
  expect(speed(2)).toBeCloseTo(1.45);
  phone.finish(second);
  phone.finish(third);
  voice.say('un');
  expect(speed(3)).toBeCloseTo(1);
  voice.close();
});

it('skips the oldest when too much is waiting', async () => {
  const phone = fakeNative();
  const { voice } = await opened(phone);
  voice.say('un');
  voice.say('deux');
  for (const mark of ['a', 'b', 'c', 'd']) voice.say(sentence(6, mark));
  phone.finish('un');
  // 24 s were waiting: a and b had to go for the rest to fit.
  expect(MAX_BEHIND_S).toBeLessThan(18);
  phone.finish('deux');
  expect(phone.spoken.map((s) => s.text[0])).toEqual(['u', 'd', 'c', 'd']);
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
  voice.say('quatre');
  expect(phone.spoken).toHaveLength(2);
  phone.plug(OUT);
  expect(phone.state.stops).toBe(1);
  phone.finish('deux');
  expect(phone.spoken).toHaveLength(2);
  voice.close();
});

it('gives up on a phone that plays it elsewhere, until another earphone comes', async () => {
  const phone = fakeNative();
  const { voice, states } = await opened(phone);
  voice.say('un');
  voice.say('deux');
  voice.say('trois');
  phone.finish('un', true);
  expect(states.at(-1)).toBe('unavailable');
  // The one already handed over is silenced, the others never leave.
  expect(phone.state.stops).toBe(1);
  expect(phone.spoken).toHaveLength(2);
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
  // The phone drops both when it is stopped, so the second goes again.
  expect(phone.state.stops).toBe(1);
  expect(phone.spoken.map((s) => s.text)).toEqual(['un', 'deux', 'deux']);
  voice.close();
});

it('knows Japanese takes longer to say, letter for letter', () => {
  expect(secondsToSay('あ'.repeat(14))).toBeCloseTo(2);
  expect(secondsToSay('x'.repeat(30))).toBeCloseTo(2);
});
