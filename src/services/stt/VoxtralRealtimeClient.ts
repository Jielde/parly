// VoxtralRealtimeClient — Voxtral realtime transcription via WebSocket.
//
// Wire protocol reverse-engineered from mistralai/client-ts (MIT-licensed):
//   https://github.com/mistralai/client-ts/blob/main/src/extra/realtime/connection.ts
//
// URL:     wss://api.mistral.ai/v1/audio/transcriptions/realtime?model=<model>
// Auth:    Authorization: Bearer <key>  (HTTP header on handshake)
// Format:  JSON text frames both directions. Audio is base64-encoded PCM.
//
// Server → client events (we handle these):
//   session.created            — must arrive before we send audio
//   session.updated            — answers our session.update with what applied
//   transcription.text.delta   — incremental partial text (payload.text)
//   transcription.done         — final result (payload.text, payload.language)
//   transcription.language     — language detected (payload.audio_language)
//   transcription.segment      — with `diarize` on, in place of text.delta: the
//                                same words with a speaker label. Else ignored
//   transcription.flush_done   — 3.x answer to input_audio.flush_now; we never
//                                send that, so it is recognised and ignored
//   turn.*                     — 3.x turn detection; off unless asked for,
//                                recognised and ignored
//   error                      — payload.error.{message,code}. Fatal, except a
//                                rejected session.update (see start())
//
// Client → server messages:
//   session.update             — audio_format + delay; on 3.x models also the
//                                language hint(s) and context_bias
//   input_audio.append         — base64 PCM chunk, any size
//   input_audio.flush          — force transcription of buffered audio
//   input_audio.end            — signal end-of-utterance
//
// Session mode (hands-free):
//   When sessionMode=true, a single WS survives multiple utterances.
//   After each transcription.done the connection stays open; callers use
//   closeSegment() to end the current speech segment and endSession() to close
//   the connection gracefully.
//
//   closeSegment() is the ONLY way to end a segment, and it answers twice:
//   `textSoFar` is what the server has already streamed, available now, and
//   `final` is the server's own transcript for the same segment, available
//   after a round trip. The caller decides which it needs — that decision is
//   a latency/punctuation trade-off and belongs to the caller, not here.
//   There were once two methods for this (flushUtterance / commitUtterance),
//   which forced every caller to pick before it knew, and disagreed about who
//   owned the deltas arriving between the flush and its answer. They belong to
//   the segment being closed: the server closes it on receiving the flush, so
//   anything still arriving is it catching up on audio it already had.
//
// Notes on React Native WebSocket:
//   - Third argument to `new WebSocket(url, protocols, options)` supports
//     { headers } on iOS and Android. Browser fetches would reject custom
//     headers, but RN's WebSocket is built on native libraries (OkHttp on
//     Android, NSURLSession on iOS) that honor them.

import { asText, isJsonObject, isNumber, isString, parseJson } from '../../app/json';
import { toError } from '../../app/errors';
import type { JsonObject, JsonValue } from '../../app/json';
import type { PersonId } from '../../app/types';
import { isSendableKey } from '../auth/validateApiKey';
import { log } from '../log/logStore';

const ENDPOINT = 'wss://api.mistral.ai/v1/audio/transcriptions/realtime';
// Pinned, not `-latest`: that alias still points at 3.0, and an alias that
// moves under a shipped app changes its transcripts without a release.
export const VOXTRAL_REALTIME_3_1 = 'voxtral-mini-transcribe-realtime-3-1';
/** Deprecated 2026-10-31, retires 2027-04-30. Kept selectable as the one
 *  generation this client was actually run against. */
export const VOXTRAL_REALTIME_LEGACY = 'voxtral-mini-transcribe-realtime-2602';
export const DEFAULT_VOXTRAL_REALTIME_MODEL = VOXTRAL_REALTIME_3_1;

/** Whether a model takes the 3.x session schema (language hints, context
 *  bias). The legacy generation answers any extra session field with a
 *  Pydantic extra_forbidden error, so this gates what session.update carries.
 *  `voxtral-mini-transcribe-realtime-latest` is a 3.x alias;
 *  `voxtral-mini-realtime-latest` is the legacy one and does not match. */
export function isVoxtral3Model(model: string): boolean {
  return /^voxtral-mini-transcribe-realtime-(?:3(?:-\d+)?|latest)$/.test(model);
}
const SAMPLE_RATE = 16_000;
// 4 s, not 8: on a degraded network nobody is still holding the disc at
// 8 seconds — fail fast into the speaker-side retry notice instead.
const HANDSHAKE_TIMEOUT_MS = 4_000;
// Server-side audio buffering before the model commits words — the parameter
// the whole accuracy/latency trade-off runs through.
//
// It is right context. Voxtral decides each word with this much of the
// following audio in hand, and Mistral's own figure is that at 480 ms the
// realtime model matches their offline batch model (within 1-2 WER points on
// long- and short-form English); below it the curve turns down. It does not
// degrade evenly across speakers either: fast conversational speech is
// *reduced* speech — coarticulated, elided, consonants swallowed — so its
// acoustic evidence per word is thinner and it leans hardest on exactly the
// context this parameter buys.
//
// This app ran at 320 for one release, bought with a comment calling the
// accuracy cost "marginal" on no measurement at all, while the latency it
// bought was measured to the millisecond. 480 is now the default and the
// 320 is behind a Settings choice for anyone who wants the 160 ms back.
// `scripts/voxtral-wer-bench.mjs` is how to decide between them with numbers.
export const STREAMING_DELAY_ACCURATE_MS = 480;
export const STREAMING_DELAY_FAST_MS = 320;
export const TARGET_STREAMING_DELAY_MS = STREAMING_DELAY_ACCURATE_MS;

