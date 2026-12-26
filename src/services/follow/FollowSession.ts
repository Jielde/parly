// Follows a conversation between other people: listens without a break, puts
// every sentence on the owner's screen in their language, and reads it into
// their earphone.
//
// Nothing here takes turns, which is what sets it apart from the pipeline next
// door. That one is half-duplex because its translations come out of a
// loudspeaker beside the microphone. These go to an earphone or nowhere, so
// the microphone never closes and one transcription session runs on, never
// flushed: a flush would also reset the voice labels.

import { errorMessage } from '../../app/errors';
import { commonNamesFor } from '../../app/names';
import type { SavedTurn } from '../../app/savedConversation';
import type { NoticeKey } from '../../store/conversationStore';
import type { FollowLine, useFollowStore } from '../../store/followStore';
import { SpeechAgc } from '../audio/SpeechAgc';
import { decodePcm16, encodePcm16 } from '../audio/pcm';
import { log } from '../log/logStore';
import type { AudioCapture, TranslatorLike } from '../pipeline/contracts';
import { classifyError } from '../pipeline/errors';
import { classifyRoomText, whichLanguage } from '../pipeline/textLangId';
import { sameUtterance } from '../pipeline/utteranceText';
import { buildNameIndex, repairNames, type NameIndex } from '../stt/nameRepair';
import type { StreamingCallbacks, StreamingStartOptions } from '../stt/VoxtralRealtimeClient';
import type { ClipRequest } from '../stt/transcribeClip';
import type { EarphoneVoice } from './EarphoneVoice';
import { RecentAudio } from './RecentAudio';
import { LineSplitter, endsSentence, type HeardLine } from './lineSplitter';
import { matchTranscript } from './matchTranscript';

/** A pause this long ends a line that has no full stop. Long enough for a
 *  breath: half a sentence translates badly. */
export const PAUSE_MS = 1_500;
/** The same when it already reads as a whole sentence. */
export const PAUSE_AFTER_SENTENCE_MS = 500;
/** Sentences translated at once. They arrive every two seconds or so and take
 *  less than that, so this only fills up on a slow network. */
const MAX_TRANSLATING = 3;
/** Waits between tries. The last one outlasts a rate limit of a few seconds. */
const RETRY_TRANSLATION_MS = [1_000, 4_000] as const;
const RECONNECT_MS = [0, 1_000, 2_000, 5_000, 10_000] as const;
const HISTORY_AS_CONTEXT = 8;

/** What is heard again before a line, on top of the line: without what leads up
 *  to it, a short sentence is understood worse the second time, not better. */
const LEAD_MS = 6_000;
/** From a word being said to its letters arriving, and a little more. */
const TRANSCRIPT_LAG_MS = 1_200;
const MAX_CLIP_MS = 20_000;
/** Past this the live transcript will do. It usually takes 0.6 s. */
const SECOND_HEARING_TIMEOUT_MS = 2_500;

/** Trying again cannot help: the owner has to do something first. */
const FATAL: readonly NoticeKey[] = ['keyInvalid', 'noApiAccess'];

export interface FollowConfig {
  readonly apiKey: string;
  readonly translationModel: string;
  readonly sttModel: string;
  readonly sttStreamingDelayMs: number;
  readonly people: readonly string[];
  /** What everything is translated into. */
  readonly ownerLanguage: string;
  /** What the others may speak, likeliest first. Never empty. */
  readonly roomLanguages: readonly string[];
}

export interface Transcriber {
  start(options: StreamingStartOptions, callbacks: StreamingCallbacks): Promise<void>;
  feedAudio(base64Pcm: string): void;
  cancel(): void;
}

