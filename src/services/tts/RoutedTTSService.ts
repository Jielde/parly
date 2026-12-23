// RoutedTTSService — "translation in the earphone".
//
// Two people share the phone and one of them, its owner, wears an earphone.
// What the guest says should reach the owner in the earphone and nowhere
// else; what the owner says should come out of the phone's loudspeaker for
// the guest, although an earphone is connected and Android would send it
// there. The platform's speech engine cannot be told where to play, so those
// sentences go through the app's own native module (routedSpeechNative),
// which can.
//
// This sits in front of NativeTTSService, behind the interface the
// orchestrator already speaks to. A sentence takes the routed path only when
// the setting is on, an earphone is connected and the listener is known.
// Everything else, and every sentence the routed path fails to say, goes to
// react-native-tts exactly as before: with the setting off this class is a
// pass-through.
//
// The one thing it must never do is let the two paths talk over each other.
// Each has a queue of its own, so sentences handed to both would play at
// once. Hence three rules:
//   - while sentences are still out on one path, the next one follows them
//     (a connection made mid-reply takes effect on the next reply);
//   - sentences are offered to the native module one at a time, so that one
//     it refuses is never overtaken by the one behind it;
//   - a sentence the routed path could not say is said the ordinary way, after
//     the routed ones ahead of it and before the ones behind, and routing
//     rests for a while.

import type { PersonId } from '../../app/types';
import { errorMessage } from '../../app/errors';
import { log } from '../log/logStore';
import type { TTSLike, TTSSpeakOutcome } from '../pipeline/ConversationOrchestrator';
import {
  ENQUEUE_TIMEOUT_MS,
  PLAYBACK_TIMEOUT_MS,
  SPEECH_RATE,
  VOICE_RECHECK_MS,
  baseLanguage,
  pickVoice,
  toTtsLocale,
  type InstalledVoice,
} from './NativeTTSService';
import type {
  AudioOutputs,
  RoutedSpeechEvent,
  RoutedSpeechNative,
  SpeechAcceptance,
  SpeechOutput,
} from './routedSpeechNative';

/** How long routing rests after the native path failed a sentence. A phone
 *  that refuses the route will refuse it again, and every refusal is a delay
 *  in front of a sentence somebody is waiting for. A device connecting or
 *  disconnecting ends the rest early. */
export const ROUTE_RETRY_MS = 30_000;

/** How long a sentence waits for the routed engine's voice list. The list is
 *  asked for when the earphone connects and is there in well under a second;
 *  an engine still silent after this is not one to keep a sentence waiting
 *  on, and the ordinary path says it instead. */
export const VOICES_WAIT_MS = 1_500;

/**
 * SPEECH_RATE in the engine's own scale, where 1.0 is normal speed.
 * react-native-tts takes 0..1 and converts it before the engine sees it; the
 * routed path talks to the engine directly and has to make the same
 * conversion to sound the same.
 */
export function engineSpeechRate(rate: number): number {
  return rate < 0.5 ? rate * 2 : rate * 4 - 1;
}

/** The owner (person_a, the bottom half) wears the earphone; the guest hears
 *  the phone. */
export function outputFor(listener: PersonId): SpeechOutput {
  return listener === 'person_a' ? 'earphone' : 'speaker';
}

export interface RoutedTTSDeps {
  /** The react-native-tts path: the default, and the fallback. */
  readonly plain: TTSLike;
  /** Null where the native module does not exist; nothing is then routed. */
  readonly native: RoutedSpeechNative | null;
  /** The owner's setting, read at every sentence. */
  readonly enabled: () => boolean;
}

/** "Say it the ordinary way", once `after` has settled: the routed sentences
 *  ahead of this one have then ended, and so has the wait of every sentence
 *  that fell back before it. */
interface Fallback {
  readonly after: Promise<void>;
}

/** How a routed sentence ended: an outcome, or a fallback. */
type RoutedResult = TTSSpeakOutcome | Fallback;

/** A sentence the routed path has and has not finished with. */
interface RoutedSentence {
  started: boolean;
  readonly onStart: (() => void) | undefined;
  /** Settles when the routed path is done with the sentence. */
  readonly result: Promise<RoutedResult>;
  /** Arms the playback cap, from the moment audio starts. */
  readonly armPlayback: () => void;
  /** False when the sentence had already ended some other way. */
  readonly settle: (result: RoutedResult) => boolean;
}

/** What a sentence waits to be said by the native module. */
interface RoutedOffer {
  readonly utteranceId: string;
  readonly text: string;
  readonly language: string;
  readonly output: SpeechOutput;
}

/** A timer as a promise, which the winner of a race can call off. */
function countdown(ms: number): { readonly over: Promise<void>; readonly cancel: () => void } {
  let cancel = (): void => undefined;
  const over = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    cancel = () => clearTimeout(timer);
  });
  return { over, cancel };
}