/** The documented values: a multiple of 80 from 80 to 1200, or 2400. Anything
 *  else comes back as an `error` event, which would cost the whole
 *  session.update — language hints included. */
export function isValidStreamingDelayMs(ms: number): boolean {
  if (!Number.isInteger(ms)) return false;
  return ms === 2400 || (ms >= 80 && ms <= 1200 && ms % 80 === 0);
}

// The codes Mistral's languages page lists for Voxtral 3 transcription. The
// realtime model is documented as "46 languages and dialects" without the list
// being published, so this is the closest documented set; a code the realtime
// model turns out not to take is what the retry in start() is for.
const HINTABLE_LANGUAGES: ReadonlySet<string> = new Set([
  'ar', 'bn', 'bg', 'my', 'yue', 'ca', 'zh', 'cs', 'da', 'nl', 'en', 'et', 'tl',
  'fi', 'fr', 'de', 'el', 'gu', 'hi', 'hu', 'is', 'id', 'it', 'ja', 'kn', 'km',
  'ko', 'lv', 'lt', 'lb', 'mk', 'ms', 'ml', 'mt', 'mr', 'no', 'or', 'fa', 'pl',
  'pt', 'pa', 'ro', 'ru', 'sr', 'sk', 'sl', 'es', 'sv', 'ta', 'te', 'th', 'tr',
  'uk', 'vi',
]);
/** Documented as rejected in `languages` (still fine as a single `language`). */
const NOT_ALLOWED_AS_CANDIDATE: ReadonlySet<string> = new Set(['hi', 'ur', 'pa', 'mr', 'gu']);
const MAX_CANDIDATE_LANGUAGES = 5;
// 3.x documents no entry limit — entries share the 64K context window with the
// audio and an overflow is an error, not a truncation. 100 was the documented
// cap of the previous generation and is far more names than a conversation has.
const MAX_CONTEXT_BIAS_ENTRIES = 100;

/** The optional half of a 3.x session.update, already in wire form. */
export interface SessionHints {
  readonly language?: string;
  readonly languages?: readonly string[];
  readonly context_bias?: readonly string[];
  readonly diarize?: true;
}

