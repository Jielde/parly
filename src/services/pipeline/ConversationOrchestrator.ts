// ConversationOrchestrator — owns the per-turn state machine for Parly v4.
//
// One turn ≡ one half-duplex push-to-talk:
//
//   user holds mic ─┬─► capture starts ──► Voxtral WS streams audio ──► partials update UI
//                   │
//   user releases ──┴─► capture stops ──► Voxtral final ──► Mistral translation SSE
//                                                                  │
//                                                                  ▼ (per sentence)
//                                                     react-native-tts speakChunk (queues)
//                                                                  │
//                                                                  ▼ (Promise.all)
//                                                              turn marked done
//
// Hands-free mode is HandsFree.ts. What the two modes share — collaborators,
// configuration, name repair, notices — is TurnContext.ts.

import type { PersonId } from '../../app/types';
import { errorMessage, toError } from '../../app/errors';
import { log } from '../log/logStore';
import { probeNetworkNow } from '../network/monitor';
import type { BeginTurnArgs, HfState, OrchestratorConfig, OrchestratorDeps, OrchestratorState } from './contracts';
import { classifyError } from './errors';
import { HandsFree } from './HandsFree';
import { whichLanguage, writtenInScriptOf } from './textLangId';
import {
  DELTA_WRITE_THROTTLE_MS,
  TurnContext,
  finalTimeoutFor,
  newTurnId,
  primarySubtag,
} from './TurnContext';

/** Grace period between PTT release and mic stop. People release the disc ON
 *  the last syllable, not after it — without this, the word that matters most
 *  gets clipped. The turn is already showing 'transcribing' during it. */
const PTT_RELEASE_HANGOVER_MS = 250;

export class ConversationOrchestrator {
  // PTT state
  private state: OrchestratorState = 'idle';
  private activeTurnId: string | null = null;
  private currentArgs: BeginTurnArgs | null = null;
  /** Guards the async permission check in beginTurn — the only await between
   *  the idle check and state='recording', so two simultaneous presses can't
   *  both pass the gate. */
  private beginning = false;
  private ttsChunkPromises: Promise<void>[] = [];
  private translationAbort: AbortController | null = null;
  private turnCompletionPromise: Promise<void> | null = null;
  private resolveTurnCompletion: (() => void) | null = null;
  /** The turn `cancelTurn` is in the middle of stopping. Aborting a request
   *  makes the translator (and the transcriber) report the abort as an error;
   *  for this turn that report is the stop working, not a failure. */
  private cancellingTurnId: string | null = null;
  /** When the current PTT hold began — scales the final-transcript wait. */
  private pttRecordStartAt: number | null = null;

  private readonly ctx: TurnContext;
  private readonly handsFree: HandsFree;

  constructor(deps: OrchestratorDeps) {
    this.ctx = new TurnContext(deps);
    this.handsFree = new HandsFree(this.ctx, () => this.state === 'idle');
  }

  /** Read-only PTT state for UI debugging. */
  getState(): OrchestratorState {
    return this.state;
  }

  /** Update the API key / model. Safe to call between turns. */
  configure(config: OrchestratorConfig): void {
    this.ctx.config = config;
  }

  /** The languages of the turn in progress. */
  private turnLangs(): readonly string[] {
    return this.currentArgs
      ? [...new Set([...this.spokenLanguages(this.currentArgs), this.currentArgs.targetLang])]
      : [];
  }

  /**
   * The languages the person holding the disc may be speaking. One, as chosen,
   * unless the guest has a second language. Then the guest may use either, and
   * the owner any of them: the disc already says whose turn it is, so mixing
   * them cannot send the translation the wrong way.
   */
  private spokenLanguages({ speakerId, sourceLang, targetLang }: BeginTurnArgs): readonly string[] {
    if (speakerId === 'person_b') return this.ctx.guestLanguages(targetLang, sourceLang);
    const guest = this.ctx.guestLanguages(sourceLang, targetLang);
    return guest.length === 1 ? [sourceLang] : [sourceLang, ...guest];
  }