function sameOutputs(a: AudioOutputs, b: AudioOutputs): boolean {
  return (
    a.speaker === b.speaker &&
    a.earphone?.kind === b.earphone?.kind &&
    a.earphone?.name === b.earphone?.name
  );
}

export class RoutedTTSService implements TTSLike {
  /** Null until the native side has answered once. */
  private outputs: AudioOutputs | null = null;
  private voices: readonly InstalledVoice[] = [];
  /** The reading of the voice list under way, null once it has ended. */
  private voicesLoading: Promise<void> | null = null;
  /** A sentence waited VOICES_WAIT_MS for that reading and gave up: nothing
   *  is routed until the list arrives. */
  private voicesOverdue = false;
  private watching = false;
  /** Routed sentences by utterance id, oldest first. */
  private readonly pending = new Map<string, RoutedSentence>();
  private plainInFlight = 0;
  private routedInFlight = 0;
  /** Sentences that left the routed path and are not yet said: on the
   *  ordinary path, or waiting for their turn on it. */
  private fallingBack = 0;
  /** Settles when the sentence last queued has been offered to the module. */
  private offered: Promise<void> = Promise.resolve();
  /** Settles when the sentence that last fell back may be said. */
  private fallbackTurn: Promise<void> = Promise.resolve();
  /** Settles when every routed sentence so far has ended. */
  private routedTail: Promise<void> = Promise.resolve();
  private suspendedUntil = 0;
  /** Base languages the routed engine had no voice for, and when. Expires
   *  like NativeTTSService's own verdict, and for the same reason. */
  private readonly voiceless = new Map<string, number>();
  /** Counts stop() calls: a sentence still on its way in when one lands must
   *  not be spoken after it. */
  private stops = 0;
  private sequence = 0;

  constructor(private readonly deps: RoutedTTSDeps) {}

  async init(): Promise<void> {
    await this.deps.plain.init();
    this.watch();
  }

  prewarm(language: string): void {
    this.deps.plain.prewarm(language);
    this.watch();
  }

  presetVoice(language: string): void {
    this.deps.plain.presetVoice(language);
  }

  /**
   * Speak `text` to `listener`. Without a listener, or whenever routing does
   * not apply, this is NativeTTSService.speakChunk and nothing more.
   */
  async speakChunk(
    text: string,
    language: string,
    onStart?: () => void,
    listener?: PersonId,
  ): Promise<TTSSpeakOutcome> {
    if (!text.trim()) return 'skipped';
    this.watch();
    const output = this.routeFor(language, listener);
    if (output === null) return this.speakPlain(text, language, onStart);

    this.routedInFlight += 1;
    const spoken = this.speakRouted(text, language, output, onStart).finally(() => {
      this.routedInFlight -= 1;
    });
    const settled = (): void => undefined;
    this.routedTail = this.routedTail.then(() => spoken).then(settled, settled);
    return spoken;
  }

  /** Stop both paths and release everything waiting on them. */
  stop(): void {
    this.stops += 1;
    this.deps.plain.stop();
    if (this.pending.size > 0) this.deps.native?.stop();
    // Settling removes the entry, which a Map allows while it is walked.
    for (const sentence of this.pending.values()) sentence.settle('spoken');
  }

  /**
   * Start following the audio outputs. Done at the first use after the
   * setting is on, not at construction: an app that never routes should
   * never wake the native module.
   */
  private watch(): void {
    const { native } = this.deps;
    if (native === null || this.watching || !this.deps.enabled()) return;
    this.watching = true;
    native.onOutputsChanged(outputs => this.noteOutputs(outputs));
    native.onUtterance(event => this.onUtterance(event));
    native.outputs().then(
      (outputs) => {
        // A change that arrived meanwhile is newer than this answer.
        if (this.outputs === null) this.noteOutputs(outputs);
      },
      (cause) => log.warn('[tts/routed] could not read the audio outputs', errorMessage(cause)),
    );
  }

  private noteOutputs(outputs: AudioOutputs): void {
    const before = this.outputs;
    this.outputs = outputs;
    // One connection is announced several times over (a Bluetooth earphone
    // is three devices to Android). Only a change routing can see counts.
    if (before !== null && sameOutputs(before, outputs)) return;
    // Whatever made the route fail, the devices are no longer the same ones.
    this.suspendedUntil = 0;
    if (outputs.earphone !== null && (before === null || before.earphone === null)) {
      this.loadVoices();
    }
  }