export interface FollowDeps {
  readonly capture: AudioCapture;
  /** A new one for each connection. */
  readonly createTranscriber: () => Transcriber;
  readonly translator: Pick<TranslatorLike, 'translateStream'>;
  /** Hears a clip again, with the slower and surer model. */
  readonly transcribeClip: (request: ClipRequest) => Promise<string>;
  readonly voice: Pick<EarphoneVoice, 'open' | 'close' | 'say' | 'silence'>;
  readonly store: typeof useFollowStore;
  /** Let go of the microphone, if the conversation screen still has it. */
  readonly releaseMicrophone: () => Promise<void>;
  readonly history: {
    /** The next sentence kept opens a new conversation. */
    readonly startNew: () => void;
    readonly keep: (turn: SavedTurn) => void;
  };
}

/** A complete line on its way to a translation. */
interface Job {
  readonly id: number;
  readonly at: number;
  readonly voice: number | null;
  /** As first heard; replaced by the second hearing when there is one. */
  text: string;
  readonly language: string;
  /** The audio of the line and what led up to it, and the live transcript of
   *  the lead. Null when there is nothing to gain by hearing it again. */
  readonly again: { readonly pcm: Int16Array; readonly before: string } | null;
  /** Undefined while under way, null when it failed. */
  translation: string | null | undefined;
}

/** One press of "start", until "stop". */
class Run {
  over = false;
  readonly agc = new SpeechAgc();
  readonly voices = new Map<string, number>();
  readonly splitter: LineSplitter;
  transcriber: Transcriber | null = null;
  connection = 0;
  failures = 0;
  pauseTimer: ReturnType<typeof setTimeout> | null = null;
  reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  readonly audio = new RecentAudio(MAX_CLIP_MS);
  /** Lines as first heard, for as long as their audio is kept. */
  readonly live: { readonly text: string; readonly endedAt: number }[] = [];
  /** When the first words of the line being heard arrived. */
  lineSince = 0;
  lineId: number | null = null;
  readonly waiting: Job[] = [];
  /** Every line not yet said and saved, in the order it was heard. */
  readonly unsettled: Job[] = [];
  translating = 0;
  readonly recent: { readonly source: string; readonly translation: string }[] = [];
  readonly names: NameIndex;

  constructor(readonly config: FollowConfig) {
    // Unique across runs: a late translation must not land on a new line.
    this.splitter = new LineSplitter(Date.now());
    this.names = buildNameIndex(
      config.people,
      commonNamesFor([config.ownerLanguage, ...config.roomLanguages].map(base)),
    );
  }
}

const base = (lang: string): string => lang.split('-')[0].toLowerCase();

export class FollowSession {
  private run: Run | null = null;
  /** Bumped by stop(): a start still waiting for the microphone must not go on. */
  private attempts = 0;
  private stopping: Promise<void> = Promise.resolve();

  constructor(private readonly deps: FollowDeps) {}

  /** Never rejects; what went wrong is in the store. */
  async start(config: FollowConfig): Promise<void> {
    const { store, capture, history } = this.deps;
    if (store.getState().status !== 'off') return;
    this.attempts += 1;
    const attempt = this.attempts;
    store.setState({ status: 'starting', problem: null });
    try {
      await this.deps.releaseMicrophone();
      await this.stopping;
      const allowed = (await capture.hasPermission()) || (await capture.requestPermission());
      if (attempt !== this.attempts) return;
      if (!allowed) {
        store.setState({ status: 'off', problem: 'micPermission' });
        return;
      }
      const run = new Run(config);
      this.run = run;
      log.info(`[follow] starting, ${config.roomLanguages.join('/')} to ${config.ownerLanguage}`);
      history.startNew();
      store.setState({ lines: [] });
      // The transcriber keeps what it is fed until it is connected, so the
      // microphone opens first and the opening words are not lost.
      this.connect(run);
      capture.startStreaming((chunk) => this.hear(run, chunk));
    } catch (cause) {
      if (attempt !== this.attempts) return;
      log.error('[follow] could not start', errorMessage(cause));
      this.stop('generic');
    }
  }