function distinct(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * What a session.update may carry beyond audio format and delay, or null when
 * that is nothing.
 *
 * Hints are dropped silently rather than sent on the chance: a hint the server
 * refuses costs a round trip at best, and a wrong one is worse than none. In
 * particular two speakers with one unhintable language get NO hint — pinning
 * the session to the other one would transcribe half the conversation in the
 * wrong language.
 */
export function sessionHintsFor(
  model: string,
  languages: readonly string[] = [],
  contextBias: readonly string[] = [],
  diarize = false,
): SessionHints | null {
  if (!isVoxtral3Model(model)) return null;

  // Region subtags are not accepted ('pt-BR' → 'pt').
  const codes = distinct(
    languages.map((tag) => tag.trim().toLowerCase().split(/[-_]/)[0] ?? '').filter(Boolean),
  );
  const allKnown = codes.every((code) => HINTABLE_LANGUAGES.has(code));
  let language: string | undefined;
  let candidates: readonly string[] | undefined;
  if (allKnown && codes.length === 1) {
    language = codes[0];
  } else if (
    allKnown &&
    codes.length >= 2 &&
    codes.length <= MAX_CANDIDATE_LANGUAGES &&
    !codes.some((code) => NOT_ALLOWED_AS_CANDIDATE.has(code))
  ) {
    candidates = codes;
  }

  const bias = distinct(contextBias.map((entry) => entry.trim()).filter(Boolean))
    .slice(0, MAX_CONTEXT_BIAS_ENTRIES);

  if (language === undefined && candidates === undefined && bias.length === 0 && !diarize) {
    return null;
  }
  return {
    language,
    languages: candidates,
    context_bias: bias.length > 0 ? bias : undefined,
    diarize: diarize ? true : undefined,
  };
}

function describeHints(hints: SessionHints): string {
  const parts: string[] = [];
  if (hints.language !== undefined) parts.push(`language=${hints.language}`);
  if (hints.languages !== undefined) parts.push(`languages=${hints.languages.join(',')}`);
  if (hints.context_bias !== undefined) parts.push(`context_bias=${hints.context_bias.length}`);
  if (hints.diarize) parts.push('diarize');
  return parts.join(' ');
}

// How long a session that sent hints waits for session.updated before taking
// audio anyway. The settings lock at the first audio chunk, so the hints' fate
// has to be known first — but a server that never acknowledges must cost a
// beat, not the turn.
const SESSION_ACK_TIMEOUT_MS = 1_000;
// The one error the docs spell out as "rejected, session carries on".
const SESSION_LOCKED_ERROR = /session fields cannot be changed/i;

export type StreamingState = 'idle' | 'connecting' | 'streaming' | 'ending' | 'closed';

/** A server frame worth looking at, or null. Unreadable frames and binary ones
 *  are dropped here so the handler never sees them. */
function parseFrame(data: SocketFrame): JsonObject | null {
  if (typeof data !== 'string') return null;
  const frame = parseJson(data);
  return isJsonObject(frame) && isString(frame.type) ? frame : null;
}

function errorFrameMessage(error: JsonValue | undefined): string {
  if (isJsonObject(error)) {
    const message = asText(error.message);
    if (message !== undefined) return message;
    // Validation errors carry an object here, not a string.
    if (isJsonObject(error.message)) return `Voxtral error: ${JSON.stringify(error.message)}`;
    const code = error.code;
    if (isString(code) || isNumber(code)) return `Voxtral error (code=${code})`;
  }
  return 'Voxtral error (code=unknown)';
}

/** Both answers to "end this segment" — see closeSegment(). */
export interface SegmentClose {
  /** What the server has already streamed for this segment, available now. */
  readonly textSoFar: string;
  readonly language: string | undefined;
  /** The server's own transcript for the same segment, one round trip later. */
  readonly final: Promise<{ text: string; language?: string }>;
}

export interface StreamingCallbacks {
  /** Fires with the current partial transcript as text-deltas arrive. */
  readonly onPartial: (partialText: string) => void;
  /** Each new piece of text as it arrives, with the label of the voice it came
   *  from — null when the session was not asked for labels, or refused them. */
  readonly onPiece?: (text: string, voice: string | null) => void;
  /** Fires once with the final transcript. In PTT mode the service is closed
   *  after; in session mode the connection stays open. */
  readonly onFinal: (finalText: string, language?: string) => void;
  /** Fatal error — service is closed. */
  readonly onError: (error: Error) => void;
}

export interface StreamingStartOptions {
  readonly apiKey: string;
  readonly speakerId?: PersonId; // purely for UI routing in the partial store
  readonly model?: string;
  /** Keep the WS open across multiple utterances (hands-free mode). */
  readonly sessionMode?: boolean;
  /** Right context the server buffers before committing words. Defaults to
   *  STREAMING_DELAY_ACCURATE_MS — see that constant for what it costs. */
  readonly targetStreamingDelayMs?: number;
  /** The languages this audio can be in, when known (BCP 47; the region is
   *  dropped). One pins the session to it, two to five narrow detection to
   *  them. 3.x models only, and only codes documented as supported — anything
   *  else is left out and the model detects on its own. */
  readonly languages?: readonly string[];
  /** Names and terms to spell right (`context_bias`). 3.x models only. */
  readonly contextBias?: readonly string[];
  /** Label each piece of text with the voice it came from. 3.x models only.
   *  Labels hold for this connection and mean nothing on the next one, and
   *  `input_audio.flush` (closeSegment) resets them. */
  readonly diarize?: boolean;
}

/** Voxtral speaks JSON text frames; a binary frame is not part of the protocol
 *  and gets dropped. */
export type SocketFrame = string | ArrayBuffer;

/** What RN hands a WebSocket handler — plain objects, not DOM events, whose
 *  fields vary by platform and RN version, hence all optional. */
export interface SocketEvent {
  readonly message?: JsonValue;
  readonly code?: JsonValue;
  readonly reason?: JsonValue;
  readonly wasClean?: JsonValue;
  readonly error?: JsonValue;
}

/**
 * WebSocket-like surface we depend on. RN's global WebSocket and ws's WebSocket
 * are compatible with this shape — the third-arg options object (with headers)
 * is a constructor concern, not a runtime one, so it's not in this interface.
 */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: SocketEvent) => void) | null;
  onmessage: ((ev: { data: SocketFrame }) => void) | null;
  onerror: ((ev: SocketEvent) => void) | null;
  onclose: ((ev: SocketEvent) => void) | null;
}

/** Factory so tests can inject a fake WebSocket. Defaults to RN global WebSocket. */
export type WebSocketFactory = (
  url: string,
  headers: Record<string, string>,
) => WebSocketLike;

const defaultWsFactory: WebSocketFactory = (url, headers) => {
  // SAFETY: RN's WebSocket takes a third options argument; lib.dom's
  // declaration predates it. The runtime object is RN's, so its signature is
  // the real one — see the header note on why headers work here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new (WebSocket as any)(url, undefined, { headers }) as WebSocketLike;
};

