// A conversation the owner is following: other people talking, line by line.

import { create } from 'zustand';
import type { NoticeKey } from './conversationStore';
import type { VoiceState } from '../services/follow/EarphoneVoice';

export interface FollowLine {
  readonly id: number;
  /** Which voice, counted from 1. Null when the service does not say. */
  readonly voice: number | null;
  readonly sourceText: string;
  /** Null until there is one; equal to the source when it needed none. */
  readonly translatedText: string | null;
  readonly stage: 'hearing' | 'translating' | 'done' | 'error';
}

export type FollowStatus = 'off' | 'starting' | 'listening' | 'reconnecting';

interface FollowState {
  readonly status: FollowStatus;
  readonly lines: readonly FollowLine[];
  /** Why it stopped, or could not start. */
  readonly problem: NoticeKey | null;
  readonly voiceState: VoiceState;
  /** The owner's switch: read the translations into the earphone. */
  readonly readAloud: boolean;
}

/** The screen's memory; saved conversations keep everything. */
export const MAX_LINES = 500;

interface FollowActions {
  /** Add a line, or replace the one with its id. */
  put: (line: FollowLine) => void;
}

export const useFollowStore = create<FollowState & FollowActions>((set) => ({
  status: 'off',
  lines: [],
  problem: null,
  voiceState: 'no-earphone',
  readAloud: true,

  put: (line) =>
    set(({ lines }) => ({
      lines: lines.some((l) => l.id === line.id)
        ? lines.map((l) => (l.id === line.id ? line : l))
        : [...lines, line].slice(-MAX_LINES),
    })),
}));
