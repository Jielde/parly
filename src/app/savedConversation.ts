// A conversation as it is kept on the phone: what was said, both ways, and the
// summary the owner asked for. Pure data and rules; the files are in
// services/history.

import { isJsonObject, isNumber, isString, type JsonValue } from './json';
import type { PersonId } from './types';

export interface SavedTurn {
  readonly id: string;
  readonly speakerId: PersonId;
  readonly sourceLang: string;
  readonly targetLang: string;
  readonly sourceText: string;
  readonly translatedText: string;
  readonly at: number;
  /** Which voice it was, counted from 1, in a conversation the owner followed
   *  (screens/FollowScreen) instead of taking part in. */
  readonly voice?: number;
}

export interface ConversationSummary {
  readonly title: string;
  /** What was settled, or what was talked about. */
  readonly points: readonly string[];
  /** What the owner still has to do. Often empty. */
  readonly todo: readonly string[];
  /** How many turns it covers: fewer than there are now means it is stale. */
  readonly turnCount: number;
}

export interface SavedConversation {
  readonly id: string;
  readonly startedAt: number;
  /** Never empty: a conversation is created by its first turn. */
  readonly turns: readonly SavedTurn[];
  readonly summary: ConversationSummary | null;
}

/** A silence longer than this and the next sentence opens a new conversation:
 *  the hotel desk, then the taxi. */
export const CONVERSATION_GAP_MS = 15 * 60_000;

/** Below this there is nothing to sum up that is not quicker to read. */
export const MIN_TURNS_TO_SUMMARIZE = 4;

export function lastTurnAt(conversation: SavedConversation): number {
  return conversation.turns.at(-1)?.at ?? conversation.startedAt;
}

export function continues(conversation: SavedConversation, turn: SavedTurn): boolean {
  return turn.at - lastTurnAt(conversation) <= CONVERSATION_GAP_MS;
}

/** The language the phone's owner spoke, read off the turns themselves: the
 *  setting may have changed since. */
export function ownerLanguageOf(conversation: SavedConversation): string {
  const turn = conversation.turns[0];
  return turn.speakerId === 'person_a' ? turn.sourceLang : turn.targetLang;
}

/** The languages the other person used, first heard first. */
export function guestLanguagesOf(conversation: SavedConversation): readonly string[] {
  const owner = ownerLanguageOf(conversation);
  const heard = new Set(
    conversation.turns.map((t) => (t.speakerId === 'person_b' ? t.sourceLang : t.targetLang)),
  );
  // In a followed conversation somebody may have spoken the owner's language.
  if (heard.size > 1) heard.delete(owner);
  return [...heard];
}

/** What the owner reads of a turn: their own words, or the translation. */
export function ownerTextOf(turn: SavedTurn): string {
  return turn.speakerId === 'person_a' ? turn.sourceText : turn.translatedText;
}

export function guestTextOf(turn: SavedTurn): string {
  return turn.speakerId === 'person_a' ? turn.translatedText : turn.sourceText;
}

/** The whole conversation as text, for the share sheet. */
export function asPlainText(conversation: SavedConversation, heading: string): string {
  const { summary } = conversation;
  const summed =
    summary === null
      ? []
      : [
          summary.title,
          ...summary.points.map((p) => `• ${p}`),
          ...summary.todo.map((p) => `☐ ${p}`),
          '',
        ];
  const said = conversation.turns.map(
    (t) => {
      const who = t.voice === undefined ? (t.speakerId === 'person_a' ? '→' : '←') : `(${t.voice})`;
      const read = ownerTextOf(t);
      const original = guestTextOf(t);
      return original === read ? `${who} ${read}` : `${who} ${read}\n   ${original}`;
    },
  );
  return [heading, '', ...summed, ...said].join('\n');
}

function decodeTurn(raw: JsonValue): SavedTurn | null {
  if (!isJsonObject(raw)) return null;
  const { id, speakerId, sourceLang, targetLang, sourceText, translatedText, at, voice } = raw;
  if (speakerId !== 'person_a' && speakerId !== 'person_b') return null;
  if (!isString(id) || !isString(sourceLang) || !isString(targetLang)) return null;
  if (!isString(sourceText) || !isString(translatedText) || !isNumber(at)) return null;
  const turn: SavedTurn = { id, speakerId, sourceLang, targetLang, sourceText, translatedText, at };
  return isNumber(voice) ? { ...turn, voice } : turn;
}

const texts = (raw: JsonValue | undefined): readonly string[] =>
  Array.isArray(raw)
    ? raw.filter(isString).map((s) => s.trim()).filter((s) => s !== '')
    : [];

/** A summary from the model or from disk, or null when it says nothing. */
export function decodeSummary(raw: JsonValue | undefined, turnCount: number): ConversationSummary | null {
  if (!isJsonObject(raw)) return null;
  const title = isString(raw.title) ? raw.title.trim() : '';
  const points = texts(raw.points);
  if (title === '' || points.length === 0) return null;
  return {
    title,
    points,
    todo: texts(raw.todo),
    turnCount: isNumber(raw.turnCount) ? raw.turnCount : turnCount,
  };
}

/** A conversation file, or null when it cannot be read as one. */
export function decodeSavedConversation(raw: JsonValue | undefined): SavedConversation | null {
  if (!isJsonObject(raw)) return null;
  const { id, startedAt, turns } = raw;
  if (!isString(id) || !isNumber(startedAt) || !Array.isArray(turns)) return null;
  const read = turns.map(decodeTurn).filter((t) => t !== null);
  if (read.length === 0) return null;
  return { id, startedAt, turns: read, summary: decodeSummary(raw.summary, read.length) };
}
