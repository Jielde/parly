// HandsFree — turn-taking without a button, from the VAD to the readback.
//
// Hands-free (HF) mode:
//   A single Voxtral WS (sessionMode) stays open across multiple utterances.
//   Silero VAD fires speech_start / speech_end; the transcript is routed by its
//   own language (audio tag as fallback, and only when it names one of the two
//   conversation languages — see routeUtterance) and dispatched through the
//   existing Mistral → TTS pipeline.
//
//   Everything about the person currently speaking lives on ONE object — see
//   `Utterance`. That is deliberate: turn-taking is a race between a local detector, a remote
//   transcriber and a remote translator, and when the state of that race is
//   spread across a dozen fields on a long-lived object, every new mechanism
//   has to remember which of them to reset, cancel or ignore. One of them
//   always gets forgotten. Async work here closes over the utterance it belongs
//   to and checks whether that utterance is still the one being spoken; a late
//   answer finds an object nothing points at and stops. There is no sequence
//   number, and no reset list.
//
//   There are three questions, each asked in exactly one place:
//     · Is the speaker finished?      `evaluateEndpoint` — armed by the VAD's
//       pause hint, re-armed by every delta, and answered when the transcript
//       stops growing, which is the earliest moment we know what was said.
//     · What did they say?            `takeTurn` — the transcript in hand if it
//       has settled and routes unambiguously, otherwise the server's own, which
//       is worth waiting for precisely when there is nothing else to use.
//     · Which way does it travel?     `routeUtterance`.
//
//   The shortcut refuses unless the transcript alone routes the turn: skipping
//   the server's answer also skips its audio language tag, and a turn sent to
//   the wrong half is far worse than a slow one.
//
//   HF state machine:
//     hf-idle → hf-capturing → hf-flushing → hf-routing → hf-speaking
//             ↑                                          |           |
//             └──────────────── hf-cooldown (250 ms) ───┘           │
//                               ← script ∉ pair (discard) ──────────┘

import type { HfActivity } from '../../store/conversationStore';
import type { PersonId } from '../../app/types';
import { errorMessage, toError } from '../../app/errors';
import { frameRms, publishAudioFrame, resetAudioLevel } from '../audio/audioLevelBus';
import { decodePcm16, encodePcm16 } from '../audio/pcm';
import { log } from '../log/logStore';
import { probeNetworkNow } from '../network/monitor';
import type { SegmentClose } from '../stt/VoxtralRealtimeClient';
import type { HfRoutingKind, HfState, OrchestratorConfig, VadLike } from './contracts';
import { classifyError } from './errors';
import { isOwnerOnly, routeHandsFreeStopped, routeNotice } from './notices';
import { classifyRoomText, foreignToPair, writtenInScriptOf, type RoomTextVote } from './textLangId';
import { TranslationRun, type TranslationSink } from './TranslationRun';
import {
  DELTA_WRITE_THROTTLE_MS,
  finalTimeoutFor,
  newTurnId,
  primarySubtag,
  type TurnContext,
} from './TurnContext';
import { Utterance } from './Utterance';
import { sameUtterance, spokenWeight } from './utteranceText';

/** PCM samples per VAD frame (512 @ 16 kHz = 32 ms). */
const VAD_FRAME_SAMPLES = 512;

/** Cooldown after TTS finishes before re-enabling VAD (matches
 *  PTT_RELEASE_HANGOVER_MS). */
const HF_COOLDOWN_MS = 250;

/** Min interval between hfLive store writes from streaming partials. */
const HF_PARTIAL_WRITE_THROTTLE_MS = 150;

/** Below this, a "settled" transcript is more plausibly a cough or a stray
 *  syllable than a finished sentence. Let the server decide those. Compared
 *  against spokenWeight, not length: counted in UTF-16 units, 「はい。」 is
 *  shorter than "Yes." and every short Japanese, Chinese or Korean answer
 *  took the slow path for it. */
const FAST_PATH_MIN_CHARS = 4;

/** Sentence-final punctuation, tolerating a closing quote or bracket after
 *  it. Voxtral punctuates its transcripts, which makes this the one piece of
 *  linguistic evidence available that someone finished a thought — silence
 *  alone can never distinguish a full stop from drawing breath. */