  /** The turn with its languages settled by what was said: a guest with two
   *  languages is labelled with the one they used. */
  private withSpokenLanguage(args: BeginTurnArgs, text: string): BeginTurnArgs {
    if (args.speakerId !== 'person_b') return args;
    const langs = this.spokenLanguages(args);
    if (langs.length === 1) return args;
    const spoken = whichLanguage(text, langs.map(primarySubtag));
    const known = spoken === null ? undefined : langs[spoken];
    return {
      ...args,
      sourceLang: known ?? this.ctx.replyLanguage(args.targetLang, args.sourceLang),
    };
  }

  /**
   * Best-effort warmup: TTS engine init + an HTTP/2 ping to api.mistral.ai
   * to open the TLS session. Saves ~150-300 ms on the first real translation.
   */
  async prewarm(): Promise<void> {
    await this.ctx.deps.tts.init();
    if (this.ctx.config?.apiKey) {
      await this.ctx.deps.translator.prewarm({
        apiKey: this.ctx.config.apiKey,
        model: this.ctx.config.translationModel,
      });
    }
  }

  /** Begin a PTT turn. Returns a Promise that resolves when the FULL turn
   *  (STT + translation + TTS) completes. Idempotent if already in a turn. */
  async beginTurn(requested: BeginTurnArgs): Promise<void> {
    if (this.handsFree.isHandsFreeActive()) {
      log.warn('[orch] beginTurn ignored — hands-free mode active');
      return;
    }
    if (this.state !== 'idle' || this.beginning) {
      log.warn(`[orch] beginTurn ignored — state=${this.state}`);
      return;
    }
    if (!this.ctx.config?.apiKey) {
      log.error('[orch] beginTurn: no API key configured');
      throw new Error('Orchestrator not configured (missing API key)');
    }
    const cfg = this.ctx.config;
    const spokenLangs = this.spokenLanguages(requested);
    const args: BeginTurnArgs =
      requested.speakerId === 'person_a'
        ? {
            ...requested,
            targetLang: this.ctx.replyLanguage(requested.sourceLang, requested.targetLang),
          }
        : requested;
    const store = this.ctx.store.getState();
    // A fresh press is the reader acting on the last notice — clear it.
    store.setNotice(args.speakerId, null);

    // Mic permission, lazily and in context (not fire-and-forget at launch).
    // If the system dialog appears, this press has physically ended under it,
    // so we never start recording on the same press — grant means the NEXT
    // press works; denial gets a notice with the fix, on the owner's half.
    this.beginning = true;
    try {
      let granted: boolean;
      try {
        granted = await this.ctx.deps.audioCapture.hasPermission();
      } catch {
        granted = true; // permission APIs unavailable — let the platform decide
      }
      if (!granted) {
        const nowGranted = await this.ctx.deps.audioCapture.requestPermission().catch(() => false);
        // Whoever pressed, the permission is the owner's to grant.
        if (!nowGranted) this.ctx.notify('micPermission', args.speakerId, 'ptt');
        return;
      }
    } finally {
      this.beginning = false;
    }

    log.info(`[orch] beginTurn speaker=${args.speakerId} ${args.sourceLang}→${args.targetLang}`);

    const id = newTurnId();
    store.startTurn({
      id,
      speakerId: args.speakerId,
      sourceLang: args.sourceLang,
      targetLang: args.targetLang,
      sourceText: '',
      translatedText: '',
      stage: 'recording',
      startedAt: Date.now(),
    });

    this.state = 'recording';
    this.activeTurnId = id;
    this.currentArgs = args;
    this.pttRecordStartAt = Date.now();
    this.ctx.resetRepairs();
    this.ttsChunkPromises = [];
    this.turnCompletionPromise = new Promise<void>((resolve) => {
      this.resolveTurnCompletion = resolve;
    });

    this.ctx.deps.tts.prewarm(args.targetLang);

    try {
      this.ctx.agc.reset();
      this.ctx.deps.audioCapture.startStreaming((base64Pcm) => {
        this.ctx.deps.voxtral.feedAudio(this.ctx.level(base64Pcm));
      });
    } catch (e) {
      this.failTurn(id, `Audio capture failed: ${errorMessage(e)}`);
      return;
    }

    try {
      await this.ctx.deps.voxtral.start(
        // The disc that was pressed says which languages this turn can be in.
        this.ctx.sttOptions(cfg, spokenLangs, false),
        {
          onPartial: (text) => this.handlePartial(id, text),
          onFinal: (text) => this.handleFinal(id, text),
          onError: (err) => this.failTurn(id, err.message),
        },
      );
    } catch (e) {
      // A quick release no longer aborts the handshake (the client flushes
      // the queued audio when the session opens), so a rejection here is a
      // real connection failure regardless of PTT state — surface it.
      log.error('[orch] Voxtral handshake rejected', toError(e));
      void this.ctx.deps.audioCapture.stopStreaming().catch(() => {});
      this.failTurn(id, `Voxtral handshake failed: ${errorMessage(e)}`);
      return;
    }

    return this.turnCompletionPromise;
  }

