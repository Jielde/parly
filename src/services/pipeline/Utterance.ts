import type { PersonId } from '../../app/types';
import type { SegmentClose } from '../stt/VoxtralRealtimeClient';
import type { TranslationRun } from './TranslationRun';
import { joinUtterance } from './utteranceText';

/**
 * How long the streaming transcript must go without growing before we treat
 * it as the whole utterance and stop waiting for the server's final.
 *
 * Voxtral buffers TARGET_STREAMING_DELAY_MS of audio before emitting; once
 * the room is silent, the deltas drain and stop. Silence in the transcript
 * for longer than one delivery gap therefore means the server has caught up
 * with the audio and there is nothing left to say — the final would repeat
 * the same sentence with tidier punctuation, several hundred milliseconds
 * later. This is the fast path's whole justification, so keep it comfortably
 * above the jitter between two consecutive deltas.
 *
 * Every timing figure in this file was measured on device against the 2602
 * generation. None has been re-measured on Voxtral Realtime 3.x, so they are
 * carried over unchanged rather than retuned by guesswork.
 */
const PARTIAL_SETTLED_MS = 140;

/**
 * One person speaking, from the VAD's speech_start until the turn is taken.
 *
 * Everything that used to be an `hf*` field on the orchestrator lives here, and
 * that is the whole design. Async work — a segment close, a settle timer, a
 * translation sent on a guess — closes over the utterance it belongs to, so an
 * answer arriving late finds an object that has `ended` and stops. There is no
 * sequence number to compare it against, and no list of fields to remember to
 * reset: the next utterance is a new object and this one is inert.
 *
 * It also makes "the speaker was not finished" expressible. That used to be
 * three unrelated fields cleared by hand in one method, which is how the
 * pause-hint close came to be armed once per utterance and never again.
 */
export class Utterance {
  readonly startedAt = Date.now();
  /** The turn has been taken. Nothing may write to this utterance again. */
  ended = false;

  /** Transcripts of segments already closed for this utterance. */
  private head = '';
  /** The segment still open, as the server has streamed it, and when it grew. */
  private tail = '';
  private tailAt = 0;
  /** Language tag from the most recent closed segment. */
  language: string | undefined;

  /** Live-partial routing guess, sticky for the whole utterance so the caption
   *  does not hop across the seam mid-sentence. */
  side: PersonId | null = null;

  /** A segment close whose answer has not arrived yet. Non-null means one is
   *  already in the air, which is the only reason to not open another. */
  closing: SegmentClose | null = null;
  /** Whether THIS pause has already closed a segment. Distinct from `closing`,
   *  which clears the moment the answer lands: without this, a delta arriving
   *  after the answer would re-arm the settle check and close a second time
   *  inside the same silence. */
  closedThisPause = false;
  /** Duration of the pause-hint round trip, for telemetry. */
  closingMs = -1;
  /** Whether any segment was closed before the utterance ended. */
  closedEarly = false;

  /** The translation, once there is one — see TranslationRun. */
  run: TranslationRun | null = null;
  runCount = 0;

  /** When the room went quiet, while a pause hint is outstanding. */
  pauseHintAt: number | null = null;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Names are put right on the way IN, not on the way out.
   *
   * The transcript is read by four different things — the live caption, the
   * router, the speculative translation and the turn itself — and a repair
   * applied at only some of them would make them disagree about what was said.
   * The speculation is the sharp edge: a translation sent on "Sisi" cannot be
   * adopted by a turn that decided the words were "Cycy", so the head start it
   * bought would be thrown away on exactly the utterances the glossary exists
   * for.
   */
  constructor(private readonly repair: (text: string) => string = (t) => t) {}

  /** Everything said so far: closed segments plus whatever has streamed since. */
  text(): string {
    return joinUtterance(this.head, this.tail);
  }

  /** A delta arrived for the open segment. */
  noteDelta(text: string, at: number): void {
    this.tail = this.repair(text);
    this.tailAt = at;
  }

  /** The tag the server reported for this utterance, if it reported one. It
   *  arrives with a closing segment, which is not always waited for — so it is
   *  taken the moment the segment closes rather than only from the answer. */
  noteLanguage(language: string | undefined): void {
    if (language) this.language = language;
  }

  /** Fold in the transcript of a segment that has just closed. */
  absorbSegment(text: string, language: string | undefined): void {
    const trimmed = this.repair(text).trim();
    if (trimmed.length > 0) {
      this.head = joinUtterance(this.head, trimmed);
      // The segment's transcript covers every delta it streamed; keeping both
      // would put the same words in the utterance twice.
      this.tail = '';
      this.tailAt = 0;
    }
    if (language) this.language = language;
  }

  /**
   * Whether the transcript has stopped arriving. Only a streaming tail can be
   * half-delivered — a closed segment's transcript is complete by construction,
   * so an utterance made of nothing but those never waits.
   */
  settled(now: number): boolean {
    return this.tail.length === 0 || now - this.tailAt >= PARTIAL_SETTLED_MS;
  }

  /** Arm `onSettled` to fire once the transcript has been quiet long enough,
   *  re-arming if it is already armed. Re-arming must not disturb the hint
   *  itself — that is what the check is waiting to answer. */
  armSettleCheck(onSettled: () => void): void {
    if (this.pauseHintAt === null) return;
    this.clearSettleTimer();
    const quietFor = Date.now() - this.tailAt;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      onSettled();
    }, Math.max(0, PARTIAL_SETTLED_MS - quietFor));
  }

  private clearSettleTimer(): void {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  /** Forget the pause hint and the check it armed. */
  private forgetPauseHint(): void {
    this.pauseHintAt = null;
    this.closedThisPause = false;
    this.clearSettleTimer();
  }

  /** Drop a translation started ahead of the turn. Safe to call at any time. */
  cancelRun(): void {
    const run = this.run;
    this.run = null;
    if (run) {
      try { run.abort.abort(); } catch { /* noop */ }
    }
  }

  /**
   * The speaker was not finished — undo what the pause hint set in motion.
   *
   * A segment already closed stays closed: its words are in `head` and the rest
   * of the sentence streams into the next one. The close still in flight also
   * stays, because it will answer for those words; once it does, `closing`
   * clears and the next pause opens a fresh one.
   */
  resumeSpeaking(): void {
    this.forgetPauseHint();
    this.cancelRun();
  }

  /** Nothing may write to this utterance again. */
  end(): void {
    this.ended = true;
    this.forgetPauseHint();
  }
}