const CLOSED_THOUGHT_RE = /[.!?…。！？؟।]["'”’»)\]]*$/;

/** What ended the utterance — 'punctuation' means the transcript closed a
 *  sentence during the pause hint, before the hangover expired. */
type HfEndpoint = 'silence' | 'punctuation';

/** Why a turn could not skip the server's final. Logged, because a shortcut
 *  that silently never fires looks exactly like a shortcut that does. */
type FastPathBlock = 'none' | 'no-transcript' | 'still-arriving' | 'routing-unclear';

/**
 * Cap on translation requests started speculatively per utterance. Each one
 * that misses is a wasted call against the user's own API key and rate limit,
 * so the budget is deliberately tiny: re-speculate once if the speaker adds
 * more after a long pause, then stop guessing and wait for the real ending.
 */
const MAX_SPECULATIONS_PER_UTTERANCE = 2;

/**
 * Whether the turn was taken on a transcript a pause-hint close had already
 * delivered ('used'), one that was sent but had not answered in time
 * ('empty'), or no early close at all ('none' — no pause hint, or the
 * utterance ended on the first one).
 */
type EarlyCloseOutcome = 'used' | 'empty' | 'none';

/**
 * How many consecutive utterances must arrive with NO audio language tag
 * before the shortcuts stop insisting on strong text evidence.
 *
 * The strict gate exists to protect a second opinion: skipping the server's
 * final also skips the language it reports with it, so a weak text vote might
 * be acting on evidence the tag would have overruled. Measured on device, the
 * 2602 generation returned no tag at all (`routedLanguage: null`, every turn)
 * — at which point the gate is guarding a fallback that never arrives, and
 * refusing every shortcut for nothing. Once the server has been silent about
 * the language this many times, a weak vote is accepted: it is exactly what
 * routing falls back to anyway when the tag is absent. A tag arriving resets
 * the count and strictness returns immediately.
 *
 * Voxtral Realtime 3.x documents a tag (`audio_language`), which nobody has
 * yet seen on a device. Both outcomes are this constant's ordinary cases: if
 * it arrives the gate stays strict, and if it does not the count runs out
 * exactly as it did before.
 */
const UNTAGGED_UTTERANCES_TO_TRUST_TEXT = 2;

/** How long the "again?" word stays beside the disc after an utterance that
 *  could not be attributed. It was 600 ms, which nobody across a table can
 *  read. Nothing waits on it: the machine is already listening again. */
const HF_UNROUTED_HOLD_MS = 2_500;

/** How many times in a row hands-free reopens a transcription session that
 *  dies without having heard anything, before it gives up and says so. Every
 *  session — the first and each reconnected one — gets the same treatment;
 *  the cap is only what stops a server that accepts and then drops every
 *  connection from being retried for ever. Outages the phone knows about
 *  (paused offline) are waited out and do not count. */
const MAX_HF_RECONNECTS = 3;

/** Hard cap on accumulated VAD samples (1 s @ 16 kHz). Prevents heap growth
 *  if the inferencer wedges and stops draining. */
const MAX_VAD_BUFFER_SAMPLES = 16_000;

export class HandsFree {
  // HF state
  private hfEnabled = false;
  private hfPaused = false;
  /** True from the mode flipping to hands-free until the session is open.
   *  A failure in that window belongs to `enableHandsFree`, not to the
   *  reconnect path. */
  private hfStarting = false;
  /** The transcription socket died while paused offline. There is no point
   *  reconnecting into no network, so the reconnect waits for the resume. */
  private hfReconnectPending = false;
  /** A reconnect is between its first line and its session opening. */
  private hfReconnecting = false;
  /** Reconnects since the session last proved it works (a partial arrived)
   *  or the network came back — see MAX_HF_RECONNECTS. */
  private hfReconnectStreak = 0;
  /** Pending take-down of the "again?" word — see HF_UNROUTED_HOLD_MS. */
  private hfUnroutedTimer: ReturnType<typeof setTimeout> | null = null;
  private hfState: HfState = 'hf-idle';
  private hfVadUnsub: (() => void) | null = null;
  private hfPairA: string | null = null;  // language code for person_a
  private hfPairB: string | null = null;  // language code for person_b
  private vadBuffer: Int16Array = new Int16Array(0);
  private hfFirstAudioLogged = false;
  private hfLastPartialWriteAt = 0;
  /** The person currently speaking, and everything about what they are saying.
   *  Null between utterances. Replaced — never patched — on each speech start,
   *  which is what makes a late answer to the previous one inert. */
  private hfUtterance: Utterance | null = null;
  /** Abort handle for the in-flight HF translation (skip / disable). */
  private hfTurnAbort: AbortController | null = null;
  /** Consecutive utterances whose transcript carried no audio language tag. */
  private hfUntaggedStreak = 0;
  /** The reader cut this HF turn short — end it quietly as done. */
  private hfSkipRequested = false;

  /** `isPttIdle` answers whether push-to-talk has let go of the half-duplex
   *  lock; hands-free never starts over a turn in progress. */
  constructor(
    private readonly ctx: TurnContext,
    private readonly isPttIdle: () => boolean,
  ) {}

  /** Every language the room may speak, or nothing outside hands-free: the
   *  configured pair, plus the guest's second language if there is one. */
  private roomLanguages(): readonly string[] {
    return this.hfPairA && this.hfPairB
      ? [this.hfPairA, ...this.ctx.guestLanguages(this.hfPairA, this.hfPairB)]
      : [];
  }

  /** Whose words these are, from the text alone — see classifyRoomText. */
  private voteOnText(text: string, pairA: string, pairB: string): RoomTextVote | null {
    return classifyRoomText(
      text,
      primarySubtag(pairA),
      this.ctx.guestLanguages(pairA, pairB).map(primarySubtag),
    );
  }

  /** Read-only HF state for UI debugging. */
  getHfState(): HfState {
    return this.hfState;
  }

  /**
   * Single funnel for HF state transitions. Updates the internal state AND
   * mirrors the derived "activity" onto the store so the seam voice wave
   * (`SeamControl`) can breathe in step: capturing → listening, speaking →
   * speaking, everything else → idle. Routing all `hfState` writes through
   * here keeps the wave and the machine from drifting apart.
   */
  private setHfState(next: HfState): void {
    this.hfState = next;
    const activity: HfActivity =
      next === 'hf-capturing' ? 'listening'
      : next === 'hf-speaking' ? 'speaking'
      : 'idle';
    this.ctx.store.getState().setHfActivity(activity);
    // The moment the phone takes the floor, the mic stops being a source of
    // truth about the room — drop the meter to silence rather than letting it
    // decay from whatever the last human syllable measured.
    if (next === 'hf-speaking') resetAudioLevel();
  }

  /** Whether hands-free mode is currently active. */
  isHandsFreeActive(): boolean {
    return this.hfEnabled;
  }

  /**
   * Activate hands-free mode:
   *   1. Initialize VAD (loads the ONNX model on first call).
   *   2. Start audio capture with dual-path routing (→ Voxtral, → VAD).
   *   3. Open a persistent Voxtral session (sessionMode=true).
   *   4. Subscribe to VAD events to drive the HF state machine.
   */
  async enableHandsFree(pairA: string, pairB: string): Promise<void> {
    if (this.hfEnabled) return;
    if (!this.isPttIdle()) {
      throw this.handsFreeRefused('Cannot enable hands-free during an active PTT turn');
    }
    if (!this.ctx.config?.apiKey) {
      throw this.handsFreeRefused('Orchestrator not configured (missing API key)');
    }
    const vad = this.ctx.deps.vad;
    if (!vad) throw this.handsFreeRefused('No VAD service configured');

    // Mic permission, checked BEFORE anything flips to hands-free.
    // AudioRecord.start() without RECORD_AUDIO dies in native code — no JS
    // try/catch sees it, the process just ends. Unlike a PTT press (which
    // physically ends under the system dialog), the toggle tap survives the
    // dialog, so a grant can continue straight into hands-free.
    let granted: boolean;
    try {
      granted = await this.ctx.deps.audioCapture.hasPermission();
    } catch {
      granted = true; // permission APIs unavailable — let the platform decide
    }
    if (!granted) {
      granted = await this.ctx.deps.audioCapture.requestPermission().catch(() => false);
    }
    if (!granted) {
      // The toggle isn't owned by either speaker, so both halves say
      // something: the owner gets the fix, the guest that it is not theirs.
      this.ctx.notify('micPermission', null, 'hf');
      return;
    }

    const cfg = this.ctx.config;
    log.info(`[orch/hf] enabling — pair=${pairA}↔${pairB}`);

    this.hfPairA = pairA;
    this.hfPairB = pairB;
    this.hfEnabled = true;
    this.hfStarting = true;
    this.hfReconnectPending = false;
    this.hfReconnectStreak = 0;
    this.setHfState('hf-idle');
    this.vadBuffer = new Int16Array(0);
    this.hfFirstAudioLogged = false;
    this.endHfUtterance();
    resetAudioLevel();

    // Warm every voice now. Which one the first turn needs isn't known until
    // somebody speaks, and by then the engine's cold-start sits directly in
    // front of the reply. These warmups cost nothing anyone is waiting on.
    for (const lang of this.roomLanguages()) this.ctx.deps.tts.prewarm(lang);
    // Same idea for the network: open the TLS session to Mistral now rather
    // than paying the handshake inside the first turn's translation request.
    // The app-launch prewarm is minutes stale by the time hands-free starts.
    void this.ctx.deps.translator
      .prewarm({ apiKey: cfg.apiKey, model: cfg.translationModel })
      .catch(() => { /* best-effort */ });

    log.info('[orch/hf] voices warming — switching UI to hands-free');
    const store = this.ctx.store.getState();
    // Turning hands-free on is acting on whatever the last notice said, and
    // starts a conversation in which a missing voice is worth saying again.
    store.clearNotices();
    this.ctx.forgetVoiceNotices();
    store.setMode('hf');

    // The mode flips first so the control answers the tap at once, which
    // means everything below can fail with the screen already saying
    // hands-free. It used to stay that way — "Just speak." over a phone
    // listening to nobody — so a failure here puts the mode back and says so.
    try {
      await this.openHandsFree(cfg, vad);
    } catch (e) {
      log.error('[orch/hf] could not start', toError(e));
      this.hfStarting = false;
      await this.dropHandsFree(errorMessage(e));
      return;
    }
    this.hfStarting = false;
    if (!this.hfEnabled) return;

    log.info('[orch/hf] enabled — listening');
  }

  /**
   * Hands-free was asked for and cannot even be tried. The caller still gets
   * the error it always got; what is new is that both halves get a sentence,
   * because from the table a control that ignores a tap is simply broken.
   * The mode never left push-to-talk, so the wording is that mode's: the
   * owner's fix for a missing key, "press and hold" for everything else.
   */
  private handsFreeRefused(reason: string): Error {
    log.error(`[orch/hf] refused — ${reason}`);
    const cause = classifyError(reason);
    this.ctx.post(routeNotice(cause !== null && isOwnerOnly(cause) ? cause : 'generic', null, 'ptt'));
    return new Error(reason);
  }

  /** Steps 1–4 of `enableHandsFree`. Throws if any of them cannot be done. */
  private async openHandsFree(
    cfg: OrchestratorConfig,
    vad: VadLike,
  ): Promise<void> {
    // 1. Init VAD (no-op on subsequent calls).
    //
    // Everything from here to "enabled — listening" is 60 ms of JS on a good
    // day, and each step below hands off to native code that can end the
    // process without raising anything catchable. A device once died in this
    // stretch leaving `enabling` as the last line in the log, which said only
    // that we got past the permission gate. The breadcrumbs are here so the
    // next one names the step.
    await vad.initialize();
    log.info('[orch/hf] vad ready — starting capture');

    // 2. Start audio capture with dual routing. Stop first to guarantee a clean
    //    state — a failed PTT turn may have left streaming=true (failTurn path).
    try { await this.ctx.deps.audioCapture.stopStreaming(); } catch { /* noop */ }
    this.ctx.agc.reset();
    this.ctx.deps.audioCapture.startStreaming(this.hfOnAudio);

    // 3. Open persistent Voxtral session.
    try {
      await this.ctx.deps.voxtral.start(
        // One socket hears both speakers, so it is told all their languages.
        this.ctx.sttOptions(cfg, this.roomLanguages(), true),
        {
          onPartial: (text) => this.handleHfPartial(text),
          onFinal: () => { /* resolved via closeSegment — this is informational only */ },
          onError: (err) => this.handleHfError(err),
        },
      );
    } catch (e) {
      throw new Error(`Voxtral handshake failed: ${errorMessage(e)}`);
    }
    // Switched off while the handshake was in the air: disableHandsFree has
    // already torn everything down, and nothing may re-arm behind it.
    if (!this.hfEnabled) return;

    // 4. Subscribe to VAD events.
    this.hfVadUnsub = vad.subscribe(
      () => this.handleHfSpeechStart(),
      (lastSpeechAt) => {
        const u = this.hfUtterance;
        if (u) void this.takeTurn(u, 'silence', lastSpeechAt);
      },
      (lastSpeechAt) => this.handleHfSpeechPause(lastSpeechAt),
      () => this.handleHfSpeechResume(),
    );

    // Reset RNN state so stale state from a previous session doesn't suppress
    // speech detection at the start of the new one.
    vad.resetState();
    // Always re-arm VAD on enable — disableHandsFree leaves it inactive.
    vad.setActive(true);
  }

  /**
   * Hands-free cannot go on — it never started, or its connection is gone
   * and the one reconnect failed. Back to push-to-talk, and both halves are
   * told: the discs growing back is not an explanation, and two people who
   * are not touching the phone would otherwise keep talking to it.
   */
  private async dropHandsFree(reason: string): Promise<void> {
    if (!this.hfEnabled) return;
    // Synchronous up to its first await: the mode is 'ptt' before the notice
    // that says "press and hold" appears.
    const disabled = this.disableHandsFree();
    this.ctx.post(routeHandsFreeStopped(classifyError(reason)));
    probeNetworkNow();
    await disabled;
  }

  /**
   * Deactivate hands-free mode. Safe to call from any HF sub-state.
   * Cleans up VAD subscription, Voxtral session, and audio capture.
   *
   * Ordering: clear UI flags FIRST so the toggle and discs snap back
   * instantly, then tear down resources. If audioCapture.stopStreaming
   * stalls on Android (it has happened in production), the UI is still
   * coherent.
   */
  async disableHandsFree(): Promise<void> {
    if (!this.hfEnabled) return;
    log.info('[orch/hf] disabling');

    this.hfPaused = false;
    this.hfEnabled = false;
    this.hfStarting = false;
    this.hfReconnectPending = false;
    this.setHfState('hf-idle');

    // 1. Clear UI state synchronously — UI is coherent before any await.
    const store = this.ctx.store.getState();
    store.setMode('ptt');
    store.setHfActiveSpeaker(null);
    this.clearHfUnrouted();
    store.setHfLive(null);
    // Sentences that are only true of hands-free go with it.
    store.clearNotices(['hfPaused', 'connectionDroppedHf', 'genericHf', 'didntCatchHf']);

    // Abort any translation still streaming for an HF turn — its onSentence
    // gate would abort eventually, but doing it here is immediate.
    this.hfSkipRequested = true;
    try { this.hfTurnAbort?.abort(); } catch { /* noop */ }
    this.hfTurnAbort = null;
    this.endHfUtterance();

    // 2. Stop VAD subscription.
    this.hfVadUnsub?.();
    this.hfVadUnsub = null;
    this.ctx.deps.vad?.setActive(false);

    // 3. Stop audio capture.
    try { await this.ctx.deps.audioCapture.stopStreaming(); } catch { /* noop */ }

    // 4. Close Voxtral session.
    try {
      if (this.ctx.deps.voxtral.endSession) {
        await this.ctx.deps.voxtral.endSession();
      } else {
        this.ctx.deps.voxtral.cancel();
      }
    } catch (e) {
      log.error('[orch/hf] endSession failed', toError(e));
    }

    // 5. Stop any TTS in flight.
    try { this.ctx.deps.tts.stop(); } catch { /* noop */ }

    this.hfPairA = null;
    this.hfPairB = null;
    this.vadBuffer = new Int16Array(0);
    resetAudioLevel();

    log.info('[orch/hf] disabled');
  }

  /**
   * Pause hands-free without tearing down the session — used when the device
   * loses connectivity. Stops the mic and disarms VAD; keeps `hfEnabled=true`
   * so the UI still reflects HF mode, and puts the `hfPaused` notice on both
   * halves: a flat wave does not say that the phone has stopped listening,
   * nor that it will start again by itself.
   * Safe to call when already paused or when HF is not active.
   */
  async pauseHandsFree(): Promise<void> {
    if (!this.hfEnabled || this.hfPaused) return;
    log.info('[orch/hf] pausing — network offline');
    this.hfPaused = true;
    this.setHfState('hf-idle');
    this.vadBuffer = new Int16Array(0);
    this.endHfUtterance();
    resetAudioLevel();
    this.ctx.store.getState().setHfLive(null);
    this.ctx.notify('hfPaused', null, 'hf');
    this.ctx.deps.vad?.setActive(false);
    try { await this.ctx.deps.audioCapture.stopStreaming(); } catch { /* noop */ }
  }

  /**
   * Resume hands-free after a pause — restarts audio capture with the same
   * dual routing and re-arms VAD. Safe to call when not paused.
   *
   * Never returns still paused. It used to, on a capture that would not
   * restart, and the caller — which cannot tell — put the control back to
   * its listening look over a dead microphone. If listening cannot be
   * resumed, hands-free is dropped and both halves are told.
   */
  async resumeHandsFree(): Promise<void> {
    if (!this.hfEnabled || !this.hfPaused) return;
    log.info('[orch/hf] resuming — network online');
    try {
      this.ctx.agc.reset();
      this.ctx.deps.audioCapture.startStreaming(this.hfOnAudio);
    } catch (e) {
      log.error('[orch/hf] resume audio capture failed', toError(e));
      await this.dropHandsFree(`Audio capture failed: ${errorMessage(e)}`);
      return;
    }
    this.hfPaused = false;
    this.hfReconnectStreak = 0;
    this.ctx.store.getState().clearNotices(['hfPaused']);
    if (this.hfReconnectPending) {
      // The socket did not survive the outage. Reconnecting re-arms the VAD
      // itself once the new session is open, or drops hands-free out loud.
      this.hfReconnectPending = false;
      await this.attemptHfReconnect();
      return;
    }
    this.ctx.deps.vad?.setActive(true);
  }

  /** Whether hands-free is currently paused (e.g. due to offline). */
  isHandsFreePaused(): boolean {
    return this.hfPaused;
  }

  /**
   * Dual-path HF capture callback. While the phone is speaking (and during
   * cooldown) the mic is hearing the phone's own TTS — that audio must NOT
   * reach the Voxtral session, or the accumulator grows an echo prefix the
   * router later detects as the other language (a feedback-loop ingredient).
   *
   * This gate is the whole defence, not a belt beside a brace. Hardware echo
   * cancellation was always too device-dependent to lean on, and the capture
   * path now uses VOICE_RECOGNITION, which does not offer any — so nothing
   * downstream of here removes the phone's own voice if this lets it through.
   */
  private readonly hfOnAudio = (base64Pcm: string): void => {
    // One question decides both consumers: is this the room talking, or the
    // phone hearing itself? Only the room may reach the transcriber, and only
    // the room may drive the seam wave.
    const fromTheRoom = this.hfState !== 'hf-speaking' && this.hfState !== 'hf-cooldown';
    // Decoded once for both consumers, and they get different audio: the
    // transcriber gets it levelled, the detector and the meter get it raw.
    // The VAD's thresholds are calibrated against the room, and normalising
    // underneath them would move the one detector that must not drift.
    const pcm = decodePcm16(base64Pcm);
    if (fromTheRoom) {
      const levelled = this.ctx.agc.process(pcm);
      this.ctx.deps.voxtral.feedAudio(
        levelled === pcm ? base64Pcm : encodePcm16(levelled),
      );
    }
    this.feedAudioToVad(pcm, fromTheRoom);
  };

  /**
   * Abandon whatever is being said. One call, because there is one thing to
   * abandon — everything an utterance set in motion is reachable from it, so
   * disabling, pausing and reconnecting no longer keep their own lists of
   * fields to remember to clear.
   */
  private endHfUtterance(): void {
    this.hfUtterance?.end();
    this.hfUtterance?.cancelRun();
    this.hfUtterance = null;
  }

  /** The utterance being spoken right now, if this is still its turn to speak.
   *  Anything async holds its own reference and compares it against this. */
  private current(u: Utterance): boolean {
    return (
      this.hfUtterance === u &&
      !u.ended &&
      this.hfEnabled &&
      !this.hfPaused &&
      this.hfState === 'hf-capturing'
    );
  }

  private handleHfSpeechStart(): void {
    if (!this.hfEnabled || this.hfPaused || this.hfState !== 'hf-idle') return;
    log.info('[orch/hf] speech_start → capturing');
    // A new object, not a reset: whatever the last utterance still has in the
    // air now answers to something nothing points at, and is dropped.
    this.endHfUtterance();
    this.hfUtterance = new Utterance((text) => this.ctx.repairTranscript(text, this.roomLanguages()));
    this.ctx.resetRepairs();
    this.setHfState('hf-capturing');
  }

  /**
   * Send the translation now, on the transcript we already have, without
   * waiting for the turn to be certain. See TranslationRun.
   *
   * Routing here may lean on weak evidence, unlike the endpoint shortcut: this
   * decision is reversible. If the utterance turns out to travel the other way,
   * or to say something else, the result is discarded unread.
   */
  private startTranslation(
    u: Utterance,
    text: string,
    sourceLang: string,
    targetLang: string,
  ): TranslationRun | null {
    const cfg = this.ctx.config;
    if (!cfg) return null;

    const run = new TranslationRun(text, sourceLang, targetLang);
    u.run = run;
    u.runCount++;

    void this.ctx.deps.translator
      .translateStream({
        signal: run.abort.signal,
        apiKey: cfg.apiKey,
        sourceText: text,
        sourceLang,
        targetLang,
        model: cfg.translationModel,
        context: this.ctx.translationContext(
          sourceLang === this.hfPairA
            ? []
            : this.roomLanguages().filter((lang) => lang !== this.hfPairA && lang !== sourceLang),
        ),
        onRequestOpen: () => run.noteOpen(Date.now()),
        onFirstToken: () => run.noteFirstToken(Date.now()),
        onDelta: (fullSoFar) => run.noteDelta(fullSoFar),
        onSentence: (sentence) => run.noteSentence(sentence),
        onDone: (fullText) => run.noteDone(fullText),
        onError: (err) => run.noteError(err),
      })
      .catch((e) => run.noteError(toError(e)));

    return run;
  }

  /** Start the translation ahead of the ending, if the transcript is worth
   *  guessing on. Speaker alternation is not evidence about THIS utterance and
   *  the turn it would guess can still change, so it never triggers one. */
  private speculate(u: Utterance): void {
    const text = u.text();
    if (spokenWeight(text) < FAST_PATH_MIN_CHARS) return;
    if (u.run !== null && sameUtterance(u.run.sourceText, text)) return;
    if (u.runCount >= MAX_SPECULATIONS_PER_UTTERANCE) return;

    const routing = this.routeUtterance(null, text);
    if (!routing || routing.kind === 'fallback') return;

    u.cancelRun();
    log.info(`[orch/hf] translating ahead of the ending (${routing.sourceLang}→${routing.targetLang})`);
    // The target voice is knowable now too — warm it while the request flies.
    this.ctx.deps.tts.prewarm(routing.targetLang);
    this.startTranslation(u, text, routing.sourceLang, routing.targetLang);
  }

  /**
   * The transcript, if it is safe to act on without the server's final: long
   * enough to be a sentence, no longer growing, and unambiguous about which
   * direction it should travel.
   *
   * That last condition is not fussiness. Skipping the final also skips the
   * audio language tag that comes with it, so the shortcut only exists where
   * the text alone decides the routing outright. Anything the classifier is
   * merely leaning towards goes the slow way and keeps its second opinion.
   */
  private inspect(u: Utterance, now: number): { text: string | null; blocked: FastPathBlock } {
    const text = u.text();
    if (spokenWeight(text) < FAST_PATH_MIN_CHARS) return { text: null, blocked: 'no-transcript' };
    if (!u.settled(now)) return { text: null, blocked: 'still-arriving' };
    const pairA = this.hfPairA;
    const pairB = this.hfPairB;
    if (!pairA || !pairB) return { text: null, blocked: 'routing-unclear' };
    const a = primarySubtag(pairA);
    const b = primarySubtag(pairB);
    if (a === b) return { text: null, blocked: 'routing-unclear' };
    const vote = this.voteOnText(text, pairA, pairB);
    if (!vote) return { text: null, blocked: 'routing-unclear' };
    if (
      vote.strength !== 'strong' &&
      this.hfUntaggedStreak < UNTAGGED_UTTERANCES_TO_TRUST_TEXT
    ) {
      return { text: null, blocked: 'routing-unclear' };
    }
    return { text, blocked: 'none' };
  }

  /**
   * Early endpoint. The VAD noticed a short silence — not enough on its own to
   * call the turn over — but the transcript may know better. Ask for it, and
   * arm the check that reads it.
   */
  private handleHfSpeechPause(lastSpeechAt: number): void {
    const u = this.hfUtterance;
    if (!u || !this.current(u)) return;
    u.pauseHintAt = lastSpeechAt;
    u.armSettleCheck(() => this.closePause(u));
  }

  /**
   * The pause hint's answer: close the segment, then read what it says.
   *
   * The close used to go out the instant the hint fired, which put a segment
   * boundary in the middle of whatever the server was still emitting. Two
   * things happen at that boundary, and both cost words. The flush ends the
   * segment, so the next one starts with no memory of the sentence it is
   * continuing — and Voxtral is an LLM-based recogniser, so the words already
   * transcribed are exactly what it leans on when the audio is ambiguous,
   * which is what fast, reduced, run-together speech IS. And if the 280 ms of
   * silence was not a pause between words but a stop closure inside one, the
   * boundary lands mid-word: neither half is a word, and both halves get
   * written as something that is.
   *
   * Waiting for the transcript to stop growing removes both. It costs nothing
   * on the case the early close was built for — a short utterance streams no
   * deltas at all, so the check fires immediately — and up to
   * PARTIAL_SETTLED_MS on the case where words are still arriving, which is
   * precisely the case where cutting is a bad idea. Speech resuming cancels
   * it, so a breath now costs no boundary at all rather than one per breath.
   */
  private closePause(u: Utterance): void {
    if (u.pauseHintAt === null || !this.current(u)) return;
    if (!u.closedThisPause) {
      u.closedThisPause = true;
      this.closeSegment(u);
    }
    this.evaluateEndpoint(u);
  }

  /**
   * Ask for the transcript instead of waiting to be offered it.
   *
   * For a short utterance — which is most of a real conversation — Voxtral
   * streams no delta at all: every word arrives in the final, and the final is
   * only requested once the hangover concedes. So the words exist nowhere until
   * ~850 ms after the speaker stopped, and every shortcut declines for want of
   * a transcript. That is measured, not theorised: `no-transcript` on every
   * short turn, while long ones took the fast path fine.
   *
   * Closing the segment at the pause hint moves the whole round trip off the
   * critical path — it runs *during* the silence rather than after it. Both
   * paths gain: an utterance that closes a sentence can end early on punctuated
   * evidence, and one that does not still finds its transcript already in hand
   * when the hangover expires.
   *
   * The round trip is also the safety margin. The answer lands ~230 ms later,
   * around 500 ms of observed silence, and a speaker who was only drawing
   * breath has resumed by then — which cancels everything this armed. Closing
   * the segment early does not split the turn either: words spoken after it
   * stream into a fresh segment and are joined back on.
   */
  private closeSegment(u: Utterance): SegmentClose | null {
    if (u.closing !== null) {
      u.noteLanguage(u.closing.language);
      return u.closing;
    }
    const close = this.ctx.deps.voxtral.closeSegment;
    if (!close) return null;

    const startedAt = Date.now();
    const closed = close.call(this.ctx.deps.voxtral, finalTimeoutFor(startedAt - u.startedAt));
    u.closing = closed;
    u.closedEarly = true;
    // A turn that does not wait for the answer would otherwise never see the
    // tag, and routing would think the server had stopped sending one.
    u.noteLanguage(closed.language);

    // Settling this handle is the only thing that lets the NEXT pause open a
    // close of its own, so both outcomes must clear it — including the ones
    // nobody is waiting on.
    closed.final.then(
      (r) => {
        u.closingMs = Date.now() - startedAt;
        u.closing = null;
        // The turn already took what it needed; this answer is for a segment
        // whose words are spoken by now.
        if (u.ended) return;
        try {
          u.absorbSegment(r.text, r.language);
          if (!this.current(u)) return;
          this.writeHfLive(u);
          this.evaluateEndpoint(u);
        } catch (e) {
          log.error('[orch/hf] segment handler threw', toError(e));
        }
      },
      (cause: unknown) => {
        u.closingMs = Date.now() - startedAt;
        u.closing = null;
        // Not an error the speaker should ever see: the hangover behind this
        // is the fallback, and it is about to run anyway.
        log.warn(`[orch/hf] segment close did not answer: ${errorMessage(cause)}`);
      },
    );
    return closed;
  }

  /** The speaker was not finished. */
  private handleHfSpeechResume(): void {
    const u = this.hfUtterance;
    if (!u || u.pauseHintAt === null) return;
    u.resumeSpeaking();
  }

  /**
   * Everything the pause hint armed, answered in one place: start the
   * translation if there is enough to guess on, and end the turn if the
   * transcript says the speaker is finished.
   *
   * Called whenever the evidence changes — the settle timer firing, a segment
   * answering — because the earliest moment we know what was said is not a
   * time that can be predicted. Voxtral buffers TARGET_STREAMING_DELAY_MS of
   * audio, so at 400 ms of silence the words just spoken are still in flight;
   * measured on device, that is exactly why every shortcut used to decline.
   */
  private evaluateEndpoint(u: Utterance): void {
    const pausedAt = u.pauseHintAt;
    if (pausedAt === null || !this.current(u)) return;

    // Whatever happens to the turn, the translation can start now. It is the
    // longest link in the chain, so the silence still being waited out below
    // is time it can spend in flight instead.
    this.speculate(u);

    const settled = this.inspect(u, Date.now()).text;
    if (settled === null || !CLOSED_THOUGHT_RE.test(settled)) return;
    // Ending the turn early is the one use of a short transcript that cannot
    // be taken back: the microphone is gated while the reply is read, so what
    // the speaker says next is lost. `inspect` weighs 「はい。」 as enough to
    // translate ahead on and to use once the hangover concedes; here the plain
    // length still decides, as it always has, and a three-character answer
    // waits out the hangover — where the translation is already in flight.
    if (settled.length < FAST_PATH_MIN_CHARS) return;
    log.info('[orch/hf] early endpoint — transcript closed a sentence');
    // Cancel the hangover that would otherwise deliver a second ending.
    this.ctx.deps.vad?.endUtterance?.();
    void this.takeTurn(u, 'punctuation', pausedAt);
  }

  /**
   * The utterance is over — take the turn.
   *
   * Reached two ways, and the difference between them is one argument: the
   * transcript closed a sentence during the pause hint ('punctuation'), or the
   * hangover conceded ('silence'). Everything after that is the same work, so
   * it is written once.
   *
   * There is one decision here: use the transcript in hand, or wait for the
   * server's. `inspect` answers it, and the answer only ever comes out "wait"
   * when the words are missing or still arriving — in which case the round trip
   * is what the speaker is waiting for and there is nothing to save.
   */
  private async takeTurn(
    u: Utterance,
    endpoint: HfEndpoint,
    lastSpeechAt?: number,
  ): Promise<void> {
    if (!this.current(u)) return;
    if (!this.ctx.deps.voxtral.closeSegment) return;

    const vadEndAt = Date.now();
    // When the room actually went quiet — not when the hangover expired.
    // Every latency number below is measured from here, because this is where
    // the person starts waiting.
    const speechEndAt = lastSpeechAt ?? vadEndAt;
    const capturedMs = vadEndAt - u.startedAt;
    log.info(`[orch/hf] speech_end (${endpoint}) → closing (captured ${capturedMs} ms)`);
    u.end();
    this.setHfState('hf-flushing');

    const store = this.ctx.store.getState();
    const inspected = this.inspect(u, vadEndAt);
    const closeSentAt = Date.now();

    // Close the segment either way — the server has to, so the next speaker
    // starts clean. Whether we wait for its answer is the whole question.
    const closed = this.closeSegment(u);
    if (!closed) return;
    if (inspected.text === null) {
      // Nothing usable in hand. If a close was already sent at the pause hint
      // this is most of a round trip already paid for; otherwise it is the one
      // wait standing between a speaker and their turn, and it is unavoidable —
      // the words exist nowhere else.
      try {
        const final = await closed.final;
        u.absorbSegment(final.text, final.language);
      } catch (e) {
        log.error('[orch/hf] segment close failed', toError(e));
        store.setHfLive(null);
        if (this.hfEnabled) {
          this.setHfState('hf-idle');
          await this.attemptHfReconnect();
        }
        return;
      }
      if (!this.hfEnabled || this.hfPaused || this.getHfState() !== 'hf-flushing') return;
    }

    const closedAt = Date.now();
    const language = u.language;
    if (language) this.hfUntaggedStreak = 0;
    else if (this.hfUntaggedStreak < UNTAGGED_UTTERANCES_TO_TRUST_TEXT) {
      this.hfUntaggedStreak++;
    }

    // The live partial's job ends where the routed turn begins.
    store.setHfLive(null);
    if (!this.hfEnabled) return;

    const trimmed = u.text().trim();
    if (trimmed.length === 0) {
      // Scrub before going back to listening. The segment was closed, but audio
      // keeps reaching the session while this runs — the tail of a sentence the
      // endpoint cut short — and the accumulator is not per-utterance. Left
      // alone it becomes the PREFIX of whatever the next person says, which is
      // "I spoke, nothing happened, I spoke again and it translated both at
      // once": the speaker sees one failure and then a second turn carrying the
      // wreckage of the first, routed by text that is half somebody else's.
      // Orphaned words are worth less than a clean next turn.
      this.ctx.deps.voxtral.resetUtterance?.();
      this.setHfState('hf-idle');
      return;
    }

    // Route by detected language.
    const routing = this.routeUtterance(language ?? null, trimmed);
    const pairA = this.hfPairA;
    const pairB = this.hfPairB;
    if (!routing) {
      // Mismatched/discarded — say so, and emit compact telemetry, if we have
      // pair context.
      if (pairA && pairB) {
        log.info(`[orch/hf] unrouted utterance lang=${language ?? 'none'} chars=${trimmed.length}`);
        // Whose words they were: the half the live caption was on, when it
        // got as far as choosing one. Otherwise it is anyone's guess, and
        // the sentence goes to both halves rather than to the wrong one.
        this.ctx.notify('didntCatch', u.side, 'hf');
        // The one-word mark beside the disc needs a single side: failing a
        // caption, whoever did not speak last (people alternate).
        const lastDone = [...this.ctx.store.getState().turns].reverse().find(t => t.stage === 'done');
        const guess: PersonId = lastDone?.speakerId === 'person_a' ? 'person_b' : 'person_a';
        this.flashHfUnrouted(u.side ?? guess);
        log.info(
          `[hf_turn] ${JSON.stringify({
            kind: 'hf_turn',
            routedLanguage: language ?? null,
            configuredPair: [pairA, pairB],
            routingResult: 'mismatched',
            utteranceWordCount: trimmed.split(/\s+/).filter(Boolean).length,
          })}`,
        );
      }
      // Same reasoning as the empty transcript above: this text belongs to no
      // turn, so it must not survive into the next one.
      this.ctx.deps.voxtral.resetUtterance?.();
      this.setHfState('hf-idle');
      return;
    }

    const { speakerId, sourceLang, targetLang, kind: routingKind } = routing;
    this.setHfState('hf-routing');
    store.setHfActiveSpeaker(speakerId);

    await this.dispatchHfTurn(u, speakerId, sourceLang, targetLang, trimmed, {
      speechEndAt,
      vadEndAt,
      closeSentAt,
      closedAt,
      endpoint,
      transcriptSource: inspected.text !== null ? 'settled-partial' : 'server-final',
      fastPathBlock: inspected.blocked,
      earlyClose: !u.closedEarly ? 'none' : inspected.text !== null ? 'used' : 'empty',
      earlyCloseMs: u.closingMs,
      untaggedStreak: this.hfUntaggedStreak,
      routedLanguage: language ?? null,
      configuredPair: [pairA ?? '', pairB ?? ''],
      routingResult: routingKind,
    });

    if (this.hfEnabled) {
      store.setHfActiveSpeaker(null);
      this.setHfState('hf-cooldown');
      // A conversation alternates, so the voice the next turn needs is almost
      // always the one we did NOT just speak. Select it now, in the cooldown,
      // where nobody is waiting for it — guess wrong and the next turn pays a
      // switch it would have paid anyway.
      //
      // Selecting, not warming. The first version of this called prewarm(),
      // whose silent primer is a real synth-and-play cycle; measured on
      // device it left that primer in the native queue ahead of the next
      // reply and roughly tripled its queue-to-audio time. Warming between
      // turns costs more than it saves.
      if (pairA && pairB) {
        const toGuest = primarySubtag(targetLang) !== primarySubtag(pairA);
        const nextVoice = toGuest ? pairA : this.ctx.replyLanguage(pairA, pairB);
        this.ctx.deps.tts.presetVoice(nextVoice);
      }
      await new Promise<void>((r) => setTimeout(r, HF_COOLDOWN_MS));
      if (this.hfEnabled && !this.hfPaused) {
        // Scrub whatever leaked past the capture gate (chunks in flight when
        // the state flipped) before listening for the next speaker.
        this.ctx.deps.voxtral.resetUtterance?.();
        this.setHfState('hf-idle');
        this.ctx.deps.vad?.setActive(true);
      } else if (this.hfEnabled) {
        this.setHfState('hf-idle');
      }
    }
  }

  /** Show the "again?" word beside one disc for HF_UNROUTED_HOLD_MS. It is
   *  only a mark: listening has already resumed, and the next utterance does
   *  not wait for it. */
  private flashHfUnrouted(side: PersonId): void {
    this.clearHfUnrouted();
    this.ctx.store.getState().setHfUnroutedSpeaker(side);
    this.hfUnroutedTimer = setTimeout(() => {
      this.hfUnroutedTimer = null;
      this.ctx.store.getState().setHfUnroutedSpeaker(null);
    }, HF_UNROUTED_HOLD_MS);
  }

  private clearHfUnrouted(): void {
    if (this.hfUnroutedTimer !== null) clearTimeout(this.hfUnroutedTimer);
    this.hfUnroutedTimer = null;
    this.ctx.store.getState().setHfUnroutedSpeaker(null);
  }

  private routeUtterance(
    detectedLang: string | null,
    text: string,
  ): {
    speakerId: PersonId;
    sourceLang: string;
    targetLang: string;
    kind: HfRoutingKind;
  } | null {
    const pairA = this.hfPairA;
    const pairB = this.hfPairB;
    if (!pairA || !pairB) return null;

    const store = this.ctx.store.getState();
    const guestLangs = this.ctx.guestLanguages(pairA, pairB);
    const replyLang = this.ctx.replyLanguage(pairA, pairB);

    // Compare BCP-47 primary subtags so "es-MX" matches "es" symmetrically
    // and a regional pair like (es, es-MX) doesn't always route to A.
    const a = primarySubtag(pairA);
    const b = primarySubtag(pairB);

    if (a !== b) {
      if (
        foreignToPair(text, a, b) &&
        !guestLangs.some((lang) => writtenInScriptOf(text, primarySubtag(lang)))
      ) {
        // Written in an alphabet neither speaker uses: whatever was heard, it
        // was not a sentence from this conversation. Asked first, because no
        // tag outranks the words themselves. Latin text is never foreign in
        // this sense — it is how a brand or a loanword comes back from any
        // speaker ("YouTube" in a ja/ko room) — and goes on to be routed.
        //
        // This used to hang on the audio tag naming a third language, back
        // when that tag never arrived on a device and the branch never ran.
        // With a model that does send one, it would have dropped every short
        // answer the tagger misheard — "Genial." tagged Catalan — on the word
        // of the least reliable witness available. The script of the text is
        // the same evidence push-to-talk already refuses a transcript on.
        //
        // Answering null is all that happens here — this is also asked about
        // transcripts still being spoken (see speculate), and the feedback
        // belongs to the turn that is actually dropped (see takeTurn).
        return null;
      }

      // A tag is a vote only when it names one of the two languages in the
      // room. Any other value is the tagger being wrong about a conversation
      // whose languages are known — Catalan heard in Spanish is the standing
      // example — and counts as no tag at all, not as a third verdict.
      const dl = detectedLang ? primarySubtag(detectedLang) : null;
      const taggedGuestLang = guestLangs.find((lang) => primarySubtag(lang) === dl);
      const audioVote: 'a' | 'b' | null =
        dl === a ? 'a' : taggedGuestLang !== undefined ? 'b' : null;

      // The transcript is stronger routing evidence than the audio tag: it is
      // the very text about to be translated, so ITS language decides which
      // direction produces a real translation. The audio tag misfires often
      // enough (Spanish tagged en, Catalan for Spanish, or missing entirely)
      // that trusting it alone made HF "translate" Spanish into Spanish and
      // parrot the speaker. Strong text evidence overrides a contradicting
      // tag; weak evidence only fills in when the tag abstained — and both
      // beat blind speaker alternation.
      const textVote = this.voteOnText(text, pairA, pairB);
      const textSide =
        textVote && (textVote.strength === 'strong' || audioVote === null)
          ? textVote.side
          : null;
      const side = textSide ?? audioVote;

      if (side) {
        const kind: HfRoutingKind = textSide
          ? audioVote && audioVote !== textSide
            ? 'text-override'
            : 'text'
          : 'matched';
        if (kind === 'text-override') {
          log.warn(
            `[orch/hf] transcript overrides audio tag lang=${detectedLang} → ${side === 'a' ? a : b} chars=${text.length}`,
          );
        }
        if (side === 'a') {
          return { speakerId: 'person_a', sourceLang: pairA, targetLang: replyLang, kind };
        }
        // Which of the guest's languages: what the text says, then the tag,
        // then the one they were already speaking.
        const spoken =
          textSide === 'b' && textVote !== null && textVote.guestIndex !== null
            ? guestLangs[textVote.guestIndex]
            : taggedGuestLang;
        return { speakerId: 'person_b', sourceLang: spoken ?? replyLang, targetLang: pairA, kind };
      }
    }

    // No usable evidence (or ambiguous same-subtag pair) — alternate from
    // last routed turn. First turn defaults to person_a. A tag from outside
    // the pair lands here too, and the guess is checked before it is spoken
    // (see confirmDirection).
    const lastDone = [...store.turns].reverse().find(t => t.stage === 'done');
    if (lastDone?.speakerId === 'person_a') {
      return { speakerId: 'person_b', sourceLang: replyLang, targetLang: pairA, kind: 'fallback' };
    }
    return { speakerId: 'person_a', sourceLang: pairA, targetLang: replyLang, kind: 'fallback' };
  }

  /**
   * Whether the direction was decided WITHOUT reading the transcript.
   *
   * 'text' and 'text-override' read the very words about to be translated, and
   * are trusted. The other two are not evidence about this utterance: 'matched'
   * takes the audio tag's word for it, and that tag is the thing that has been
   * observed calling Spanish English; 'fallback' had nothing at all and
   * alternated. Those are the directions worth checking.
   */
  private directionWasGuessed(kind: HfRoutingKind): boolean {
    return kind === 'fallback' || kind === 'matched';
  }

  /**
   * Ask the translation whether the direction was right, before anyone sees or
   * hears it.
   *
   * A guessed direction fails in one specific, humiliating way: asked to
   * translate a language into itself, the model returns the sentence unchanged
   * and the app reads the speaker their own words back. It is the failure the
   * routing rewrite was built to prevent, and it survives in exactly the case
   * routing has no evidence for — a short utterance the lexicon cannot place,
   * from a server that sent no usable audio tag. "Genial." came back
   * "Genial."
   *
   * So the guess is run first and read before it is shown. If it returned its
   * own input, the other direction is tried; whichever produced a real
   * translation is the one the turn uses. If BOTH come back unchanged the word
   * genuinely survives translation ("Madrid", "hotel", "OK") and the original
   * stands — two requests is the cap, and only on a direction nobody had
   * evidence for.
   *
   * The cost is that these turns do not stream to the screen while they run.
   * That is affordable precisely because it is the ambiguous ones that get
   * here: a transcript the lexicon cannot place is a handful of words, and its
   * translation arrives whole.
   */
  private async confirmDirection(
    u: Utterance,
    guess: TranslationRun,
    sourceText: string,
    dir: { speakerId: PersonId; sourceLang: string; targetLang: string },
  ): Promise<{
    run: TranslationRun;
    dir: { speakerId: PersonId; sourceLang: string; targetLang: string };
    flipped: boolean;
  } | null> {
    await guess.settled();
    if (!this.hfEnabled || u.run !== guess) return null;
    if (!guess.returnedItsInput(sourceText)) return { run: guess, dir, flipped: false };

    const other: typeof dir = {
      speakerId: dir.speakerId === 'person_a' ? 'person_b' : 'person_a',
      sourceLang: dir.targetLang,
      targetLang: dir.sourceLang,
    };
    log.warn(
      `[orch/hf] ${dir.sourceLang}→${dir.targetLang} returned its own input — ` +
      `trying ${other.sourceLang}→${other.targetLang}`,
    );
    const retry = this.startTranslation(u, sourceText, other.sourceLang, other.targetLang);
    if (!retry) return { run: guess, dir, flipped: false };
    await retry.settled();
    if (!this.hfEnabled || u.run !== retry) return null;

    // Unchanged both ways: the word is the same in both languages, and the
    // direction we guessed is as good as the one we tried.
    if (retry.returnedItsInput(sourceText)) {
      log.info('[orch/hf] unchanged in both directions — the word survives translation');
      return { run: retry, dir, flipped: false };
    }
    return { run: retry, dir: other, flipped: true };
  }

  private async dispatchHfTurn(
    u: Utterance,
    speakerId: PersonId,
    sourceLang: string,
    targetLang: string,
    sourceText: string,
    telemetry: {
      speechEndAt: number;
      vadEndAt: number;
      closeSentAt: number;
      closedAt: number;
      endpoint: HfEndpoint;
      transcriptSource: 'settled-partial' | 'server-final';
      fastPathBlock: FastPathBlock;
      earlyClose: EarlyCloseOutcome;

      /** Duration of the pause-hint round trip. Off the critical path — it ran
       *  inside endpointDelay — so it is reported, not summed. */
      earlyCloseMs: number;
      untaggedStreak: number;
      routedLanguage: string | null;
      configuredPair: [string, string];
      routingResult: HfRoutingKind;
    },
  ): Promise<void> {
    const cfg = this.ctx.config;
    if (!cfg) return;

    const store = this.ctx.store.getState();
    this.setHfState('hf-speaking');
    this.ctx.deps.vad?.setActive(false);

    // A translation may already be in flight from the pause hint. Keep it only
    // if it is a translation of THIS utterance, in THIS direction — otherwise
    // it is a guess that missed, and it is discarded unread.
    const guess = u.run;
    const speculative = guess !== null && guess.answers(sourceText, sourceLang, targetLang);
    if (guess !== null && !speculative) {
      log.info('[orch/hf] speculative translation discarded — the utterance changed');
      u.cancelRun();
    }
    // One path from here: either the run that was already flying, or one sent
    // now. A turn attaches to it the same way in both cases.
    let run = speculative
      ? guess
      : this.startTranslation(u, sourceText, sourceLang, targetLang);
    if (!run) return;

    let dir = { speakerId, sourceLang, targetLang };
    let flipped = false;
    if (!speculative && this.directionWasGuessed(telemetry.routingResult)) {
      const settled = await this.confirmDirection(u, run, sourceText, dir);
      if (settled === null) return;
      run = settled.run;
      dir = settled.dir;
      flipped = settled.flipped;
    }
    ({ speakerId, sourceLang, targetLang } = dir);
    if (flipped) store.setHfActiveSpeaker(speakerId);

    const id = newTurnId();
    // A turn that routed answers the last "again?" better than its timer.
    this.clearHfUnrouted();
    store.startTurn({
      id,
      speakerId,
      sourceLang,
      targetLang,
      sourceText,
      translatedText: '',
      stage: 'translating',
      startedAt: Date.now(),
    });
    this.ctx.deps.tts.prewarm(targetLang);
    // A turn dispatched as the pause landed: `startTurn` has just taken every
    // notice down, and the pause is still true.
    if (this.hfPaused) this.ctx.notify('hfPaused', null, 'hf');

    const abort = run.abort;
    this.hfTurnAbort = abort;
    this.hfSkipRequested = false;
    const listenerId: PersonId = speakerId === 'person_a' ? 'person_b' : 'person_a';
    const ttsPromises: Promise<void>[] = [];
    let firstTokenAt: number | null = null;
    let requestOpenAt: number | null = null;
    let firstTtsStartAt: number | null = null;
    let firstAudioAt: number | null = null;
    let lastDeltaWriteAt = 0;
    let failed = false;

    const sink: TranslationSink = {
      onFirstToken: (at) => {
        if (firstTokenAt === null) firstTokenAt = at;
        this.ctx.deps.tts.prewarm(targetLang);
      },
      onDelta: (fullSoFar) => {
        if (!this.hfEnabled) return;
        const now = Date.now();
        if (now - lastDeltaWriteAt < DELTA_WRITE_THROTTLE_MS) return;
        lastDeltaWriteAt = now;
        store.updateTurn(id, { translatedText: fullSoFar.trim() });
      },
      onSentence: (sentence) => {
        if (!this.hfEnabled) { abort.abort(); return; }
        if (firstTtsStartAt === null) firstTtsStartAt = Date.now();
        store.updateTurn(id, { stage: 'speaking' });
        ttsPromises.push(
          this.ctx.deps.tts
            .speakChunk(sentence, targetLang, () => {
              if (firstAudioAt === null) firstAudioAt = Date.now();
            }, listenerId)
            .then((outcome) => {
              if (outcome === 'no-voice') this.ctx.noteNoVoice(targetLang, listenerId);
            })
            .catch((e) => {
              console.warn('[orch/hf] TTS chunk error:', e);
            }),
        );
      },
      onDone: (fullText) => {
        store.updateTurn(id, { translatedText: fullText.trim() });
      },
      onError: (err) => {
        // A reader-initiated skip aborts the stream mid-flight — that is the
        // turn ending as intended, not an error to alarm anyone with.
        if (this.hfSkipRequested) return;
        log.error('[orch/hf] translation error', err);
        failed = true;
        store.endTurn(id, { stage: 'error', errorMessage: err.message });
        const key = classifyError(err.message);
        // Paused offline, both halves already say why and that listening
        // comes back by itself. "Please say it again" would replace that
        // with an instruction nobody can follow, then leave nothing at all.
        if (key && (!this.hfPaused || isOwnerOnly(key))) this.ctx.notify(key, speakerId, 'hf');
        probeNetworkNow();
      },
    };

    await run.attach(sink);
    requestOpenAt = run.openedAt;

    await Promise.all(ttsPromises);
    this.hfTurnAbort = null;
    const endAt = Date.now();

    // Not read back from `store`: that is the state as it was before this
    // turn existed, in which the turn is never found and so never 'error' —
    // every failed hands-free turn was being put back to 'done' here.
    if (!failed) store.endTurn(id, { stage: 'done' });

    // Structured HF turn telemetry. One emit per turn, and the only place the
    // latency budget is written down: every field is a segment of the wait
    // between someone finishing a sentence and hearing it come back, so the
    // parts add up and the biggest one is always obvious.
    const finalAt = telemetry.closedAt;
    const since = (t: number | null): number =>
      t !== null ? t - telemetry.speechEndAt : -1;
    const payload = {
      kind: 'hf_turn' as const,
      endpoint: telemetry.endpoint,
      transcript: telemetry.transcriptSource,
      fastPathBlock: telemetry.fastPathBlock,
      earlyClose: telemetry.earlyClose,
      earlyCloseMs: telemetry.earlyCloseMs,
      untaggedStreak: telemetry.untaggedStreak,
      // Whether a guessed direction was checked, and whether checking changed
      // it. 'kept' is the check running and finding nothing wrong, which must
      // not look like the check never running at all.
      direction: !this.directionWasGuessed(telemetry.routingResult)
        ? 'from-transcript'
        : flipped ? 'flipped' : 'kept',
      translation: speculative ? 'speculative' : 'fresh',
      // How much of the request flew before the turn was even certain.
      translationLead: speculative ? finalAt - run.startedAt : 0,
      // The number that matters: silence → first audible word.
      speechEndToAudio: since(firstAudioAt),
      endpointDelay: telemetry.vadEndAt - telemetry.speechEndAt,
      vadEndToClose: telemetry.closeSentAt - telemetry.vadEndAt,
      closeToFinal: finalAt - telemetry.closeSentAt,
      finalToFirstToken: firstTokenAt !== null ? firstTokenAt - finalAt : -1,
      // The two halves of the request's own cost: getting answered (connection,
      // queue, prefill) versus the model writing. They need different fixes.
      requestToOpen: requestOpenAt !== null ? requestOpenAt - run.startedAt : -1,
      openToFirstToken:
        requestOpenAt !== null && firstTokenAt !== null ? firstTokenAt - requestOpenAt : -1,
      firstTokenToFirstTtsStart:
        firstTokenAt !== null && firstTtsStartAt !== null
          ? firstTtsStartAt - firstTokenAt
          : -1,
      ttsQueueToAudio:
        firstTtsStartAt !== null && firstAudioAt !== null
          ? firstAudioAt - firstTtsStartAt
          : -1,
      totalTurnDuration: endAt - telemetry.speechEndAt,
      routedLanguage: telemetry.routedLanguage,
      configuredPair: telemetry.configuredPair,
      routingResult: telemetry.routingResult,
      utteranceWordCount: sourceText.split(/\s+/).filter(Boolean).length,
      // What the microphone actually delivered, and what was done about it.
      // A conversation that transcribes badly at -50 dBFS is a placement
      // problem, not a model problem, and there was no way to tell before.
      micDbfs: Math.round(this.ctx.agc.inputDbfs),
      agcGainDb: Math.round(this.ctx.agc.currentGainDb * 10) / 10,
      // How many names were put right on the way in. Zero is the normal case; a
      // repair that fires on ordinary speech has to show somewhere.
      nameRepairs: this.ctx.repairCount,
    };
    log.info(`[hf_turn] ${JSON.stringify(payload)}`);
  }

  /**
   * Streaming HF partials → the transient `hfLive` store field (never a
   * turn: turns don't exist until the utterance is flushed and routed).
   * The side is the text classifier's live guess so the words appear on the
   * SPEAKER's own half; a guess is sticky for the rest of the utterance so
   * the caption doesn't hop across the seam mid-sentence. Until there is
   * enough text to call a side, nothing renders — a caption on the wrong
   * half is worse than a beat of silence.
   */
  private handleHfPartial(text: string): void {
    // Words arriving are the session proving it works.
    this.hfReconnectStreak = 0;
    const u = this.hfUtterance;
    if (!u || u.ended || !this.hfEnabled || this.hfPaused) return;
    if (this.hfState !== 'hf-capturing' && this.hfState !== 'hf-flushing') return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    const now = Date.now();
    // Record every delta. The store write below is throttled because the
    // screen cannot use 30 updates a second, but the endpoint decision is
    // precisely a question about WHEN the transcript last grew — sampled
    // through a throttle, a sentence still arriving would look finished.
    u.noteDelta(trimmed, now);
    // The transcript just grew, so it has not settled after all — push the
    // check back rather than closing through a half-delivered sentence.
    u.armSettleCheck(() => this.closePause(u));
    if (now - this.hfLastPartialWriteAt < HF_PARTIAL_WRITE_THROTTLE_MS) return;
    this.hfLastPartialWriteAt = now;
    this.writeHfLive(u);
  }

  /** Put the utterance so far on the speaker's own half — including any
   *  segment already closed, or the caption would jump backwards to just the
   *  words spoken since. */
  private writeHfLive(u: Utterance): void {
    const text = u.text();
    if (text.length === 0) return;
    if (u.side === null && this.hfPairA && this.hfPairB) {
      const a = primarySubtag(this.hfPairA);
      const b = primarySubtag(this.hfPairB);
      if (a !== b) {
        const vote = this.voteOnText(text, this.hfPairA, this.hfPairB);
        if (vote) u.side = vote.side === 'a' ? 'person_a' : 'person_b';
      }
    }
    this.ctx.store.getState().setHfLive({ side: u.side, text });
  }

  /**
   * Cut the in-flight HF turn short — the reader tapped the streaming
   * translation. Stops TTS, aborts the translation stream, and lets the
   * turn end quietly as 'done' with whatever text already arrived; the
   * machine then proceeds to cooldown and listens again. This is the door
   * out of a long readback nobody needs spoken to the end.
   */
  skipHfTurn(): void {
    if (!this.hfEnabled) return;
    if (this.hfState !== 'hf-routing' && this.hfState !== 'hf-speaking') return;
    log.info('[orch/hf] turn skipped by reader — stopping TTS');
    this.hfSkipRequested = true;
    try { this.hfTurnAbort?.abort(); } catch { /* noop */ }
    try { this.ctx.deps.tts.stop(); } catch { /* noop */ }
  }

  private handleHfError(err: Error): void {
    log.error('[orch/hf] Voxtral error', err);
    // While the session is still opening, `enableHandsFree` is waiting on
    // the same failure and answers for it.
    if (!this.hfEnabled || this.hfStarting) return;
    void this.attemptHfReconnect();
  }

  private async attemptHfReconnect(): Promise<void> {
    const cfg = this.ctx.config;
    if (!cfg || !this.hfEnabled) return;
    // One dead socket is reported twice (its onError, and the segment close
    // that was waiting on it): the second report joins the first reconnect.
    if (this.hfReconnecting) return;

    // Pause VAD + drain buffer so stale frames don't trigger speech_start
    // against a half-open or freshly-reconnected session.
    this.ctx.deps.vad?.setActive(false);
    this.vadBuffer = new Int16Array(0);
    this.endHfUtterance();
    this.ctx.store.getState().setHfLive(null);
    this.setHfState('hf-idle');

    if (this.hfPaused) {
      // Offline: a reconnect now can only fail, and failing switches
      // hands-free off for an outage it was built to wait out.
      log.info('[orch/hf] reconnect deferred — paused offline');
      this.hfReconnectPending = true;
      return;
    }

    if (this.hfReconnectStreak >= MAX_HF_RECONNECTS) {
      log.error(`[orch/hf] ${this.hfReconnectStreak} reconnects in a row heard nothing — disabling HF`);
      void this.dropHandsFree('Voxtral handshake failed: session keeps closing');
      return;
    }
    this.hfReconnectStreak++;

    this.hfReconnecting = true;
    try {
      log.info('[orch/hf] reconnecting in 500 ms');
      await new Promise<void>((r) => setTimeout(r, 500));
      if (!this.hfEnabled) return;
      if (this.hfPaused) {
        this.hfReconnectPending = true;
        return;
      }
      try {
        await this.ctx.deps.voxtral.start(
          this.ctx.sttOptions(cfg, this.roomLanguages(), true),
          {
            onPartial: (text) => this.handleHfPartial(text),
            onFinal: () => {},
            // The same answer as the first session's: a reconnected socket
            // that dies is reconnected again, or waited for while offline.
            onError: (err) => this.handleHfError(err),
          },
        );
        if (!this.hfEnabled) return;
        // Re-arm VAD only after the new session is open — and only if the
        // network did not go again meanwhile; the resume re-arms it then.
        if (!this.hfPaused) this.ctx.deps.vad?.setActive(true);
        log.info('[orch/hf] reconnected');
      } catch (e) {
        log.error('[orch/hf] reconnect attempt failed', toError(e));
        if (this.hfPaused) {
          // The network went while the session was opening: that is the
          // outage being waited out, not a reason to stop.
          this.hfReconnectPending = true;
          return;
        }
        // Named for what it is, as the push-to-talk path does: whatever the
        // socket said, a session that will not open is a connection failure
        // unless the message itself says key or billing.
        void this.dropHandsFree(`Voxtral handshake failed: ${errorMessage(e)}`);
      }
    } finally {
      this.hfReconnecting = false;
    }
  }

  /**
   * Drain one capture chunk into the VAD as 512-sample frames.
   *
   * These are the RAW samples, before SpeechAgc — the detector's thresholds
   * are calibrated against the room, and a normaliser underneath them would
   * silently re-scale the one measurement the app cannot afford to have drift.
   *
   * `fromTheRoom` also gates the audio-level meter: the same frames that feed
   * turn detection carry the loudness that drives the seam wave, so the level
   * is published here rather than in a second pass over the chunk. Frame
   * cadence IS meter cadence — 32 ms, ~31 updates/s, which is what makes the
   * wave track a voice instead of lagging behind it.
   */
  private feedAudioToVad(incoming: Int16Array, fromTheRoom: boolean): void {
    if (!this.ctx.deps.vad || !this.hfEnabled || this.hfPaused) return;
    if (incoming.length === 0) return;

    if (!this.hfFirstAudioLogged) {
      this.hfFirstAudioLogged = true;
      log.info('[orch/hf] audio→vad: first chunk received');
    }

    // Append to frame buffer and drain 512-sample frames. Cap the buffer
    // at MAX_VAD_BUFFER samples so a wedged inferencer can't OOM the heap.
    const merged = new Int16Array(this.vadBuffer.length + incoming.length);
    merged.set(this.vadBuffer);
    merged.set(incoming, this.vadBuffer.length);
    this.vadBuffer =
      merged.length > MAX_VAD_BUFFER_SAMPLES
        ? merged.slice(merged.length - MAX_VAD_BUFFER_SAMPLES)
        : merged;

    while (this.vadBuffer.length >= VAD_FRAME_SAMPLES) {
      const frame = this.vadBuffer.slice(0, VAD_FRAME_SAMPLES);
      if (fromTheRoom) publishAudioFrame(frameRms(frame));
      try {
        this.ctx.deps.vad.feedFrame(frame);
      } catch (e) {
        log.error('[orch/hf] VAD feedFrame threw', toError(e));
        // Drain rest of buffer rather than spamming the same broken inferencer.
        this.vadBuffer = new Int16Array(0);
        return;
      }
      this.vadBuffer = this.vadBuffer.slice(VAD_FRAME_SAMPLES);
    }
  }
}