  /** End the user's speaking phase (PTT release). */
  async endTurn(): Promise<void> {
    if (this.state !== 'recording') return;
    this.state = 'transcribing';
    const heldMs = this.pttRecordStartAt !== null ? Date.now() - this.pttRecordStartAt : 0;
    const id = this.activeTurnId;
    if (id) {
      const store = this.ctx.store.getState();
      store.updateTurn(id, { stage: 'transcribing' });
    }

    // Release hangover: capture the syllable the release landed on. The UI
    // already shows 'transcribing', so the extra 250 ms is honest.
    await new Promise<void>((r) => setTimeout(r, PTT_RELEASE_HANGOVER_MS));

    try {
      await this.ctx.deps.audioCapture.stopStreaming();
    } catch (e) {
      console.warn('[Orchestrator] stopStreaming failed:', e);
    }
    try {
      // Long holds get a proportionally longer wait for the final before the
      // partial-salvage timeout: the tail of a monologue is the part the
      // speaker cared enough to keep talking for.
      await this.ctx.deps.voxtral.end(finalTimeoutFor(heldMs) + 2_000);
    } catch (e) {
      if (id) this.failTurn(id, `Voxtral end failed: ${errorMessage(e)}`);
    }
  }

  /**
   * Abort the current PTT turn — the user's own act (tapping the reading to
   * stop it, backgrounding the app). Ends quietly as 'done' with whatever
   * text already arrived: no error stage, no notice, no error haptic.
   */
  async cancelTurn(): Promise<void> {
    if (this.state === 'idle') return;
    const id = this.activeTurnId;
    // Marked before anything is aborted: the abort is answered at once, and
    // while the microphone is still stopping, by 'Translation cancelled' on
    // the turn's own onError — which would end it as a failed turn.
    this.cancellingTurnId = id;
    try { this.translationAbort?.abort(); } catch { /* noop */ }
    try { await this.ctx.deps.audioCapture.stopStreaming().catch(() => {}); } catch { /* noop */ }
    try { this.ctx.deps.voxtral.cancel(); } catch { /* noop */ }
    try { this.ctx.deps.tts.stop(); } catch { /* noop */ }
    if (id) {
      const store = this.ctx.store.getState();
      store.endTurn(id, { stage: 'done' });
      this.completeTurn(id);
    }
    if (this.cancellingTurnId === id) this.cancellingTurnId = null;
  }

  // ── Hands-free, see HandsFree.ts ──────────────────────────────────────────

  getHfState(): HfState {
    return this.handsFree.getHfState();
  }

  isHandsFreeActive(): boolean {
    return this.handsFree.isHandsFreeActive();
  }

  isHandsFreePaused(): boolean {
    return this.handsFree.isHandsFreePaused();
  }

