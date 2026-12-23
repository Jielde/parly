// What one reader's half shows of the conversation — pure, so it can be
// tested without a renderer.

import type { Turn, TurnStage } from '../../store/conversationStore';
import type { PersonId } from '../../app/types';

export interface FeedItem {
  readonly id: string;
  readonly kind: 'partner' | 'own';
  readonly text: string;
  /** Own sentence whose turn failed: it stays, so the speaker sees what to
   *  say again. */
  readonly failed?: boolean;
  /** Partner translation cut short by a failure: a beginning, not a sentence. */
  readonly incomplete?: boolean;
}

/**
 * The reader's feed: chronological, all in their language. Own turns join
 * once they are over — done or failed — (while active they are the live
 * bubble at its end); partner turns join the moment translated text starts
 * streaming.
 */
export function buildFeed(turns: readonly Turn[], readerId: PersonId): FeedItem[] {
  const items: FeedItem[] = [];
  for (const turn of turns) {
    if (turn.speakerId === readerId) {
      const text = turn.sourceText.trim();
      if (text.length === 0) continue;
      if (turn.stage === 'done') items.push({ id: turn.id, kind: 'own', text });
      else if (turn.stage === 'error') items.push({ id: turn.id, kind: 'own', text, failed: true });
    } else {
      const text = turn.translatedText.trim();
      if (text.length === 0) continue;
      items.push(
        turn.translationIncomplete === true
          ? { id: turn.id, kind: 'partner', text: `${text}…`, incomplete: true }
          : { id: turn.id, kind: 'partner', text },
      );
    }
  }
  return items;
}

/** Index of the message that gets the hero treatment: the newest partner
 *  translation — unless it was cut short, which is not worth the big type.
 *  -1 when there is none. */
export function heroIndex(feed: readonly FeedItem[]): number {
  for (let i = feed.length - 1; i >= 0; i--) {
    if (feed[i].kind === 'partner') return feed[i].incomplete === true ? -1 : i;
  }
  return -1;
}

function inFlight(stage: TurnStage | null): stage is TurnStage {
  return stage !== null && stage !== 'done' && stage !== 'error';
}

/**
 * The stage drawn beside a half's disc: this reader's own turn while it is in
 * flight, otherwise the partner's turn on its way to them. 'error' is shown
 * only where the store's error mark says so (`errorHere`) — on the half of
 * the person who spoke, and only for as long as the mark lasts.
 */
export function statusStage(
  ownStage: TurnStage | null,
  incomingStage: TurnStage | null,
  errorHere: boolean,
): TurnStage | null {
  if (inFlight(ownStage)) return ownStage;
  if (inFlight(incomingStage)) return incomingStage;
  return errorHere ? 'error' : null;
}

/** A tap on a disc right after a release is far more likely a speaker pressing
 *  again to go on than a wish to stop the translation: it is ignored. */
export const STOP_GUARD_MS = 500;

/** Whether a tap on a disc at `now` may stop the turn released at `releasedAt`. */
export function stopArmed(now: number, releasedAt: number): boolean {
  return now - releasedAt >= STOP_GUARD_MS;
}