  /** Stop listening. What was already heard is still translated and kept. */
  stop(problem: NoticeKey | null = null): void {
    const { store, capture, voice } = this.deps;
    this.attempts += 1;
    const { run } = this;
    this.run = null;
    if (store.getState().status !== 'off') store.setState({ status: 'off', problem });
    if (run === null) return;
    log.info(`[follow] stopped, ${run.voices.size} voice(s) told apart`);
    if (run.pauseTimer !== null) clearTimeout(run.pauseTimer);
    if (run.reconnectTimer !== null) clearTimeout(run.reconnectTimer);
    run.over = true;
    run.transcriber?.cancel();
    run.transcriber = null;
    voice.silence();
    this.stopping = capture.stopStreaming().catch((cause: unknown) => {
      log.warn('[follow] microphone did not stop cleanly', errorMessage(cause));
    });
    this.show(run, run.splitter.close());
    this.finish(run);
  }

  /** The screen has opened: find the earphone and wake its voice. */
  enter(ownerLanguage: string): void {
    this.deps.voice.open(ownerLanguage);
  }

  /** The app has left the foreground: the microphone closes. Except while
   *  Android is asking for it, which itself takes the app out of the front. */
  background(): void {
    if (this.run !== null) this.stop();
  }

  leave(): void {
    this.stop();
    this.deps.voice.close();
  }

  setReadAloud(readAloud: boolean): void {
    this.deps.store.setState({ readAloud });
    if (!readAloud) this.deps.voice.silence();
  }

  /** Once the last sentence of a stopped run is kept, its conversation ends. */
  private finish(run: Run): void {
    if (run.over && run.unsettled.length === 0 && this.run === null) this.deps.history.startNew();
  }

  private hear(run: Run, chunk: string): void {
    if (run.over) return;
    const pcm = decodePcm16(chunk);
    const levelled = run.agc.process(pcm);
    run.audio.add(levelled);
    run.transcriber?.feedAudio(levelled === pcm ? chunk : encodePcm16(levelled));
  }

  // ── The transcription session ───────────────────────────────────────────

  private connect(run: Run): void {
    const { config } = run;
    run.connection += 1;
    const { connection } = run;
    const transcriber = this.deps.createTranscriber();
    run.transcriber = transcriber;
    const current = () => !run.over && run.connection === connection;
    // A dying socket can report itself twice: once by failing start(), once
    // through onError. The first one moves `connection` on.
    const lost = (error: Error): void => {
      if (current()) this.reconnect(run, error);
    };
    transcriber
      .start(
        {
          apiKey: config.apiKey,
          model: config.sttModel,
          sessionMode: true,
          targetStreamingDelayMs: config.sttStreamingDelayMs,
          languages: [...config.roomLanguages, config.ownerLanguage],
          contextBias: config.people,
          diarize: true,
        },
        {
          onPartial: () => {},
          onFinal: () => {},
          onPiece: (text, voice) => {
            if (!current()) return;
            run.failures = 0;
            // Labels start over with each connection: "speaker_1" may be
            // somebody else now.
            this.onPiece(run, text, voice === null ? null : `${connection}:${voice}`);
          },
          onError: lost,
        },
      )
      .then(
        () => {
          if (current()) this.deps.store.setState({ status: 'listening' });
        },
        (cause: unknown) => lost(cause instanceof Error ? cause : new Error(String(cause))),
      );
  }

  private reconnect(run: Run, error: Error): void {
    const key = classifyError(error.message);
    log.warn(`[follow] transcription lost: ${error.message}`);
    if (key !== null && FATAL.includes(key)) {
      this.stop(key);
      return;
    }
    run.connection += 1;
    run.transcriber?.cancel();
    run.transcriber = null;
    this.show(run, run.splitter.close());
    this.deps.store.setState({ status: 'reconnecting' });
    const wait = RECONNECT_MS[Math.min(run.failures, RECONNECT_MS.length - 1)];
    run.failures += 1;
    run.reconnectTimer = setTimeout(() => {
      run.reconnectTimer = null;
      if (!run.over) this.connect(run);
    }, wait);
  }