  enableHandsFree(pairA: string, pairB: string): Promise<void> {
    return this.handsFree.enableHandsFree(pairA, pairB);
  }

  disableHandsFree(): Promise<void> {
    return this.handsFree.disableHandsFree();
  }

  pauseHandsFree(): Promise<void> {
    return this.handsFree.pauseHandsFree();
  }

  resumeHandsFree(): Promise<void> {
    return this.handsFree.resumeHandsFree();
  }

  skipHfTurn(): void {
    this.handsFree.skipHfTurn();
  }

  // ── PTT internal handlers ─────────────────────────────────────────────────

  private handlePartial(turnId: string, partial: string): void {
    if (turnId !== this.activeTurnId) return;
    const store = this.ctx.store.getState();
    // Repaired here as well as in the final, so the speaker watching their own
    // words appear never sees a name spelled one way and then another.
    store.updateTurn(turnId, { sourceText: this.ctx.repairTranscript(partial, this.turnLangs()) });
  }

  private handleFinal(turnId: string, finalText: string): void {
    if (turnId !== this.activeTurnId) return;
    // A transcript landing on a turn that is being stopped starts nothing.
    if (turnId === this.cancellingTurnId) return;
    void this.dispatchTranslation(turnId, this.ctx.repairTranscript(finalText, this.turnLangs())).catch((e) => {
      this.failTurn(turnId, `Pipeline error: ${errorMessage(e)}`);
    });
  }

  private async dispatchTranslation(turnId: string, finalText: string): Promise<void> {
    const begun = this.currentArgs;
    const cfg = this.ctx.config;
    if (!begun || !cfg) return;

    const store = this.ctx.store.getState();
    const trimmed = finalText.trim();
    const args = this.withSpokenLanguage(begun, trimmed);
    if (trimmed.length === 0) {
      // "Did it hear me?" must never be left open: an empty transcript gets
      // a quiet speaker-side notice instead of vanishing without a trace.
      store.endTurn(turnId, { sourceText: '', translatedText: '', stage: 'done' });
      this.ctx.notify('didntCatch', args.speakerId, 'ptt');
      this.completeTurn(turnId);
      return;
    }

    // A transcript in the wrong writing system is not a bad guess at what was
    // said — it is evidence the transcriber heard something that was not the
    // sentence. Speaking it anyway costs more than staying quiet: the text
    // goes to the translator labelled as a language it is not, comes back as
    // whatever that produces, and is then read aloud to a listener who has no
    // way to tell a mistranscription from the speaker actually saying it.
    //
    // The speaker, on the other hand, is right there and holding the button.
    // "I didn't catch that" is both true and immediately actionable, which is
    // the whole reason this lands on the same path as an empty transcript
    // rather than inventing a failure of its own.
    if (!this.spokenLanguages(begun).some((lang) => writtenInScriptOf(trimmed, primarySubtag(lang)))) {
      log.warn(
        `[orch] transcript is not written in ${args.sourceLang} — dropping it ` +
        `rather than translating it (chars=${trimmed.length})`,
      );
      store.endTurn(turnId, { sourceText: '', translatedText: '', stage: 'done' });
      this.ctx.notify('didntCatch', args.speakerId, 'ptt');
      this.completeTurn(turnId);
      return;
    }

    store.updateTurn(turnId, {
      sourceText: trimmed,
      sourceLang: args.sourceLang,
      stage: 'translating',
    });
    this.state = 'translating';

    const abort = new AbortController();
    this.translationAbort = abort;

    const listenerId: PersonId = args.speakerId === 'person_a' ? 'person_b' : 'person_a';
    let translationFailed = false;
    let lastDeltaWriteAt = 0;

    await this.ctx.deps.translator.translateStream({
      signal: abort.signal,
      apiKey: cfg.apiKey,
      sourceText: trimmed,
      sourceLang: args.sourceLang,
      targetLang: args.targetLang,
      model: cfg.translationModel,
      context: this.ctx.translationContext(
        args.speakerId === 'person_b'
          ? this.spokenLanguages(begun).filter((lang) => lang !== args.sourceLang)
          : [],
      ),
      onFirstToken: () => {
        this.ctx.deps.tts.prewarm(args.targetLang);
      },
      // Stream text to the reader as it arrives — display never waits for a
      // sentence boundary (that's the unit for TTS, not for eyes).
      onDelta: (fullSoFar) => {
        if (turnId !== this.activeTurnId) return;
        const now = Date.now();
        if (now - lastDeltaWriteAt < DELTA_WRITE_THROTTLE_MS) return;
        lastDeltaWriteAt = now;
        store.updateTurn(turnId, { translatedText: fullSoFar.trim() });
      },
      onSentence: (sentence) => {
        if (turnId !== this.activeTurnId) return;
        if (this.state !== 'speaking') this.state = 'speaking';
        store.updateTurn(turnId, { stage: 'speaking' });
        this.ttsChunkPromises.push(
          this.ctx.deps.tts
            .speakChunk(sentence, args.targetLang, undefined, listenerId)
            .then((outcome) => {
              if (outcome === 'no-voice') this.ctx.noteNoVoice(args.targetLang, listenerId);
            })
            .catch((err) => { console.warn('[Orchestrator] TTS chunk error:', err); }),
        );
      },
      onDone: (fullText) => {
        if (turnId !== this.activeTurnId) return;
        store.updateTurn(turnId, { translatedText: fullText.trim() });
      },
      onError: (err) => {
        translationFailed = true;
        this.failTurn(turnId, err.message);
      },
    });

    if (translationFailed) return;
    if (turnId !== this.activeTurnId) return;

    await Promise.all(this.ttsChunkPromises);
    if (turnId !== this.activeTurnId) return;

    await new Promise<void>((r) => setTimeout(r, 250));
    if (turnId !== this.activeTurnId) return;

    store.endTurn(turnId, { stage: 'done' });
    this.completeTurn(turnId);
  }

