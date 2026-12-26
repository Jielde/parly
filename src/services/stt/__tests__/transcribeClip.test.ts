import { globals } from '../../../testing/globals';
import { clipForm, transcribeClip } from '../transcribeClip';

const pcm = Int16Array.from([1, -2, 300]);
const realFetch = globals.fetch;
afterEach(() => {
  globals.fetch = realFetch;
});

const answer = (status: number, body: string) => {
  globals.fetch = async () => ({ status, text: async () => body });
};
const ask = () => transcribeClip({ apiKey: 'sk', pcm, language: 'ja', timeoutMs: 1_000 });

it('sends the clip as a WAV file in a form', () => {
  const bytes = new Uint8Array(clipForm(pcm, 'ja'));
  const text = String.fromCharCode(...bytes);
  expect(text).toContain('name="language"\r\n\r\nja\r\n');
  const wav = text.indexOf('RIFF');
  const view = new DataView(bytes.buffer, wav);
  expect(view.getUint32(24, true)).toBe(16_000);
  expect(view.getUint32(40, true)).toBe(6);
  expect([44, 46, 48].map((at) => view.getInt16(at, true))).toEqual([1, -2, 300]);
  expect(text.slice(wav + 50)).toMatch(/^\r\n--[\w-]+--\r\n$/);
  expect(String.fromCharCode(...new Uint8Array(clipForm(pcm, undefined)))).not.toContain('language');
});

it('returns the transcript, and rejects on anything else', async () => {
  answer(200, '{"text":"はい。"}');
  await expect(ask()).resolves.toBe('はい。');
  answer(429, '{}');
  await expect(ask()).rejects.toThrow('HTTP 429');
  answer(200, '{}');
  await expect(ask()).rejects.toThrow('no text');
});

it('gives up in time, and never sends an unsendable key', async () => {
  const calls: string[] = [];
  globals.fetch = (url: string, init: { signal: AbortSignal }) => {
    calls.push(url);
    return new Promise<never>((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
  };
  await expect(transcribeClip({ apiKey: 'sk', pcm, timeoutMs: 5 })).rejects.toThrow('aborted');
  await expect(transcribeClip({ apiKey: 'clé', pcm, timeoutMs: 5 })).rejects.toThrow('401');
  expect(calls).toHaveLength(1);
});
