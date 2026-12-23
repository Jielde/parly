// Who is told what (design audit: "problems only the phone's owner can fix
// are shown to the guest").
//
// A notice used to land on the half of whoever was speaking, whatever it
// said. That is right for "I didn't catch that" and wrong for "the key
// stopped working, open Settings": the guest across the table does not own
// the phone, has no Settings link on their half, and was being handed a
// chore in a language the owner cannot read. So the question asked here is
// not "who spoke?" but "who can act?".
//
// Pure: a key, a speaker and a mode go in, and what each half should show
// comes out. The orchestrator posts the result; `conversationStore` decides
// how long each notice lives.

import type { PersonId } from '../../app/types';
import type { NoticeAction, NoticeKey, SpeakerNotice } from '../../store/conversationStore';

/** The phone's owner reads the bottom half; the guest reads the rotated one. */
export const OWNER_ID: PersonId = 'person_a';
export const GUEST_ID: PersonId = 'person_b';

export type NoticeMode = 'ptt' | 'hf';

export interface RoutedNotice {
  readonly to: PersonId;
  readonly notice: SpeakerNotice;
}

/** What the owner can do about each problem that is theirs alone. A key with
 *  no entry here is one the speaker — either of them — can deal with. */
const OWNER_ONLY: ReadonlyMap<NoticeKey, NoticeAction | null> = new Map<
  NoticeKey,
  NoticeAction | null
>([
  ['keyInvalid', 'parlySettings'],
  ['noApiAccess', 'parlySettings'],
  // Nothing to open: the fix is to wait. Still the owner's — it is their
  // account's quota, and "too many requests" means nothing to a guest.
  ['rateLimit', null],
  ['micPermission', 'phoneSettings'],
  ['noVoiceOwner', 'ttsSettings'],
]);

/** The retry sentences say "press and hold"; in hands-free nobody does. */
const HANDS_FREE_WORDING: ReadonlyMap<NoticeKey, NoticeKey> = new Map<NoticeKey, NoticeKey>([
  ['connectionDropped', 'connectionDroppedHf'],
  ['generic', 'genericHf'],
  ['didntCatch', 'didntCatchHf'],
]);

/** Guidance rather than failure: rendered in the quieter tone. */
const INFO: ReadonlySet<NoticeKey> = new Set<NoticeKey>([
  'didntCatch',
  'didntCatchHf',
  'micPermission',
  'noVoice',
  'noVoiceOwner',
  'offline',
  'ownerAttention',
  'hfPaused',
]);

export function isOwnerOnly(key: NoticeKey): boolean {
  return OWNER_ONLY.has(key);
}

function build(key: NoticeKey, action?: NoticeAction | null): SpeakerNotice {
  const kind = INFO.has(key) ? 'info' : 'error';
  return action ? { key, kind, action } : { key, kind };
}

/**
 * What each half should show for `key`.
 *
 * `speakerId` is whoever was speaking when it happened, or null when nobody
 * was — the hands-free control belongs to neither of them.
 *
 *  - A problem only the owner can fix goes to the owner's half as the full,
 *    actionable sentence. The guest is told only when they are left waiting
 *    (they spoke, or nobody did): a short neutral line that the phone needs
 *    its owner — never an instruction.
 *  - Anything else goes to the speaker, in the wording of the mode they are
 *    in, or to both halves when there is no speaker.
 */
export function routeNotice(
  key: NoticeKey,
  speakerId: PersonId | null,
  mode: NoticeMode,
): readonly RoutedNotice[] {
  if (OWNER_ONLY.has(key)) {
    const owner: RoutedNotice = { to: OWNER_ID, notice: build(key, OWNER_ONLY.get(key)) };
    return speakerId === OWNER_ID
      ? [owner]
      : [owner, { to: GUEST_ID, notice: build('ownerAttention') }];
  }
  const worded = mode === 'hf' ? HANDS_FREE_WORDING.get(key) ?? key : key;
  const notice = build(worded);
  return speakerId === null
    ? [{ to: OWNER_ID, notice }, { to: GUEST_ID, notice }]
    : [{ to: speakerId, notice }];
}

/**
 * The phone has no voice for `targetLang`, so `listenerId` is reading a
 * translation nobody speaks. The owner is always told, with the next step —
 * installing a voice is theirs to do, and from their side the phone merely
 * seems to have gone quiet. A guest who is the listener gets the short "text
 * only" line: they are the one wondering where the audio went.
 */
export function routeNoVoice(targetLang: string, listenerId: PersonId): readonly RoutedNotice[] {
  const owner: RoutedNotice = {
    to: OWNER_ID,
    notice: { ...build('noVoiceOwner', OWNER_ONLY.get('noVoiceOwner')), lang: targetLang },
  };
  return listenerId === OWNER_ID
    ? [owner]
    : [owner, { to: GUEST_ID, notice: { ...build('noVoice'), lang: targetLang } }];
}

/**
 * What both halves show when hands-free could not start or switched itself
 * off, given the notice key of whatever caused it (null: no cause worth
 * naming). Always something, on both halves — the mode changing under two
 * people who are not touching the phone is the one event that may never be
 * silent.
 */
export function routeHandsFreeStopped(cause: NoticeKey | null): readonly RoutedNotice[] {
  if (cause !== null && OWNER_ONLY.has(cause)) return routeNotice(cause, null, 'ptt');
  // The mode is push-to-talk again by the time this is read, so the plain
  // "press and hold to try again" sentence is the right one for a failure
  // that was not the connection.
  return routeNotice(cause === 'generic' ? 'generic' : 'hfStopped', null, 'ptt');
}

/** The two stores `clearOfflineNoticeOnReconnect` joins, as much of each as
 *  it uses. */
interface NetworkSource {
  subscribe(
    listener: (next: { readonly state: string }, previous: { readonly state: string }) => void,
  ): () => void;
}
interface NoticeBoard {
  getState(): { clearNotices(keys?: readonly NoticeKey[]): void };
}

/**
 * "No connection" stops being true the moment the connection is back, and
 * nothing else would take it down sooner than its own clock. Returns the
 * unsubscribe.
 */
export function clearOfflineNoticeOnReconnect(
  network: NetworkSource,
  conversation: NoticeBoard,
): () => void {
  return network.subscribe((next, previous) => {
    if (next.state === 'online' && previous.state !== 'online') {
      conversation.getState().clearNotices(['offline']);
    }
  });
}
