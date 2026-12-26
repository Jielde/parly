// Transcribes a short clip with Mistral's file model, which hears the whole of
// it before writing a word. Slower than the realtime model and surer: see
// "Following a conversation" in docs/ARCHITECTURE.md.

import { isJsonObject, isString, parseJson } from '../../app/json';
import { isSendableKey } from '../auth/validateApiKey';

const ENDPOINT = 'https://api.mistral.ai/v1/audio/transcriptions';
export const CLIP_MODEL = 'voxtral-small-transcribe-3';
const SAMPLE_RATE = 16_000;
const BOUNDARY = 'parly-clip-7f3a91c2d4e85b60';

export interface ClipRequest {
  readonly apiKey: string;
  /** 16 kHz mono. */
  readonly pcm: Int16Array;
  /** Set when there is only one it can be. */
  readonly language?: string;
  readonly timeoutMs: number;
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0));

function wavHeader(dataBytes: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(44));
  const tag = (at: number, text: string): void =>
    ascii(text).forEach((byte, i) => view.setUint8(at + i, byte));
  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  tag(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Uint8Array(view.buffer);
}

/** The form, put together by hand: React Native's FormData only takes a file
 *  from disk, and nothing that was heard is ever written there. */
export function clipForm(pcm: Int16Array, language: string | undefined): ArrayBuffer {
  const field = (name: string, value: string): string =>
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const audio = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const parts = [
    ascii(
      field('model', CLIP_MODEL) +
        (language === undefined ? '' : field('language', language)) +
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="clip.wav"\r\n` +
        'Content-Type: audio/wav\r\n\r\n',
    ),
    wavHeader(audio.length),
    audio,
    ascii(`\r\n--${BOUNDARY}--\r\n`),
  ];
  const body = new ArrayBuffer(parts.reduce((sum, p) => sum + p.length, 0));
  const bytes = new Uint8Array(body);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return body;
}

/** The transcript. Rejects on any failure, the timeout included. */
export async function transcribeClip({ apiKey, pcm, language, timeoutMs }: ClipRequest): Promise<string> {
  if (!isSendableKey(apiKey)) throw new Error('That API key cannot be used (401)');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey.trim()}`,
        'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
      },
      body: clipForm(pcm, language),
      signal: ctrl.signal,
    });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    const answer = parseJson(await res.text());
    if (!isJsonObject(answer) || !isString(answer.text)) throw new Error('no text in the answer');
    return answer.text;
  } finally {
    clearTimeout(timer);
  }
}
