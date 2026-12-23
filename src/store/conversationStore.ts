import { create } from 'zustand';
import type { PersonId } from '../app/types';

export type TurnStage =
  | 'recording'      // capturing audio
  | 'transcribing'   // STT in progress, partials arriving
  | 'translating'    // translation streaming
  | 'speaking'       // TTS playing
  | 'done'
  | 'error';

export interface Turn {
  readonly id: string;
  readonly speakerId: PersonId;
  readonly sourceLang: string;
  readonly targetLang: string;
  readonly sourceText: string;       // updated live during STT
  readonly translatedText: string;   // updated live during translation
  readonly stage: TurnStage;
  readonly errorMessage?: string;
  /** True when the turn failed after part of its translation had streamed:
   *  `translatedText` is then a beginning, not a sentence, and must not be
   *  shown as if it were whole. Never set on a turn the reader stopped. */
  readonly translationIncomplete?: boolean;
  readonly startedAt: number;
}

/**
 * Whose turn just failed. A failed turn stays in `turns` with stage 'error'
 * for good — the speaker needs to see what to repeat — so the stage cannot
 * also be what lights the error mark beside a disc: it would never go out,
 * and it used to light beside the LISTENER's disc. This is the mark: it
 * names the speaker (the only half it may be drawn on), and it clears itself
 * when the next turn starts or after `ERROR_MARK_TTL_MS`.
 */
export interface ErrorMark {
  readonly speakerId: PersonId;
  readonly turnId: string;
}

/**
 * Live "breath" of the hands-free seam wave. Mirrors the HF state machine:
 * `capturing → 'listening'`, `speaking → 'speaking'`, everything else → 'idle'.
 * Drives `SeamControl`'s wave; it does NOT imply which speaker is talking.
 */
export type HfActivity = 'idle' | 'listening' | 'speaking';

/**
 * Live partial transcript while a hands-free utterance is still being
 * captured. `side` is the classifier's best guess at who is talking (from
 * the transcript's own language) — null until there is enough text to call
 * it. Cleared the moment the utterance is flushed and routed into a real
 * turn. Without this, a long hands-free monologue shows a dead screen for
 * its entire duration.
 */
export interface HfLivePartial {
  readonly side: PersonId | null;
  readonly text: string;
}

/**
 * Keys for the per-speaker notice pane. The store carries a KEY, not a
 * sentence: each half renders the notice in its reader's language
 * (`i18n/strings.ts`), because the two people at the table do not share one.
 * Raw service errors stay in the log buffer only.
 */
export type NoticeKey =
  | 'connectionDropped'
  | 'keyInvalid'
  | 'rateLimit'
  | 'generic'
  | 'didntCatch'
  | 'micPermission'
  | 'noVoice'
  | 'offline'
  // The key is fine; the account behind it has no API access or no credit.
  | 'noApiAccess'
  // Hands-free wording of the three retry sentences: nobody is holding
  // anything, and touching a disc would switch the mode off.
  | 'connectionDroppedHf'
  | 'genericHf'
  | 'didntCatchHf'
  // The owner's version of `noVoice`, with the next step.
  | 'noVoiceOwner'
  // For the guest, when the problem is one only the phone's owner can fix.
  | 'ownerAttention'
  // Hands-free switched itself off / is waiting for the network.
  | 'hfStopped'
  | 'hfPaused';

/**
 * Something the reader can do about a notice, for the UI to offer beside the
 * sentence. Only ever set on the owner's half.
 *  - 'parlySettings' — the app's own Settings screen (key, billing).
 *  - 'phoneSettings' — the system page for this app (microphone permission).
 *  - 'ttsSettings'   — Android's text-to-speech settings (install a voice).
 */
export type NoticeAction = 'parlySettings' | 'phoneSettings' | 'ttsSettings';

