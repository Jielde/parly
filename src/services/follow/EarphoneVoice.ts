// Reads a followed conversation into the owner's earphone, without falling
// behind it. The people in the room do not wait for the phone, so a queue that
// only ever grew would soon be about something said a minute ago: the voice
// speeds up when it is late, and past that skips the oldest sentences. They
// stay on the screen, where nothing is ever dropped.
//
// Earphone or nothing. The microphone stays open all the while, and the phone
// has no echo cancellation: one sentence on the loudspeaker would be heard,
// transcribed and translated in its turn.

import { errorMessage } from '../../app/errors';
import { log } from '../log/logStore';
import { SPEECH_RATE, pickVoice, toTtsLocale, type InstalledVoice } from '../tts/NativeTTSService';
import { engineSpeechRate } from '../tts/RoutedTTSService';
import type { AudioOutputs, RoutedSpeechEvent, RoutedSpeechNative } from '../tts/routedSpeechNative';

/** Seconds of speech waiting, this sentence included, above which it is read
 *  faster. Faster than the last step stops being understood. */
export const SPEED_UP_STEPS = [
  { above: 10, factor: 1.45 },
  { above: 5, factor: 1.25 },
] as const;
/** More than this waiting and the oldest sentences are skipped. */
export const MAX_BEHIND_S = 16;

/** Reading speed at the normal rate, to tell how long a sentence will take. */
const CHARS_PER_SECOND = 15;
const CJK_CHARS_PER_SECOND = 7;
const CJK_LETTER = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

/** Twice the time it should take, plus the engine's own start: past that, the
 *  event that would have ended it is not coming. */
const patienceMs = (seconds: number) => 8_000 + seconds * 2_000;

export type VoiceState =
  | 'ready'
  | 'no-earphone'
  /** The phone has no voice for the owner's language. */
  | 'no-voice'
  /** The phone sent the sound elsewhere, or has no such module. */
  | 'unavailable';

export function secondsToSay(text: string): number {
  return text.length / (CJK_LETTER.test(text) ? CJK_CHARS_PER_SECOND : CHARS_PER_SECOND);
}

interface Waiting {
  readonly text: string;
  readonly seconds: number;
}

export class EarphoneVoice {
  private queue: Waiting[] = [];
  private speaking: { readonly id: string; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  private outputs: AudioOutputs | null = null;
  private voices: readonly InstalledVoice[] = [];
  private trouble: 'no-voice' | 'unavailable' | null = null;
  private language = '';
  private sequence = 0;
  private skipped = 0;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly native: RoutedSpeechNative | null,
    private readonly onState: (state: VoiceState) => void,
  ) {}

  get state(): VoiceState {
    if (this.native === null) return 'unavailable';
    if (this.outputs === null || this.outputs.earphone === null) return 'no-earphone';
    return this.trouble ?? 'ready';
  }

  /** Follow the earphone and get the engine ready. */
  open(language: string): void {
    this.close();
    this.language = language;
    this.trouble = null;
    this.skipped = 0;
    const { native } = this;
    this.onState(this.state);
    if (native === null) return;
    const offOutputs = native.onOutputsChanged((outputs) => this.noteOutputs(outputs));
    const offUtterance = native.onUtterance((event) => this.onUtterance(event));
    this.unsubscribe = () => {
      offOutputs();
      offUtterance();
    };
    native.outputs().then(
      (outputs) => {
        if (this.outputs === null && this.unsubscribe !== null) this.noteOutputs(outputs);
      },
      (cause: unknown) => log.warn('[follow] could not read the audio outputs', errorMessage(cause)),
    );
    native.voices().then(
      (voices) => { this.voices = voices; },
      (cause: unknown) => log.warn('[follow] could not list voices', errorMessage(cause)),
    );
  }

  close(): void {
    this.silence();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.outputs = null;
    if (this.skipped > 0) log.info(`[follow] ${this.skipped} sentence(s) not read aloud, to keep up`);
    this.skipped = 0;
  }

  say(text: string): void {
    if (text.trim() === '' || this.state !== 'ready') return;
    this.queue.push({ text, seconds: secondsToSay(text) });
    while (this.queue.length > 1 && this.behind() > MAX_BEHIND_S) {
      this.queue.shift();
      this.skipped += 1;
    }
    this.next();
  }

  /** Stop now, and forget what was waiting. */
  silence(): void {
    this.queue = [];
    if (this.speaking === null) return;
    clearTimeout(this.speaking.timer);
    this.speaking = null;
    this.native?.stop();
  }

  private behind(): number {
    return this.queue.reduce((sum, w) => sum + w.seconds, 0);
  }

  private next(): void {
    const { native } = this;
    if (native === null || this.speaking !== null || this.state !== 'ready') return;
    const behind = this.behind();
    const waiting = this.queue.shift();
    if (waiting === undefined) return;
    const factor = SPEED_UP_STEPS.find((step) => behind > step.above)?.factor ?? 1;
    this.sequence += 1;
    const id = `follow-${this.sequence}`;
    const timer = setTimeout(() => {
      log.warn('[follow] a sentence never ended; going on');
      native.stop();
      this.ended(id);
    }, patienceMs(waiting.seconds));
    this.speaking = { id, timer };
    void native
      .speak({
        utteranceId: id,
        text: waiting.text,
        voiceId: pickVoice(this.voices, this.language)?.id ?? null,
        locale: toTtsLocale(this.language),
        rate: engineSpeechRate(SPEECH_RATE) * factor,
        output: 'earphone',
      })
      .then((acceptance) => {
        if (acceptance === 'accepted' || this.speaking?.id !== id) return;
        log.warn(`[follow] sentence not taken (${acceptance})`);
        if (acceptance === 'no-voice') this.give('no-voice');
        this.ended(id);
      });
  }

  private onUtterance(event: RoutedSpeechEvent): void {
    if (this.speaking?.id !== event.utteranceId || event.type === 'start') return;
    if (event.type === 'error') log.warn(`[follow] playback failed: ${event.message}`);
    if (event.type === 'finish' && event.misrouted) {
      log.warn('[follow] the phone played a sentence outside the earphone; voice off');
      this.give('unavailable');
    }
    this.ended(event.utteranceId);
  }

  private ended(id: string): void {
    if (this.speaking?.id !== id) return;
    clearTimeout(this.speaking.timer);
    this.speaking = null;
    this.next();
  }

  private give(trouble: 'no-voice' | 'unavailable'): void {
    this.trouble = trouble;
    this.queue = [];
    this.onState(this.state);
  }

  private noteOutputs(outputs: AudioOutputs): void {
    const had = this.outputs?.earphone ?? null;
    this.outputs = outputs;
    if (outputs.earphone === null) this.silence();
    // Another earphone may well be played to properly.
    else if (had === null && this.trouble === 'unavailable') this.trouble = null;
    this.onState(this.state);
  }
}