  // ── Lines ───────────────────────────────────────────────────────────────

  private onPiece(run: Run, text: string, voice: string | null): void {
    this.show(run, run.splitter.push(text, voice));
    if (run.pauseTimer !== null) clearTimeout(run.pauseTimer);
    run.pauseTimer = null;
    const { pending } = run.splitter;
    if (pending === '') return;
    run.pauseTimer = setTimeout(
      () => {
        run.pauseTimer = null;
        this.show(run, run.splitter.close());
      },
      endsSentence(pending) ? PAUSE_AFTER_SENTENCE_MS : PAUSE_MS,
    );
  }

  private show(run: Run, heard: readonly HeardLine[]): void {
    for (const line of heard) {
      if (run.lineId !== line.id) {
        run.lineId = line.id;
        run.lineSince = Date.now();
      }
      const text = line.complete ? this.repaired(run, line.text) : line.text;
      const shown: FollowLine = {
        id: line.id,
        voice: numberOf(run, line.voice),
        sourceText: text,
        translatedText: null,
        stage: line.complete ? 'translating' : 'hearing',
      };
      this.deps.store.getState().put(shown);
      if (line.complete) this.take(run, shown);
    }
  }

  private repaired(run: Run, text: string): string {
    const { ownerLanguage, roomLanguages } = run.config;
    return repairNames(text, run.names, [ownerLanguage, ...roomLanguages].map(base)).text;
  }

  private take(run: Run, line: FollowLine): void {
    const { ownerLanguage, roomLanguages } = run.config;
    const vote = classifyRoomText(line.sourceText, ownerLanguage, roomLanguages);
    const own = vote?.side === 'a' && vote.strength === 'strong';
    const heardAs = roomLanguages[whichLanguage(line.sourceText, roomLanguages) ?? 0];
    const job: Job = {
      id: line.id,
      at: Date.now(),
      voice: line.voice,
      text: line.sourceText,
      language: own ? ownerLanguage : heardAs,
      again: own ? null : this.clip(run),
      translation: own ? line.sourceText : undefined,
    };
    run.live.push({ text: line.sourceText, endedAt: job.at });
    run.unsettled.push(job);
    if (own) {
      this.settle(run);
      return;
    }
    run.waiting.push(job);
    this.translateNext(run);
  }

  private clip(run: Run): Job['again'] {
    const now = Date.now();
    const ms = Math.min(MAX_CLIP_MS, now - run.lineSince + TRANSCRIPT_LAG_MS + LEAD_MS);
    while (run.live.length > 0 && run.live[0].endedAt < now - ms) run.live.shift();
    return { pcm: run.audio.last(ms), before: run.live.map((l) => l.text).join('') };
  }

  // ── Second hearing ──────────────────────────────────────────────────────

  /**
   * Hear the line again before translating it. The live model writes each word
   * half a second after it is said; through a loudspeaker or across a room that
   * turned "your hair is still wet" into "the fire is still wet". Failing is
   * no loss: the line stays as it was first heard.
   */
  private async hearAgain(run: Run, job: Job): Promise<void> {
    if (job.again === null || job.again.pcm.length === 0) return;
    const { config } = run;
    try {
      const second = await this.deps.transcribeClip({
        apiKey: config.apiKey,
        pcm: job.again.pcm,
        language: config.roomLanguages.length === 1 ? base(job.language) : undefined,
        timeoutMs: SECOND_HEARING_TIMEOUT_MS,
      });
      const found = matchTranscript(job.again.before, job.text, second);
      if (found === null) return;
      job.text = this.repaired(run, found);
      const { store } = this.deps;
      const line = store.getState().lines.find((l) => l.id === job.id);
      if (line !== undefined) store.getState().put({ ...line, sourceText: job.text });
    } catch (cause) {
      log.warn(`[follow] second hearing failed: ${errorMessage(cause)}`);
    }
  }

  // ── Translations ────────────────────────────────────────────────────────