export interface SpeakerNotice {
  readonly key: NoticeKey;
  /** 'error' renders in the error tint; 'info' is a quieter guidance tone. */
  readonly kind: 'error' | 'info';
  /** Language code for notices that reference one (noVoice, noVoiceOwner). */
  readonly lang?: string;
  readonly action?: NoticeAction;
}

/** How long a transient notice, and the error mark, stay up by themselves. */
export const NOTICE_TTL_MS = 8_000;
export const ERROR_MARK_TTL_MS = NOTICE_TTL_MS;

/** Notices that say what just happened and ask for nothing but another try.
 *  The rest describe a state that is still true until somebody acts on it. */
const TRANSIENT_NOTICES: ReadonlySet<NoticeKey> = new Set<NoticeKey>([
  'connectionDropped',
  'connectionDroppedHf',
  'generic',
  'genericHf',
  'didntCatch',
  'didntCatchHf',
  'rateLimit',
  'offline',
  'ownerAttention',
]);

/**
 * How long a notice stays before clearing itself, or null when it stays
 * until something changes: the next turn from either person (`startTurn`),
 * or whoever raised it taking it down (`clearNotices`).
 */
export function noticeTtlMs(key: NoticeKey): number | null {
  return TRANSIENT_NOTICES.has(key) ? NOTICE_TTL_MS : null;
}

/** Keep the history bounded: `updateTurn` maps the whole array on every STT
 *  partial (several per second during capture), so an unbounded array turns a
 *  long session into per-frame O(n) work exactly when the frame budget is
 *  tightest. 50 turns is far more scroll-back than either reader uses. */
const MAX_TURNS = 50;

interface ConversationState {
  readonly turns: readonly Turn[];
  readonly activeTurnId: string | null;
  /** 'ptt' = push-to-talk (default); 'hf' = hands-free continuous mode. */
  readonly mode: 'ptt' | 'hf';
  /** Which speaker is currently the source of an HF turn being routed. */
  readonly hfActiveSpeaker: PersonId | null;
  /** Flashes briefly when an utterance was not routable (lang ∉ pair). */
  readonly hfUnroutedSpeaker: PersonId | null;
  /** What the hands-free control is doing right now — drives the seam wave. */
  readonly hfActivity: HfActivity;
  /** Streaming transcript of the hands-free utterance being captured. */
  readonly hfLive: HfLivePartial | null;
  /** Per-speaker notice shown on that speaker's own half, in their language. */
  readonly notices: { readonly [K in PersonId]: SpeakerNotice | null };
  /** The half whose turn just failed — see `ErrorMark`. */
  readonly errorMark: ErrorMark | null;
}

interface ConversationActions {
  startTurn: (turn: Turn) => void;
  updateTurn: (id: string, patch: Partial<Turn>) => void;
  endTurn: (id: string, finalPatch?: Partial<Turn>) => void;
  clear: () => void;
  setMode: (mode: 'ptt' | 'hf') => void;
  setHfActiveSpeaker: (id: PersonId | null) => void;
  setHfUnroutedSpeaker: (id: PersonId | null) => void;
  setHfActivity: (activity: HfActivity) => void;
  setHfLive: (live: HfLivePartial | null) => void;
  /** Show `notice` on one half. Transient ones (`noticeTtlMs`) take
   *  themselves down; every notice goes when the next turn starts. */
  setNotice: (speaker: PersonId, notice: SpeakerNotice | null) => void;
  /** Take down, on both halves, the notices whose key is in `keys` — or all
   *  of them when no list is given. */
  clearNotices: (keys?: readonly NoticeKey[]) => void;
}

const emptyNotices = { person_a: null, person_b: null } as const;

type Timer = ReturnType<typeof setTimeout>;

/** The pending self-clear for each half's notice and for the error mark.
 *  Module state, like the store itself: there is one conversation. */
const expiry: { person_a: Timer | null; person_b: Timer | null; errorMark: Timer | null } = {
  person_a: null,
  person_b: null,
  errorMark: null,
};

