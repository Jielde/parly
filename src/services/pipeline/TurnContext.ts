// What both turn-taking modes share: the collaborators, the configuration, and
// the few things that must not drift apart between push-to-talk and hands-free
// — how a session is opened, how names are repaired, how a notice is routed.

import { useConversationStore } from '../../store/conversationStore';
import type { NoticeKey } from '../../store/conversationStore';
import type { PersonId } from '../../app/types';
import { secondGuestLanguage } from '../../app/guestLanguage';
import { commonNamesFor } from '../../app/names';
import { SpeechAgc } from '../audio/SpeechAgc';
import { decodePcm16, encodePcm16 } from '../audio/pcm';
import { log } from '../log/logStore';
import { DEFAULT_VOXTRAL_REALTIME_MODEL } from '../stt/VoxtralRealtimeClient';
import { buildNameIndex, repairNames, type NameIndex } from '../stt/nameRepair';
import type { OrchestratorConfig, OrchestratorDeps, VoxtralStartOptions } from './contracts';
import { routeNotice, routeNoVoice, type NoticeMode, type RoutedNotice } from './notices';

const DEFAULT_STT_MODEL = DEFAULT_VOXTRAL_REALTIME_MODEL;

/** Exchanges handed to the translator as context. Enough to resolve what the
 *  new sentence refers to; not so many that prefill grows for nothing. */
const HISTORY_TURNS_AS_CONTEXT = 3;

/** How long before a "no voice installed" notice may be shown again for the
 *  same language. Once per process was once per several days on a phone that
 *  keeps the app alive — long after the owner has forgotten the reason for
 *  the silence. */
const NO_VOICE_REMIND_MS = 10 * 60_000;

/** How long the language the guest last used says which one to answer in.
 *  Past that it is likely somebody else standing there. */
const REPLY_LANGUAGE_MEMORY_MS = 10 * 60_000;

/** Min interval between store writes driven by translation deltas. Deltas can
 *  arrive faster than the UI can usefully paint; one write per ~80 ms keeps
 *  text visibly streaming without hammering every subscriber. */
export const DELTA_WRITE_THROTTLE_MS = 80;

/** Base wait for a transcript final after flush/end. */
const FINAL_BASE_TIMEOUT_MS = 3_000;

/** Extra final-wait per ms of captured speech (¼×), and its cap. A fixed
 *  3 s was tuned for one-liners; a 40 s monologue has a longer transcription
 *  tail and deserves a longer leash before the salvage path kicks in. */
const FINAL_TIMEOUT_SLOPE = 0.25;

const FINAL_EXTRA_TIMEOUT_CAP_MS = 7_000;

/** Final-transcript timeout scaled by how long the person actually spoke. */
export function finalTimeoutFor(speechMs: number): number {
  return (
    FINAL_BASE_TIMEOUT_MS +
    Math.min(FINAL_EXTRA_TIMEOUT_CAP_MS, Math.round(speechMs * FINAL_TIMEOUT_SLOPE))
  );
}

/** Tiny non-cryptographic ID generator. */
export function newTurnId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** BCP-47 primary subtag — "es-MX" → "es", "EN" → "en". */
export function primarySubtag(lang: string): string {
  const idx = lang.indexOf('-');
  return (idx === -1 ? lang : lang.slice(0, idx)).toLowerCase();
}

export class TurnContext {
  config: OrchestratorConfig | null = null;
  /** Level normalisation in front of the transcriber only — see SpeechAgc. */
  readonly agc = new SpeechAgc();
  /** Name index, rebuilt only when the glossary or the pair changes. */
  private nameIndex: NameIndex | null = null;
  private nameIndexKey = '';
  /** When the "no voice installed" notice was last shown for each target
   *  language — once per conversation is enough, see NO_VOICE_REMIND_MS. */
  private voiceNoticeShownAt = new Map<string, number>();
  /** The distinct names put right in the transcript since the turn began —
   *  counted in the telemetry line, never written out: the diagnostics log is
   *  kept on disk and shared. */
  private readonly repairsThisTurn = new Set<string>();
  /** The conversation store, resolved once. The `deps` override exists for
   *  tests; asking for it at all 18 call sites only spread the question out. */
  readonly store: typeof useConversationStore;

  constructor(readonly deps: OrchestratorDeps) {
    this.store = deps.conversationStore ?? useConversationStore;
  }

  /** A new turn or utterance: count its name repairs from zero. */
  resetRepairs(): void {
    this.repairsThisTurn.clear();
  }

  get repairCount(): number {
    return this.repairsThisTurn.size;
  }

  /** A conversation is starting: a missing voice is worth saying again. */
  forgetVoiceNotices(): void {
    this.voiceNoticeShownAt.clear();
  }

  /** Every language the guest may speak, the one they chose first. */
  guestLanguages(ownerLang: string, guestLang: string): readonly string[] {
    const second = secondGuestLanguage(this.config?.guestSecondLanguage, ownerLang, guestLang);
    return second === null ? [guestLang] : [guestLang, second];
  }

