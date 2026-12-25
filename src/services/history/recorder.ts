// Keeps finished turns. Watches the conversation store, so push-to-talk and
// hands-free need not know that anything is being saved.

import type { SavedTurn } from '../../app/savedConversation';
import type { Turn, useConversationStore } from '../../store/conversationStore';
import type { HistoryStore } from '../../store/historyStore';

function asSaved(turn: Turn): SavedTurn | null {
  const sourceText = turn.sourceText.trim();
  const translatedText = turn.translatedText.trim();
  if (turn.stage !== 'done' || sourceText === '' || translatedText === '') return null;
  return {
    id: turn.id,
    speakerId: turn.speakerId,
    sourceLang: turn.sourceLang,
    targetLang: turn.targetLang,
    sourceText,
    translatedText,
    at: turn.startedAt,
  };
}

/** Start recording; returns the way to stop. */
export function recordConversations(
  conversation: typeof useConversationStore,
  history: HistoryStore,
  enabled: () => boolean,
): () => void {
  // By identity of the finished turn: the store copies a turn only when it
  // changes, and a finished one no longer does.
  const settled = new Set<string>();
  return conversation.subscribe((state, previous) => {
    if (state.turns === previous.turns) return;
    if (state.turns.length === 0) {
      settled.clear();
      history.getState().closeCurrent();
      return;
    }
    for (const turn of state.turns) {
      if ((turn.stage !== 'done' && turn.stage !== 'error') || settled.has(turn.id)) continue;
      settled.add(turn.id);
      const saved = enabled() ? asSaved(turn) : null;
      if (saved !== null) history.getState().record(saved);
    }
  });
}