  /** Reads the engine's voices, which also starts the engine: by the time an
   *  earphone is in, the first routed sentence should not be the one that
   *  pays for it. */
  private loadVoices(): void {
    const { native } = this.deps;
    if (native === null) return;
    this.voicesOverdue = false;
    const loading: Promise<void> = native
      .voices()
      .then(
        (voices) => { this.voices = voices; },
        (cause) => log.warn('[tts/routed] could not list voices', errorMessage(cause)),
      )
      .then(() => {
        // An earphone connected since has a reading of its own under way.
        if (this.voicesLoading !== loading) return;
        this.voicesLoading = null;
        this.voicesOverdue = false;
      });
    this.voicesLoading = loading;
  }

  /** Where this sentence should be played, or null for the ordinary path. */
  private routeFor(language: string, listener: PersonId | undefined): SpeechOutput | null {
    if (this.deps.native === null || listener === undefined || !this.deps.enabled()) return null;
    if (this.outputs === null || this.outputs.earphone === null) return null;
    // Sentences are still queued on the ordinary path, or on their way back
    // to it: follow them.
    if (this.plainInFlight > 0 || this.fallingBack > 0) return null;
    // The routed engine has not said what voices it has, and was given time.
    if (this.voicesOverdue) return null;
    const now = Date.now();
    if (now < this.suspendedUntil) return null;
    const voicelessAt = this.voiceless.get(baseLanguage(language));
    if (voicelessAt !== undefined && now - voicelessAt < VOICE_RECHECK_MS) return null;
    const output = outputFor(listener);
    // No loudspeaker to send the guest's translation to: leave it alone.
    return output === 'speaker' && !this.outputs.speaker ? null : output;
  }

  private async speakPlain(
    text: string,
    language: string,
    onStart: (() => void) | undefined,
  ): Promise<TTSSpeakOutcome> {
    this.plainInFlight += 1;
    try {
      if (this.routedInFlight > 0) {
        // The earphone went, or the setting did, with routed sentences still
        // playing. Let them finish before this one starts on the other queue.
        const stops = this.stops;
        await this.routedTail;
        if (stops !== this.stops) return 'spoken';
      }
      return await this.deps.plain.speakChunk(text, language, onStart);
    } finally {
      this.plainInFlight -= 1;
    }
  }

  private async speakRouted(
    text: string,
    language: string,
    output: SpeechOutput,
    onStart: (() => void) | undefined,
  ): Promise<TTSSpeakOutcome> {
    const stops = this.stops;
    const result = await this.sayOn(output, text, language, onStart);
    if (typeof result === 'string') return result;
    // Counted in `fallingBack` since fallBack() chose this: until it is
    // said, the sentences behind it go the same way.
    try {
      await result.after;
      if (stops !== this.stops) return 'spoken';
      // The ordinary path makes its own "no voice" finding, and reports it.
      return await this.deps.plain.speakChunk(text, language, onStart);
    } finally {
      this.fallingBack -= 1;
    }
  }

  /** Queue one sentence for the native module and wait for what becomes of it. */
  private sayOn(
    output: SpeechOutput,
    text: string,
    language: string,
    onStart: (() => void) | undefined,
  ): Promise<RoutedResult> {
    const { native } = this.deps;
    if (native === null) return Promise.resolve('skipped'); // routeFor() rules it out
    this.sequence += 1;
    const utteranceId = `routed-${this.sequence}`;

    let resolve: (result: RoutedResult) => void = () => undefined;
    const result = new Promise<RoutedResult>((resolver) => { resolve = resolver; });
    let playbackTimer: ReturnType<typeof setTimeout> | null = null;
    const settle = (ending: RoutedResult): boolean => {
      if (!this.pending.delete(utteranceId)) return false;
      clearTimeout(enqueueTimer);
      if (playbackTimer) clearTimeout(playbackTimer);
      resolve(ending);
      return true;
    };
    // Same two caps as NativeTTSService, for the same two failures: a
    // sentence that never starts, and one that never ends.
    const enqueueTimer = setTimeout(() => settle('skipped'), ENQUEUE_TIMEOUT_MS);
    // In `pending` from this moment, before anything is awaited: stop()
    // releases a sentence wherever it is on its way to the module.
    this.pending.set(utteranceId, {
      started: false,
      onStart,
      result,
      armPlayback: () => {
        if (playbackTimer) clearTimeout(playbackTimer);
        playbackTimer = setTimeout(() => settle('spoken'), PLAYBACK_TIMEOUT_MS);
      },
      settle,
    });

    // One at a time, each after the module has answered for the one before:
    // a sentence it refuses must not find the next one already queued there,
    // where nothing short of stopping everything could get it back.
    const offer: RoutedOffer = { utteranceId, text, language, output };
    this.offered = this.offered.then(() => this.offer(native, offer));
    return result;
  }