  private translateNext(run: Run): void {
    while (run.translating < MAX_TRANSLATING) {
      const job = run.waiting.shift();
      if (job === undefined) return;
      run.translating += 1;
      void this.hearAgain(run, job)
        .then(() => this.translate(run, job))
        .then((translation) => {
          run.translating -= 1;
          job.translation = translation;
          if (translation !== null) {
            run.recent.push({ source: job.text, translation });
            run.recent.splice(0, run.recent.length - HISTORY_AS_CONTEXT);
          }
          this.settle(run);
          this.translateNext(run);
        });
    }
  }

  /** The translation, or null once trying again has not helped. */
  private async translate(run: Run, job: Job): Promise<string | null> {
    for (const wait of [...RETRY_TRANSLATION_MS, null]) {
      try {
        return await this.request(run, job);
      } catch (cause) {
        const key = classifyError(errorMessage(cause));
        log.warn(`[follow] translation failed: ${errorMessage(cause)}`);
        if (key !== null && FATAL.includes(key)) {
          if (this.run === run) this.stop(key);
          return null;
        }
      }
      if (wait !== null) await new Promise<void>((resolve) => setTimeout(resolve, wait));
    }
    return null;
  }

  private request(run: Run, job: Job): Promise<string> {
    const { config } = run;
    return new Promise<string>((resolve, reject) => {
      this.deps.translator
        .translateStream({
          apiKey: config.apiKey,
          model: config.translationModel,
          sourceText: job.text,
          sourceLang: job.language,
          targetLang: config.ownerLanguage,
          context: {
            names: config.people,
            history: [...run.recent],
            overheard: true,
            alsoSpoken: config.roomLanguages.filter((lang) => lang !== job.language),
          },
          onSentence: () => {},
          onDone: (text) => {
            if (text.trim() === '') reject(new Error('empty translation'));
            else resolve(text.trim());
          },
          onError: reject,
        })
        .then(() => reject(new Error('translation ended without an answer')), reject);
    });
  }

  /** Show, read aloud and keep whatever is ready, in the order it was said:
   *  a short sentence overtakes the long one before it. */
  private settle(run: Run): void {
    for (const job of run.unsettled) {
      if (job.translation !== undefined) this.showResult(job, job.translation);
    }
    for (;;) {
      const job = run.unsettled.at(0);
      if (job === undefined) {
        this.finish(run);
        return;
      }
      if (job.translation === undefined) return;
      run.unsettled.shift();
      if (job.translation === null) continue;
      // Already in the owner's language, whatever it was taken for.
      const understood = sameUtterance(job.text, job.translation);
      const aloud = !run.over && !understood && this.deps.store.getState().readAloud;
      if (aloud) this.deps.voice.say(job.translation);
      this.deps.history.keep(asSaved(run.config, job, understood ? job.text : job.translation));
    }
  }

  private showResult(job: Job, translation: string | null): void {
    const { store } = this.deps;
    const line = store.getState().lines.find((l) => l.id === job.id);
    if (line === undefined || line.stage !== 'translating') return;
    store.getState().put({
      ...line,
      translatedText: translation,
      stage: translation === null ? 'error' : 'done',
    });
  }
}

/** Voices are counted in the order they are first heard. */
function numberOf(run: Run, label: string | null): number | null {
  if (label === null) return null;
  const known = run.voices.get(label);
  if (known !== undefined) return known;
  const next = run.voices.size + 1;
  run.voices.set(label, next);
  return next;
}

function asSaved(config: FollowConfig, job: Job, translatedText: string): SavedTurn {
  const turn: SavedTurn = {
    id: `follow-${job.id.toString(36)}`,
    speakerId: 'person_b',
    sourceLang: job.language,
    targetLang: config.ownerLanguage,
    sourceText: job.text,
    translatedText,
    at: job.at,
  };
  // Always numbered: it is what marks a conversation as a followed one.
  return { ...turn, voice: job.voice ?? 1 };
}