export class VoxtralRealtimeClient {
  private ws: WebSocketLike | null = null;
  private state: StreamingState = 'idle';
  private callbacks: StreamingCallbacks | null = null;
  private accumulatedText = '';
  private detectedLanguage: string | undefined;
  private sessionReady = false;
  private sessionMode = false;
  private targetStreamingDelayMs = STREAMING_DELAY_ACCURATE_MS;
  private handshakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Captured so end()/cancel() can reject a pending start() during the
   *  'connecting' phase. Without this, an early abort calls cleanup() and
   *  silently nulls the WS handlers, leaving start()'s Promise forever
   *  pending — which is exactly the "fast-tap freeze" the user reported. */
  private handshakeReject: ((err: Error) => void) | null = null;
  /** Chunks fed before session.created — drained once the session is ready. */
  private preSessionChunkQueue: string[] = [];
  /** Set when end() is called during 'connecting': PTT was released before
   *  the handshake finished. Instead of aborting and throwing the queued
   *  audio away (which silently ate every short utterance — "sí", "ok"),
   *  the session.created handler drains the queue and immediately sends
   *  flush + end so the turn completes normally. */
  private flushOnReady = false;
  /** A session.update carrying hints is out and nothing has answered it yet.
   *  Audio waits on that answer — session fields lock at the first chunk, so a
   *  refusal after it could no longer be retried without them — and while it
   *  is outstanding an `error` is the server refusing the hints, not the
   *  session dying. */
  private hintsUnanswered = false;
  /** Hints were refused once on this connection attempt; the one same-socket
   *  retry without them is spent. */
  private hintsDropped = false;
  /** The one reconnect without hints is spent. Kept apart from hintsDropped:
   *  a server that refuses the hints and then hangs up spends the same-socket
   *  retry on a dying socket, and still has to get its reconnect. */
  private reopened = false;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  /** Event types already reported as unknown — once each, for the life of the
   *  client, so a new server event shows up in the log without flooding it. */
  private readonly unknownEventsSeen = new Set<string>();
  /** Resolvers waiting for this connection to finish (transcription.done or
   *  any terminal cleanup). Resolved from the event handlers — no polling. */
  private finalWaiters: Array<() => void> = [];
  private generation = 0;

  // Session-mode segment closing (one segment closing at a time).
  private closeResolve: ((result: { text: string; language?: string }) => void) | null = null;
  private closeReject: ((err: Error) => void) | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  /** The outstanding close's answer, handed to any caller that closes while one
   *  is still in the air. The segment is already closed and one
   *  transcription.done answers everybody — see closeSegment(). */
  private closeInFlight: Promise<{ text: string; language?: string }> | null = null;

  constructor(private readonly wsFactory: WebSocketFactory = defaultWsFactory) {}

  get currentState(): StreamingState {
    return this.state;
  }