  /** Give one sentence to the native module, or send it back. Never rejects. */
  private async offer(native: RoutedSpeechNative, offer: RoutedOffer): Promise<void> {
    const { utteranceId, language } = offer;
    const sentence = this.pending.get(utteranceId);
    if (sentence === undefined) return; // stopped while it waited its turn
    const ended = sentence.result.then(() => 'ended' as const);

    const loading = this.voicesLoading;
    if (loading !== null && !this.voicesOverdue) {
      // The engine is still starting. Not for long, and not past a stop().
      const patience = countdown(VOICES_WAIT_MS);
      const waited = await Promise.race([
        loading.then(() => 'loaded' as const),
        patience.over.then(() => 'overdue' as const),
        ended,
      ]);
      patience.cancel();
      if (waited === 'overdue') {
        log.warn('[tts/routed] the speech engine is slow to start; speaking the ordinary way');
        this.voicesOverdue = true;
      }
    }
    if (!this.pending.has(utteranceId)) return;
    // The sentence ahead went back to the ordinary path, or the engine is
    // not there to ask: this one follows without being offered.
    if (this.fallingBack > 0 || this.voicesOverdue) {
      this.fallBack(utteranceId);
      return;
    }

    const acceptance = await Promise.race([
      native
        .speak({
          utteranceId,
          text: offer.text,
          voiceId: pickVoice(this.voices, language)?.id ?? null,
          locale: toTtsLocale(language),
          rate: engineSpeechRate(SPEECH_RATE),
          output: offer.output,
        })
        .catch((cause: unknown): SpeechAcceptance => {
          log.warn('[tts/routed] speak failed', errorMessage(cause));
          return 'refused';
        }),
      // A module that never answers must not hold up the sentences behind
      // one that has been stopped or has timed out.
      ended,
    ]);
    if (acceptance === 'accepted' || acceptance === 'ended') return;
    if (!this.pending.has(utteranceId)) return; // stop() got there first
    log.warn(`[tts/routed] ${offer.output}: sentence not taken (${acceptance})`);
    // The module never queued it, so there is nothing of it to stop there,
    // and the sentence that may be playing is left to finish.
    this.restRouting(acceptance === 'no-voice' ? language : null);
    this.fallBack(utteranceId);
  }

  private onUtterance(event: RoutedSpeechEvent): void {
    const sentence = this.pending.get(event.utteranceId);
    // Stopped, taken back or timed out: the event is about nothing we await.
    if (sentence === undefined) return;
    switch (event.type) {
      case 'start':
        sentence.started = true;
        sentence.armPlayback();
        try {
          sentence.onStart?.();
        } catch {
          /* a broken observer must never break playback */
        }
        return;
      case 'finish':
        if (event.misrouted) {
          log.warn('[tts/routed] the phone played a sentence on another output than asked');
        }
        sentence.settle('spoken');
        return;
      case 'error':
        log.warn(`[tts/routed] playback failed: ${event.message}`);
        // Part of it was heard: saying it again from the top is worse than
        // the gap. Only a sentence nobody heard is said the ordinary way.
        if (event.audible || sentence.started) sentence.settle('error');
        else this.takeBack(event.utteranceId);
    }
  }

  /**
   * The module failed sentence `utteranceId` before any of it was heard. It
   * was the one being played, so the others it holds are behind it: take
   * them all back, in order, for the ordinary path. Leaving the later ones
   * where they are would have them play over the ones being re-said.
   */
  private takeBack(utteranceId: string): void {
    if (!this.pending.has(utteranceId)) return; // stop() got there first
    this.restRouting(null);
    this.deps.native?.stop();
    // Settling removes the entry, which a Map allows while it is walked.
    for (const [id, sentence] of this.pending) {
      // One already audible was just cut short by the stop above; it is not
      // started over.
      if (sentence.started) sentence.settle('spoken');
      else this.fallBack(id);
    }
  }

  /**
   * Keep sentences off the routed path for a while. `voicelessLanguage` is
   * set when the failure is the engine having no voice for that language:
   * only that language then stays off. Any other failure rests routing
   * altogether.
   */
  private restRouting(voicelessLanguage: string | null): void {
    if (voicelessLanguage === null) this.suspendedUntil = Date.now() + ROUTE_RETRY_MS;
    else this.voiceless.set(baseLanguage(voicelessLanguage), Date.now());
  }

  /**
   * Send one sentence to the ordinary path. It is said there once the routed
   * sentences ahead of it have ended (a sentence still playing in the
   * earphone is not talked over), and after every sentence that fell back
   * before it.
   */
  private fallBack(utteranceId: string): void {
    const sentence = this.pending.get(utteranceId);
    if (sentence === undefined) return;
    const ahead: Promise<RoutedResult>[] = [];
    for (const [id, other] of this.pending) {
      if (id === utteranceId) break;
      ahead.push(other.result);
    }
    const after = this.fallbackTurn.then(() => Promise.all(ahead)).then(() => undefined);
    this.fallbackTurn = after;
    if (sentence.settle({ after })) this.fallingBack += 1;
  }
}