  /**
   * The language to answer the guest in: the one they spoke last, or the one
   * chosen for them until they have spoken. Read from the conversation itself,
   * so clearing it forgets this too.
   */
  replyLanguage(ownerLang: string, guestLang: string): string {
    const known = this.guestLanguages(ownerLang, guestLang);
    if (known.length === 1) return guestLang;
    const since = Date.now() - REPLY_LANGUAGE_MEMORY_MS;
    const last = this.store
      .getState()
      .turns.filter((t) => t.speakerId === 'person_b' && t.stage === 'done' && t.sourceText !== '')
      .at(-1);
    if (last === undefined || last.startedAt < since) return guestLang;
    return known.find((lang) => lang === last.sourceLang) ?? guestLang;
  }

  /** Put routed notices on the halves they were routed to. */
  post(routed: readonly RoutedNotice[]): void {
    const store = this.store.getState();
    for (const { to, notice } of routed) store.setNotice(to, notice);
  }

  /** Tell whoever can act on `key` — see `routeNotice`. */
  notify(key: NoticeKey, speakerId: PersonId | null, mode: NoticeMode): void {
    this.post(routeNotice(key, speakerId, mode));
  }

  /**
   * What every transcription session opens with, in one place so the three
   * that open one (a push-to-talk turn, hands-free, its reconnect) cannot
   * drift apart.
   *
   * `languages` is whatever is known about who can be speaking. The client
   * decides what the model generation can actually be told and falls back to
   * a session with no hints if the server refuses them, so a wrong guess here
   * costs a round trip and never the turn.
   */
  sttOptions(
    cfg: OrchestratorConfig,
    languages: readonly string[],
    sessionMode: boolean,
  ): VoxtralStartOptions {
    return {
      apiKey: cfg.apiKey,
      model: cfg.sttModel ?? DEFAULT_STT_MODEL,
      sessionMode,
      targetStreamingDelayMs: cfg.sttStreamingDelayMs,
      languages,
      contextBias: cfg.people,
    };
  }

  /**
   * Rewrite names to their glossary spelling. Cheap by construction (a
   * phonetic-key lookup per word), so it can sit on the delta path where every
   * reader of the transcript sees the same words — see Utterance's constructor.
   */
  repairTranscript(text: string, languages: readonly string[]): string {
    const people = this.config?.people ?? [];
    const langs = languages.map(primarySubtag);
    const key = `${people.join('|')}::${langs.join(',')}`;
    if (this.nameIndex === null || key !== this.nameIndexKey) {
      this.nameIndex = buildNameIndex(people, commonNamesFor(langs));
      this.nameIndexKey = key;
    }
    const result = repairNames(text, this.nameIndex, langs);
    for (const r of result.repairs) this.repairsThisTurn.add(`${r.from}→${r.to}`);
    return result.text;
  }

  /**
   * What the translator gets besides the sentence: who is in the room, and
   * what has already been said.
   *
   * The history is what makes "pragmatic" possible rather than reckless. An
   * interpreter asked to repair an obvious recognition error needs something
   * to judge "obvious" against, and the previous exchange is that something —
   * without it, the instruction to interpret rather than transcribe is an
   * invitation to invent. Read at send time, so it never includes the turn
   * being translated.
   *
   * `alsoSpoken`: the speaker's languages besides the one the turn is
   * labelled with.
   */
  translationContext(alsoSpoken: readonly string[] = []): {
    names?: readonly string[];
    history?: readonly { source: string; translation: string }[];
    alsoSpoken?: readonly string[];
  } | undefined {
    const names = this.config?.people ?? [];
    const history = this.store
      .getState()
      .turns.filter((t) => t.sourceText.length > 0 && t.translatedText.length > 0)
      .slice(-HISTORY_TURNS_AS_CONTEXT)
      .map((t) => ({ source: t.sourceText, translation: t.translatedText }));
    if (names.length === 0 && history.length === 0 && alsoSpoken.length === 0) return undefined;
    return { names, history, alsoSpoken };
  }

  /** Level one push-to-talk chunk. Same normalisation as hands-free, minus the
   *  echo gate — a held button never overlaps playback. */
  level(base64Pcm: string): string {
    const pcm = decodePcm16(base64Pcm);
    const levelled = this.agc.process(pcm);
    return levelled === pcm ? base64Pcm : encodePcm16(levelled);
  }

  /** "No voice installed" notice: the owner is told what to install, the
   *  listener why there is no audio — see `routeNoVoice`. Once per language
   *  per conversation, not once per chunk. */
  noteNoVoice(targetLang: string, listenerId: PersonId): void {
    const base = primarySubtag(targetLang);
    const shownAt = this.voiceNoticeShownAt.get(base);
    const now = Date.now();
    if (shownAt !== undefined && now - shownAt < NO_VOICE_REMIND_MS) return;
    this.voiceNoticeShownAt.set(base, now);
    log.warn(`[orch] no TTS voice for ${targetLang} — text only`);
    this.post(routeNoVoice(targetLang, listenerId));
  }
}