  /**
   * Open the WebSocket and wait for session.created. Resolves when ready to
   * accept audio; rejects on handshake failure or timeout.
   */
  async start(options: StreamingStartOptions, callbacks: StreamingCallbacks): Promise<void> {
    if (this.state !== 'idle' && this.state !== 'closed') {
      throw new Error(`Cannot start in state ${this.state}`);
    }

    this.generation++;
    const gen = this.generation;
    this.state = 'connecting';
    this.callbacks = callbacks;
    this.accumulatedText = '';
    this.detectedLanguage = undefined;
    this.sessionReady = false;
    this.sessionMode = options.sessionMode ?? false;
    this.targetStreamingDelayMs = STREAMING_DELAY_ACCURATE_MS;
    const requestedDelay = options.targetStreamingDelayMs;
    if (requestedDelay !== undefined) {
      if (isValidStreamingDelayMs(requestedDelay)) {
        this.targetStreamingDelayMs = requestedDelay;
      } else {
        log.warn(
          `[voxtral] delay ${requestedDelay} ms is not one the API takes — ` +
            `using ${STREAMING_DELAY_ACCURATE_MS}`,
        );
      }
    }
    this.preSessionChunkQueue = [];
    this.flushOnReady = false;
    this.hintsUnanswered = false;
    this.hintsDropped = false;
    this.reopened = false;

    const model = options.model ?? DEFAULT_VOXTRAL_REALTIME_MODEL;
    const url = `${ENDPOINT}?model=${encodeURIComponent(model)}`;
    // Refused here rather than passed to the socket: a header value the
    // platform rejects is raised from inside its own networking layer, where
    // the throw below cannot see it and the process does not survive it.
    if (!isSendableKey(options.apiKey)) {
      this.state = 'closed';
      throw new Error('That API key cannot be used — check it in Settings.');
    }
    const headers = { Authorization: `Bearer ${options.apiKey.trim()}` };
    const requestedHints = sessionHintsFor(
      model,
      options.languages,
      options.contextBias,
      options.diarize,
    );
    const labelled = requestedHints?.diarize === true;

    log.info(
      `[voxtral] connecting model=${model} sessionMode=${this.sessionMode} ` +
        `delay=${this.targetStreamingDelayMs}ms` +
        (requestedHints ? ` ${describeHints(requestedHints)}` : ''),
    );

    return new Promise<void>((resolve, reject) => {
      this.handshakeReject = reject;
      const settle = (fn: () => void) => {
        if (this.handshakeTimer) {
          clearTimeout(this.handshakeTimer);
          this.handshakeTimer = null;
        }
        this.handshakeReject = null;
        fn();
      };
      const fail = (err: Error) => settle(() => { this.cleanup(); reject(err); });

      // One budget for the whole handshake, retry without hints included.
      this.handshakeTimer = setTimeout(() => {
        if (gen !== this.generation) return;
        fail(new Error('Voxtral WebSocket handshake timeout'));
      }, HANDSHAKE_TIMEOUT_MS);

      // `hints` is what THIS socket asks for: the requested ones on the first
      // attempt, null on the reconnect that follows a refusal.
      const open = (hints: SessionHints | null): void => {
        let ws: WebSocketLike;
        try {
          ws = this.wsFactory(url, headers);
        } catch (e) {
          log.error('[voxtral] WebSocket constructor threw', toError(e));
          fail(new Error(`Failed to construct WebSocket: ${String(e)}`));
          return;
        }
        this.ws = ws;
        let hintsSent = false;
        let createdSeen = false;

        const sendSessionUpdate = (carried: SessionHints | null): boolean => {
          // The legacy generation's session schema is audio_format and
          // target_streaming_delay_ms and nothing else — extra fields come
          // back as a Pydantic extra_forbidden error. 3.x adds a language hint
          // (`language`, or `languages` for 2-5 candidates) and vocabulary
          // biasing (`context_bias`), which is what sessionHintsFor() decides.
          // Mistral does not publish which languages the realtime model takes,
          // so the hints are sent as a request the server may refuse: see
          // dropHints() below. Names are still repaired downstream (see
          // nameRepair) — the bias is a first line, not a replacement.
          //
          // The delay is sent in BOTH modes now. Push-to-talk used to leave it
          // to the server default, which meant the two modes transcribed under
          // different conditions and neither was written down anywhere.
          //
          // Absent hints are undefined, which JSON.stringify leaves out.
          const session = {
            audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
            target_streaming_delay_ms: this.targetStreamingDelayMs,
            language: carried?.language,
            languages: carried?.languages,
            context_bias: carried?.context_bias,
            diarize: carried?.diarize,
          };
          try {
            ws.send(JSON.stringify({ type: 'session.update', session }));
          } catch (e) {
            log.error('[voxtral] session.update send failed', toError(e));
            fail(new Error(`Failed to send session.update: ${String(e)}`));
            return false;
          }
          this.hintsUnanswered = carried !== null;
          return true;
        };

        const becomeReady = () => {
          if (this.sessionReady) return;
          this.clearAckTimer();
          this.sessionReady = true;
          this.state = 'streaming';
          // Drain any chunks queued during handshake.
          const queued = this.preSessionChunkQueue;
          this.preSessionChunkQueue = [];
          for (const chunk of queued) this.sendAudioChunk(chunk);
          settle(() => resolve());
          // PTT was already released while we were connecting — the whole
          // utterance is the queue we just drained. Flush it now so the
          // quick-release turn transcribes instead of being discarded.
          if (this.flushOnReady) {
            this.flushOnReady = false;
            this.state = 'ending';
            try {
              ws.send(JSON.stringify({ type: 'input_audio.flush' }));
              ws.send(JSON.stringify({ type: 'input_audio.end' }));
            } catch (e) {
              this.callbacks?.onError(new Error(`Failed to signal end: ${String(e)}`));
              this.cleanup();
            }
          }
        };

        // Hold audio until the server has answered the update, but not for
        // ever: past the timeout the session runs on whatever applied.
        const awaitAnswer = () => {
          this.clearAckTimer();
          this.ackTimer = setTimeout(() => {
            if (gen !== this.generation) return;
            this.ackTimer = null;
            log.warn(
              `[voxtral] no session.updated after ${SESSION_ACK_TIMEOUT_MS} ms — sending audio anyway`,
            );
            becomeReady();
          }, SESSION_ACK_TIMEOUT_MS);
        };

        // The server refused a session.update that carried hints, before any
        // audio: ask again on the same socket with the two fields every
        // generation takes. Once only — a second refusal is a real failure.
        const dropHints = (why: string): boolean => {
          if (!this.hintsUnanswered || this.hintsDropped) return false;
          this.hintsDropped = true;
          log.warn(`[voxtral] session hints refused (${why}) — continuing without them`);
          if (!sendSessionUpdate(null)) return true;
          if (createdSeen) awaitAnswer();
          return true;
        };

        // Same refusal, but the server hung up instead of answering — or
        // answered with an error and then hung up on the retry. Nothing the
        // caller sent is lost — audio is still queued — so reconnect once,
        // without the hints, inside the same handshake budget. It cannot loop:
        // the new socket sends no hints, so hintsSent stays false on it.
        const reopenWithoutHints = (why: string): boolean => {
          if (!hintsSent || this.reopened) return false;
          this.reopened = true;
          this.hintsDropped = true;
          log.warn(`[voxtral] socket lost after sending session hints (${why}) — reconnecting without them`);
          this.clearAckTimer();
          this.detachSocket();
          this.hintsUnanswered = false;
          open(null);
          return true;
        };

        ws.onopen = () => {
          if (gen !== this.generation) return;
          log.info('[voxtral] onopen — sending session.update');
          if (sendSessionUpdate(hints)) hintsSent = hints !== null;
        };

        ws.onmessage = (ev) => {
          if (gen !== this.generation) return;
          const frame = parseFrame(ev.data);
          if (!frame) return;
          const type = frame.type;

          if (type === 'session.created') {
            createdSeen = true;
            // Without hints there is nothing to wait for: the update went out
            // ahead of any audio and every generation takes its two fields.
            // After a refusal the retry's answer is waited for as well, so a
            // server that hangs up on it is still caught before audio flows.
            if (this.hintsUnanswered || this.hintsDropped) awaitAnswer();
            else becomeReady();
            return;
          }

          if (type === 'session.updated') {
            if (this.hintsUnanswered) log.info('[voxtral] session hints accepted');
            this.hintsUnanswered = false;
            becomeReady();
            return;
          }

          if (
            type === 'transcription.text.delta' ||
            (labelled && type === 'transcription.segment')
          ) {
            // Messages are handled in order: words mean the update is behind us.
            this.hintsUnanswered = false;
            const delta = asText(frame.text);
            if (delta) {
              this.accumulatedText += delta;
              this.callbacks?.onPartial(this.accumulatedText);
              this.callbacks?.onPiece?.(delta, asText(frame.speaker_id) ?? null);
            }
            return;
          }

          if (type === 'transcription.language') {
            // `audio_language` is the field's name; `language` is what this
            // client read for a long time and nothing ever arrived under.
            const language = asText(frame.audio_language) ?? asText(frame.language);
            if (language) this.detectedLanguage = language;
            return;
          }

          if (type === 'transcription.done') {
            this.hintsUnanswered = false;
            // 3.x reports the language here rather than in an event of its own.
            // It is this segment's, so it is handed over and not kept: what
            // detectedLanguage holds by now may already be the next speaker's.
            const language =
              asText(frame.language) ?? asText(frame.audio_language) ?? this.detectedLanguage;
            const finalText = asText(frame.text) ?? this.accumulatedText;
            this.callbacks?.onFinal(finalText, language);

            if (this.sessionMode) {
              const answer = this.closeResolve;
              if (answer) {
                // The segment this answers was emptied when it was closed, and
                // the accumulator has belonged to whoever spoke next ever since.
                // Wiping it here is how a late answer eats their opening words.
                this.clearClosePending();
                answer({ text: finalText, language });
              } else {
                // The server ended a segment on its own — nobody closed it, so
                // nobody has taken its text. Reset for the next one.
                this.accumulatedText = '';
                this.detectedLanguage = undefined;
              }
            } else {
              this.cleanup();
            }
            return;
          }

          if (type === 'error') {
            const err = new Error(errorFrameMessage(frame.error));
            if (!this.sessionReady) {
              if (dropHints(err.message)) return;
              fail(err);
              return;
            }
            // A refused session.update leaves the session running on the
            // settings it already had. Two ways to know that is what this is:
            // our hints went unanswered past the wait and this is their
            // answer, or it is the documented refusal of an update after audio
            // started. A session that is actually dead also closes its socket,
            // and onclose reports that.
            if (this.hintsUnanswered || SESSION_LOCKED_ERROR.test(err.message)) {
              this.hintsUnanswered = false;
              log.warn(`[voxtral] session.update refused, session continues: ${err.message}`);
              return;
            }
            this.callbacks?.onError(err);
            this.cleanup();
            return;
          }

          // Recognised and deliberately unused: segments nobody asked for, the answer
          // to a flush_now we never send (segments are closed with the legacy
          // input_audio.flush → transcription.done), and turn detection we
          // never switch on. Named here so none of them reads as a surprise.
          if (
            type === 'transcription.segment' ||
            type === 'transcription.flush_done' ||
            (isString(type) && type.startsWith('turn.'))
          ) {
            return;
          }

          if (isString(type) && !this.unknownEventsSeen.has(type)) {
            this.unknownEventsSeen.add(type);
            log.warn(`[voxtral] unknown server event "${type}" — ignored`);
          }
        };

        ws.onerror = (ev) => {
          if (gen !== this.generation) return;
          const detail = describeEvent(ev);
          log.error(`[voxtral] onerror ${detail}`);
          const err = new Error(`WebSocket error: ${detail}`);
          if (!this.sessionReady) {
            if (reopenWithoutHints(detail)) return;
            fail(err);
          } else {
            this.callbacks?.onError(err);
            this.cleanup();
          }
        };

        ws.onclose = (ev) => {
          if (gen !== this.generation) return;
          const closeInfo = describeClose(ev);
          log.info(`[voxtral] onclose ${closeInfo}`);
          if (!this.sessionReady) {
            if (reopenWithoutHints(closeInfo)) return;
            fail(new Error(`WebSocket closed before session.created (${closeInfo})`));
          } else if (this.state !== 'ending' && this.state !== 'closed') {
            this.callbacks?.onError(new Error(`WebSocket closed unexpectedly (${closeInfo})`));
            this.cleanup();
          }
        };
      };

      open(requestedHints);
    });
  }

