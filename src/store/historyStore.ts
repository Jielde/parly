// The saved conversations, newest first, and the one being added to.

import { create } from 'zustand';
import { errorMessage } from '../app/errors';
import {
  continues,
  lastTurnAt,
  type ConversationSummary,
  type SavedConversation,
  type SavedTurn,
} from '../app/savedConversation';
import { conversationFiles, type ConversationFiles } from '../services/history/conversationFiles';
import { log } from '../services/log/logStore';

interface HistoryState {
  readonly conversations: readonly SavedConversation[];
  readonly loaded: boolean;
}

interface HistoryActions {
  load: () => Promise<void>;
  /** Add a finished turn to the conversation it belongs to, or open one. */
  record: (turn: SavedTurn) => void;
  /** The next turn opens a new conversation, however soon it comes. */
  closeCurrent: () => void;
  setSummary: (id: string, summary: ConversationSummary) => void;
  /** Resolves to whether they are really gone from the phone. */
  remove: (ids: readonly string[]) => Promise<boolean>;
}

const newestFirst = (a: SavedConversation, b: SavedConversation) => lastTurnAt(b) - lastTurnAt(a);

export function createHistoryStore(files: ConversationFiles) {
  // Turns finished before the files were read, kept until the list is there.
  let waiting: SavedTurn[] = [];
  let closedId: string | null = null;
  let loading: Promise<void> | null = null;

  return create<HistoryState & HistoryActions>((set, get) => {
    const put = (conversation: SavedConversation): void => {
      set((state) => ({
        conversations: [
          conversation,
          ...state.conversations.filter((c) => c.id !== conversation.id),
        ].sort(newestFirst),
      }));
      void files.save(conversation);
    };

    return {
      conversations: [],
      loaded: false,

      load: () => {
        loading ??= files
          .loadAll()
          .catch((cause: unknown) => {
            log.warn(`[history] could not read the saved conversations: ${errorMessage(cause)}`);
            return [];
          })
          .then((saved) => {
            set({ conversations: [...saved].sort(newestFirst), loaded: true });
            // The app starts with an empty screen, so with a new conversation.
            get().closeCurrent();
            const early = waiting;
            waiting = [];
            for (const turn of early) get().record(turn);
          });
        return loading;
      },

      record: (turn) => {
        if (!get().loaded) {
          waiting.push(turn);
          return;
        }
        const last = get().conversations.at(0);
        if (last !== undefined && last.id !== closedId && continues(last, turn)) {
          put({ ...last, turns: [...last.turns, turn] });
        } else {
          put({ id: turn.id, startedAt: turn.at, turns: [turn], summary: null });
        }
      },

      closeCurrent: () => {
        closedId = get().conversations.at(0)?.id ?? null;
      },

      setSummary: (id, summary) => {
        const conversation = get().conversations.find((c) => c.id === id);
        if (conversation !== undefined) put({ ...conversation, summary });
      },

      remove: async (ids) => {
        const results = await Promise.allSettled(ids.map((id) => files.remove(id)));
        const gone = ids.filter((_, i) => results[i].status === 'fulfilled');
        set((state) => ({
          conversations: state.conversations.filter((c) => !gone.includes(c.id)),
        }));
        return gone.length === ids.length;
      },
    };
  });
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;

export const useHistoryStore = createHistoryStore(conversationFiles);
