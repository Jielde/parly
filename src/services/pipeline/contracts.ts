// What the pipeline's parts are made of: the collaborators it drives, the
// states it can be in and the configuration it runs with.
//
// Why dependency-injection?
//   The orchestrator owns the half-duplex lock and is the most error-prone
//   component, so it MUST be unit-testable without WebSockets, fetch, or
//   Android TTS. Every collaborator is an interface.

import type { PersonId } from '../../app/types';
import type { useConversationStore } from '../../store/conversationStore';
import type { SegmentClose } from '../stt/VoxtralRealtimeClient';

// ── Collaborator interfaces ──────────────────────────────────────────────────

export interface AudioCapture {
  /** Non-interactive permission check — must never show a dialog. */
  hasPermission(): Promise<boolean>;
  requestPermission(): Promise<boolean>;
  startStreaming(onData: (base64Pcm: string) => void): void;
  stopStreaming(): Promise<void>;
}

/** What a transcription session is opened with. The last two are hints: a
 *  client is free to drop them (a model generation that takes none, a language
 *  it cannot name), and nothing here may depend on them having been sent. */
export interface VoxtralStartOptions {
  readonly apiKey: string;
  readonly model?: string;
  readonly sessionMode?: boolean;
  readonly targetStreamingDelayMs?: number;
  /** The languages the audio can be in — one for a push-to-talk turn, both of
   *  the pair for hands-free, where one socket hears both speakers. */
  readonly languages?: readonly string[];
  /** Names worth spelling right. */
  readonly contextBias?: readonly string[];
}

export interface VoxtralLike {
  start(
    options: VoxtralStartOptions,
    callbacks: {
      onPartial: (text: string) => void;
      onFinal: (text: string, language?: string) => void;
      onError: (err: Error) => void;
    },
  ): Promise<void>;
  feedAudio(base64Pcm: string): void;
  end(timeoutMs?: number): Promise<void>;
  cancel(): void;
  // Session-mode only (optional — not available in PTT mocks):
  /** End the current speech segment. Answers with the text already streamed
   *  AND a promise of the server's own transcript — see SegmentClose. */
  closeSegment?(timeoutMs?: number): SegmentClose;
  endSession?(): Promise<void>;
  /** Drop text accumulated since the last segment (TTS echo scrubbing). */
  resetUtterance?(): void;
}

export interface TranslatorLike {
  prewarm(args: { apiKey: string; model?: string }): Promise<void>;
  translateStream(args: {
    apiKey: string;
    sourceText: string;
    sourceLang: string;
    targetLang: string;
    model?: string;
    signal?: AbortSignal;
    /** What the interpreter knows besides this sentence — see
     *  MistralTranslator's TranslationContext. */
    context?: {
      names?: readonly string[];
      history?: readonly { source: string; translation: string }[];
      alsoSpoken?: readonly string[];
      overheard?: boolean;
    };
    onFirstToken?: () => void;
    /** Response headers arrived — the request is answered, the model is
     *  about to write. Splits connection/queue cost from generation cost. */
    onRequestOpen?: () => void;
    /** Full translated text so far, on every delta — drives live display. */
    onDelta?: (fullTextSoFar: string) => void;
    onSentence: (sentence: string) => void;
    onDone: (fullText: string) => void;
    onError: (err: Error) => void;
  }): Promise<void>;
}

/** Mirrors NativeTTSService.SpeakOutcome without importing the concrete
 *  service — the orchestrator only depends on interfaces. */
export type TTSSpeakOutcome = 'spoken' | 'no-voice' | 'error' | 'skipped';

export interface TTSLike {
  init(): Promise<void>;
  prewarm(language: string): void;
  /** Select a voice without speaking a primer — safe to do between turns. */
  presetVoice(language: string): void;
  /** `onStart` fires when this chunk actually becomes audible. `listener` is
   *  who the sentence is for: with "translation in the earphone" on, it
   *  decides which output plays it (see RoutedTTSService). */
  speakChunk(
    text: string,
    language: string,
    onStart?: () => void,
    listener?: PersonId,
  ): Promise<TTSSpeakOutcome>;
  stop(): void;
}

export interface VadLike {
  initialize(): Promise<void>;
  feedFrame(pcmInt16: Int16Array): void;
  subscribe(
    onSpeechStart: () => void,
    onSpeechEnd: (lastSpeechAt: number) => void,
    onSpeechPause?: (lastSpeechAt: number) => void,
    onSpeechResume?: () => void,
  ): () => void;
  setActive(active: boolean): void;
  resetState(): void;
  /** Close the utterance without emitting an end event — the caller already
   *  took the turn from an `onSpeechPause`. */
  endUtterance?(): void;
  destroy(): void;
}

// ── State machine ────────────────────────────────────────────────────────────

export type OrchestratorState =
  | 'idle'
  | 'recording'
  | 'transcribing'
  | 'translating'
  | 'speaking';

export type HfState =
  | 'hf-idle'
  | 'hf-capturing'
  | 'hf-flushing'
  | 'hf-routing'
  | 'hf-speaking'
  | 'hf-cooldown';

/** How an HF utterance found its direction:
 *  'text' — transcript content decided (audio tag agreed or abstained);
 *  'text-override' — transcript contradicted and overrode the audio tag;
 *  'matched' — audio tag decided, transcript abstained;
 *  'fallback' — no evidence at all, speaker alternation. */
export type HfRoutingKind = 'matched' | 'text' | 'text-override' | 'fallback';

export interface BeginTurnArgs {
  readonly speakerId: PersonId;
  readonly sourceLang: string;
  readonly targetLang: string;
}

export interface OrchestratorConfig {
  readonly apiKey: string;
  readonly translationModel: string;
  readonly sttModel?: string;
  /** Right context Voxtral buffers before committing words. Omitted means the
   *  client's own default (accurate). */
  readonly sttStreamingDelayMs?: number;
  /** The people in this conversation — repaired towards in the transcript,
   *  given to the translator as a glossary, and to the transcriber as bias. */
  readonly people?: readonly string[];
  /** A second language the guest (person_b) may switch to at any moment.
   *  Omitted or empty means the guest speaks one. */
  readonly guestSecondLanguage?: string;
}

export interface OrchestratorDeps {
  readonly audioCapture: AudioCapture;
  readonly voxtral: VoxtralLike;
  readonly translator: TranslatorLike;
  readonly tts: TTSLike;
  readonly vad?: VadLike;
  readonly conversationStore?: typeof useConversationStore;
}