  /**
   * Forward a base64 PCM chunk. Safe to call before session.created — chunks
   * get queued and drained on handshake completion.
   */
  feedAudio(base64Pcm: string): void {
    if (this.state === 'connecting' && !this.sessionReady) {
      this.preSessionChunkQueue.push(base64Pcm);
      return;
    }
    if (this.state !== 'streaming') return;
    this.sendAudioChunk(base64Pcm);
  }

  /**
   * Signal end-of-utterance. Resolves when transcription.done arrives (or on
   * timeout/error). The onFinal callback fires before this resolves.
   * Only valid in PTT mode (non-session). In session mode, use closeSegment().
   */
  async end(finalTimeoutMs = 5_000): Promise<void> {
    if (this.state === 'connecting') {
      // User released before the WS finished handshaking. Don't abort — the
      // whole utterance is sitting in preSessionChunkQueue. Mark the session
      // to flush the instant it opens and wait for the final like any other
      // turn. If the handshake genuinely fails, cleanup() rejects start()
      // (via the handshake timer / onerror / onclose) and resolves us.
      this.flushOnReady = true;
      return this.waitForFinal(finalTimeoutMs + HANDSHAKE_TIMEOUT_MS);
    }
    if (this.state !== 'streaming') {
      this.cleanup();
      return;
    }
    this.state = 'ending';

    try {
      this.ws?.send(JSON.stringify({ type: 'input_audio.flush' }));
      this.ws?.send(JSON.stringify({ type: 'input_audio.end' }));
    } catch (e) {
      this.callbacks?.onError(new Error(`Failed to signal end: ${String(e)}`));
      this.cleanup();
      return;
    }

    return this.waitForFinal(finalTimeoutMs);
  }