  private failTurn(turnId: string, message: string): void {
    if (turnId !== this.activeTurnId) return;
    // The reader stopped this turn: what the aborted request says about it
    // is not a failure — `cancelTurn` ends it as 'done'.
    if (turnId === this.cancellingTurnId) return;
    // The raw message goes to the log; the store gets a NoticeKey, rendered
    // in its reader's language on the half of whoever can act on it: the
    // speaker when pressing again is the fix, the owner when it is the key,
    // the account or the phone (`routeNotice`). The turn itself stays in the
    // thread as an 'error' turn, sentence and all, and the store marks the
    // speaker's half.
    log.error(`[orch] turn failed: ${message}`);
    const store = this.ctx.store.getState();
    store.endTurn(turnId, { stage: 'error', errorMessage: message });
    const key = classifyError(message);
    const speakerId = this.currentArgs?.speakerId;
    if (key && speakerId) this.ctx.notify(key, speakerId, 'ptt');
    // A failed online request is the strongest offline signal we get —
    // re-probe now instead of waiting out the 30 s cadence.
    probeNetworkNow();
    try { this.translationAbort?.abort(); } catch { /* noop */ }
    try { this.ctx.deps.tts.stop(); } catch { /* noop */ }
    // Stop the mic so a subsequent enableHandsFree() can re-register the
    // dual-path callback. Without this, a Voxtral mid-turn error (onError path)
    // leaves streaming=true and the next startStreaming() is a no-op.
    void this.ctx.deps.audioCapture.stopStreaming().catch(() => {});
    this.completeTurn(turnId);
  }

  private completeTurn(turnId: string): void {
    if (turnId !== this.activeTurnId) return;
    this.state = 'idle';
    this.activeTurnId = null;
    this.currentArgs = null;
    this.ttsChunkPromises = [];
    this.translationAbort = null;
    const resolve = this.resolveTurnCompletion;
    this.resolveTurnCompletion = null;
    this.turnCompletionPromise = null;
    resolve?.();
  }
}