function cancelExpiry(slot: keyof typeof expiry): void {
  const timer = expiry[slot];
  if (timer !== null) clearTimeout(timer);
  expiry[slot] = null;
}

export const useConversationStore = create<ConversationState & ConversationActions>((set, get) => ({
  turns: [],
  activeTurnId: null,
  mode: 'ptt',
  hfActiveSpeaker: null,
  hfUnroutedSpeaker: null,
  hfActivity: 'idle',
  hfLive: null,
  notices: emptyNotices,
  errorMark: null,

  startTurn: turn => {
    // A new turn from either person is the conversation moving on: whatever
    // the last notice said, it is no longer the newest thing in the thread,
    // and a notice that is still true will be raised again by this turn.
    cancelExpiry('person_a');
    cancelExpiry('person_b');
    cancelExpiry('errorMark');
    set(state => ({
      turns:
        state.turns.length >= MAX_TURNS
          ? [...state.turns.slice(state.turns.length - MAX_TURNS + 1), turn]
          : [...state.turns, turn],
      activeTurnId: turn.id,
      notices: emptyNotices,
      errorMark: null,
    }));
  },

  updateTurn: (id, patch) =>
    set(state => ({
      turns: state.turns.map(t => (t.id === id ? { ...t, ...patch } : t)),
    })),

  endTurn: (id, finalPatch = {}) => {
    const stage = finalPatch.stage ?? 'done';
    const failed = stage === 'error' ? get().turns.find(t => t.id === id) : undefined;
    set(state => ({
      turns: state.turns.map(t => {
        if (t.id !== id) return t;
        const ended = { ...t, ...finalPatch, stage };
        // The sentence the speaker said stays on the failed turn; a
        // translation that had started is kept too, flagged as cut short.
        return stage === 'error' && ended.translatedText.trim().length > 0
          ? { ...ended, translationIncomplete: true }
          : ended;
      }),
      activeTurnId: state.activeTurnId === id ? null : state.activeTurnId,
      errorMark: failed ? { speakerId: failed.speakerId, turnId: id } : state.errorMark,
    }));
    if (failed) {
      cancelExpiry('errorMark');
      expiry.errorMark = setTimeout(() => {
        expiry.errorMark = null;
        if (get().errorMark?.turnId === id) set({ errorMark: null });
      }, ERROR_MARK_TTL_MS);
    }
  },

  clear: () => {
    cancelExpiry('person_a');
    cancelExpiry('person_b');
    cancelExpiry('errorMark');
    set({ turns: [], activeTurnId: null, hfLive: null, notices: emptyNotices, errorMark: null });
  },

  setMode: mode => set({ mode }),

  setHfActiveSpeaker: id => set({ hfActiveSpeaker: id }),

  setHfUnroutedSpeaker: id => set({ hfUnroutedSpeaker: id }),

  setHfActivity: activity => set({ hfActivity: activity }),

  setHfLive: hfLive => set({ hfLive }),

  setNotice: (speaker, notice) => {
    cancelExpiry(speaker);
    set(state => ({ notices: { ...state.notices, [speaker]: notice } }));
    const ttl = notice ? noticeTtlMs(notice.key) : null;
    if (notice && ttl !== null) {
      expiry[speaker] = setTimeout(() => {
        expiry[speaker] = null;
        // Only this notice: a newer one on the same half has its own clock.
        if (get().notices[speaker] === notice) {
          set(state => ({ notices: { ...state.notices, [speaker]: null } }));
        }
      }, ttl);
    }
  },

  clearNotices: keys => {
    const { notices } = get();
    const goes = (n: SpeakerNotice | null): boolean =>
      n !== null && (keys === undefined || keys.includes(n.key));
    if (goes(notices.person_a)) get().setNotice('person_a', null);
    if (goes(notices.person_b)) get().setNotice('person_b', null);
  },
}));