  /** Resolve when this connection reaches a terminal event (transcription.done
   *  in PTT mode, or any cleanup). Event-driven — resolved from cleanup(), not
   *  polled. On timeout, emit whatever partial we accumulated and close. */
  private waitForFinal(timeoutMs: number): Promise<void> {
    const gen = this.generation;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (gen === this.generation && this.state !== 'closed') {
          // Still connecting? The pending start() must reject, or beginTurn
          // hangs forever (cleanup alone silently nulls the handlers).
          const rejectHandshake = this.handshakeReject;
          this.handshakeReject = null;
          if (!rejectHandshake) {
            this.callbacks?.onFinal(this.accumulatedText, this.detectedLanguage);
          }
          this.cleanup();
          rejectHandshake?.(new Error('Voxtral handshake timed out after release'));
        }
        resolve();
      }, timeoutMs);
      this.finalWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Session-mode only: end the current speech segment.
   *
   * Answers twice, because there are two useful answers and the caller is the
   * one who knows which it needs:
   *
   *   textSoFar — every word the server has already streamed for this segment,
   *     available synchronously. By the time a caller decides an utterance is
   *     over this is normally the whole thing: the server buffers
   *     TARGET_STREAMING_DELAY_MS of audio, and the silence the caller waited
   *     through is longer than that.
   *   final — the server's own transcript for the same segment, one round trip
   *     later. Same words, tidier punctuation, several hundred milliseconds of
   *     dead air. Worth it when textSoFar is empty or still growing; a bad
   *     trade in a conversation when it isn't.
   *
   * The flush goes out either way — the server has to close the segment so the
   * next speaker starts clean. Closing while a close is already outstanding
   * JOINS it rather than opening a second: the segment is already closed and
   * one transcription.done is the answer to everybody. That is what lets a
   * caller close early on a guess and then ask again for real without tracking
   * which is which.
   *
   * `final` salvages the accumulated partial if the answer never comes — long
   * utterances have long transcription tails, and losing a minute of speech
   * over a slow final frame is worse than losing its last comma. It rejects
   * only when nothing at all accumulated, or when the connection dies.
   */
  closeSegment(timeoutMs = 3_000): SegmentClose {
    if (!this.sessionMode) {
      throw new Error('closeSegment requires sessionMode=true');
    }
    if (this.state !== 'streaming' && !this.closeInFlight) {
      throw new Error(`closeSegment called in state ${this.state}`);
    }
    // Take the segment's text as we close it. Everything the accumulator holds
    // from here on belongs to whoever speaks next — which is what makes a late
    // answer harmless, and what a ledger of outstanding commits used to fake.
    const textSoFar = this.accumulatedText;
    const language = this.detectedLanguage;
    if (this.closeInFlight) return { textSoFar, language, final: this.closeInFlight };
    this.accumulatedText = '';
    this.detectedLanguage = undefined;

    let sendFailed = false;
    const final = new Promise<{ text: string; language?: string }>((resolve, reject) => {
      // The server's answer is authoritative about the words. It may not
      // repeat the language it already reported for this segment, so the
      // reading taken at close time stands in.
      this.closeResolve = (r) => resolve({ text: r.text, language: r.language ?? language });
      this.closeReject = reject;
      this.closeTimer = setTimeout(() => {
        this.clearClosePending();
        // Whatever streamed after the close is this segment's tail, not the
        // next speaker: nobody can have started while the server owed us an
        // answer for the words before it.
        const salvaged = `${textSoFar}${this.accumulatedText}`.trim();
        if (salvaged.length > 0) {
          log.warn(`[voxtral] close timeout after ${timeoutMs} ms — salvaging ${salvaged.length}-char partial`);
          const salvagedLang = this.detectedLanguage ?? language;
          this.accumulatedText = '';
          this.detectedLanguage = undefined;
          resolve({ text: salvaged, language: salvagedLang });
          return;
        }
        reject(new Error(`closeSegment timeout after ${timeoutMs} ms`));
      }, timeoutMs);

      try {
        this.ws?.send(JSON.stringify({ type: 'input_audio.flush' }));
      } catch (e) {
        sendFailed = true;
        this.clearClosePending();
        reject(new Error(`Failed to send flush: ${String(e)}`));
      }
    });
    // Only publish a handle that something can still answer. The send above
    // runs inside the executor, so a synchronous failure has already cleared
    // the pending state and must not be re-published here.
    if (!sendFailed) this.closeInFlight = final;
    return { textSoFar, language, final };
  }

  /**
   * Session-mode only: send input_audio.end and close the WebSocket.
   * Use this instead of end() to terminate a session-mode connection.
   */
  async endSession(): Promise<void> {
    if (this.state === 'idle' || this.state === 'closed') return;
    this.state = 'ending';
    try {
      this.ws?.send(JSON.stringify({ type: 'input_audio.end' }));
    } catch { /* ignore — we're closing anyway */ }
    this.cleanup();
  }

  /**
   * Session-mode: drop any transcript accumulated since the last segment.
   * Used when re-arming VAD after TTS playback — anything captured in the
   * gap is the echo of the phone's own speaker, not the next speaker.
   */
  resetUtterance(): void {
    this.accumulatedText = '';
    this.detectedLanguage = undefined;
  }

  /** Abort without waiting for final. No onFinal fired. */
  cancel(): void {
    if (this.state === 'idle' || this.state === 'closed') return;
    if (this.state === 'connecting') {
      const reject = this.handshakeReject;
      this.handshakeReject = null;
      this.cleanup();
      reject?.(new Error('Voxtral handshake cancelled'));
      return;
    }
    this.cleanup();
  }

  // ── Internal ─────────────────────────────────────────────────────────────

  private sendAudioChunk(base64Pcm: string): void {
    try {
      this.ws?.send(JSON.stringify({ type: 'input_audio.append', audio: base64Pcm }));
    } catch (e) {
      this.callbacks?.onError(new Error(`Failed to send audio chunk: ${String(e)}`));
      this.cleanup();
    }
  }

  private clearClosePending(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.closeResolve = null;
    this.closeReject = null;
    this.closeInFlight = null;
  }

  private clearAckTimer(): void {
    if (this.ackTimer) {
      clearTimeout(this.ackTimer);
      this.ackTimer = null;
    }
  }

  /** Stop listening to the current socket and close it. */
  private detachSocket(): void {
    if (!this.ws) return;
    this.ws.onopen = null;
    this.ws.onmessage = null;
    this.ws.onerror = null;
    this.ws.onclose = null;
    try { this.ws.close(1000, 'client-done'); } catch { /* already closed */ }
    this.ws = null;
  }

  private cleanup(): void {
    this.generation++;
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.handshakeReject = null;
    this.flushOnReady = false;
    // Reject any pending closeSegment().
    const closeReject = this.closeReject;
    this.clearClosePending();
    closeReject?.(new Error('VoxtralRealtimeClient closed'));
    // Resolve anything awaiting end() — this connection is terminal.
    const waiters = this.finalWaiters;
    this.finalWaiters = [];
    for (const w of waiters) w();

    this.clearAckTimer();
    this.hintsUnanswered = false;
    this.detachSocket();
    this.state = 'closed';
    this.callbacks = null;
    this.preSessionChunkQueue = [];
    this.sessionMode = false;
  }
}

// ── Event introspection ─────────────────────────────────────────────────────
//
// React Native's WebSocket onerror/onclose events are not standard DOM events;
// they're plain objects whose shape varies by platform and RN version. We
// extract whatever useful fields exist and fall back to JSON.stringify so the
// log buffer always shows something meaningful.

function describeEvent(ev: SocketEvent): string {
  const parts: string[] = [];
  const message = asText(ev.message);
  if (message !== undefined) parts.push(`message="${message}"`);
  if (isString(ev.code) || isNumber(ev.code)) parts.push(`code=${ev.code}`);
  const reason = asText(ev.reason);
  if (reason !== undefined) parts.push(`reason="${reason}"`);
  if (isJsonObject(ev.error)) {
    const inner = asText(ev.error.message);
    if (inner !== undefined) parts.push(`error.message="${inner}"`);
  } else {
    const error = asText(ev.error);
    if (error !== undefined) parts.push(`error="${error}"`);
  }
  if (parts.length === 0) {
    try {
      return `raw=${JSON.stringify(ev)}`;
    } catch {
      return `raw=${Object.prototype.toString.call(ev)}`;
    }
  }
  return parts.join(' ');
}

function describeClose(ev: SocketEvent): string {
  const code = isString(ev.code) || isNumber(ev.code) ? ev.code : 'unknown';
  const reason = asText(ev.reason) ?? '';
  const clean = ev.wasClean === undefined ? '' : ` wasClean=${String(ev.wasClean)}`;
  return `code=${code} reason="${reason}"${clean}`;
}
