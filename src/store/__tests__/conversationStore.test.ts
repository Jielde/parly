import {
  ERROR_MARK_TTL_MS,
  NOTICE_TTL_MS,
  noticeTtlMs,
  useConversationStore,
  type Turn,
} from '../conversationStore';

function turn(id: string, speakerId: Turn['speakerId'], patch: Partial<Turn> = {}): Turn {
  return {
    id,
    speakerId,
    sourceLang: speakerId === 'person_a' ? 'fr' : 'ja',
    targetLang: speakerId === 'person_a' ? 'ja' : 'fr',
    sourceText: '',
    translatedText: '',
    stage: 'recording',
    startedAt: 0,
    ...patch,
  };
}

const store = () => useConversationStore.getState();

beforeEach(() => {
  jest.useFakeTimers();
  store().clear();
});

afterEach(() => {
  store().clear();
  jest.useRealTimers();
});

describe('how long a notice lives', () => {
  it('treats "try again" sentences as transient and standing problems as not', () => {
    expect(noticeTtlMs('didntCatch')).toBe(NOTICE_TTL_MS);
    expect(noticeTtlMs('didntCatchHf')).toBe(NOTICE_TTL_MS);
    expect(noticeTtlMs('connectionDropped')).toBe(NOTICE_TTL_MS);
    expect(noticeTtlMs('offline')).toBe(NOTICE_TTL_MS);
    expect(noticeTtlMs('ownerAttention')).toBe(NOTICE_TTL_MS);
    // Still true until somebody acts: these do not fade under the owner.
    expect(noticeTtlMs('micPermission')).toBeNull();
    expect(noticeTtlMs('noVoiceOwner')).toBeNull();
    expect(noticeTtlMs('keyInvalid')).toBeNull();
    expect(noticeTtlMs('noApiAccess')).toBeNull();
    expect(noticeTtlMs('hfPaused')).toBeNull();
    expect(noticeTtlMs('hfStopped')).toBeNull();
  });

  it('takes a transient notice down by itself', () => {
    store().setNotice('person_b', { key: 'didntCatch', kind: 'info' });
    jest.advanceTimersByTime(NOTICE_TTL_MS - 1);
    expect(store().notices.person_b).not.toBeNull();
    jest.advanceTimersByTime(1);
    expect(store().notices.person_b).toBeNull();
  });

  it('leaves a standing notice up', () => {
    store().setNotice('person_a', { key: 'micPermission', kind: 'info', action: 'phoneSettings' });
    jest.advanceTimersByTime(NOTICE_TTL_MS * 10);
    expect(store().notices.person_a?.key).toBe('micPermission');
  });

  it('gives a newer notice its own clock, and never lets the old one take it down', () => {
    store().setNotice('person_a', { key: 'offline', kind: 'info' });
    jest.advanceTimersByTime(NOTICE_TTL_MS - 1_000);
    store().setNotice('person_a', { key: 'didntCatch', kind: 'info' });
    jest.advanceTimersByTime(1_000);
    expect(store().notices.person_a?.key).toBe('didntCatch');
    // A standing notice that replaces a transient one is not expired by it.
    store().setNotice('person_a', { key: 'keyInvalid', kind: 'error' });
    jest.advanceTimersByTime(NOTICE_TTL_MS * 2);
    expect(store().notices.person_a?.key).toBe('keyInvalid');
  });

  it('clears by key on both halves, or everything', () => {
    store().setNotice('person_a', { key: 'hfPaused', kind: 'info' });
    store().setNotice('person_b', { key: 'noVoice', kind: 'info', lang: 'ja' });
    store().clearNotices(['hfPaused']);
    expect(store().notices.person_a).toBeNull();
    expect(store().notices.person_b?.key).toBe('noVoice');
    store().clearNotices();
    expect(store().notices.person_b).toBeNull();
  });
});

describe('the next turn', () => {
  it('takes down every notice, from either person', () => {
    store().setNotice('person_a', { key: 'keyInvalid', kind: 'error' });
    store().setNotice('person_b', { key: 'ownerAttention', kind: 'info' });
    store().startTurn(turn('t1', 'person_b'));
    expect(store().notices).toEqual({ person_a: null, person_b: null });
  });
});

describe('a failed turn', () => {
  it('keeps the sentence, and marks the speaker\'s half only', () => {
    store().startTurn(turn('t1', 'person_b', { sourceText: 'こんにちは', stage: 'translating' }));
    store().endTurn('t1', { stage: 'error', errorMessage: 'HTTP 503' });

    const failed = store().turns[0];
    expect(failed.stage).toBe('error');
    expect(failed.sourceText).toBe('こんにちは');
    // Nothing had been translated, so nothing is incomplete.
    expect(failed.translationIncomplete).toBeUndefined();
    expect(store().errorMark).toEqual({ speakerId: 'person_b', turnId: 't1' });
    expect(store().activeTurnId).toBeNull();
  });

  it('flags a translation that was cut short', () => {
    store().startTurn(turn('t1', 'person_a', { sourceText: 'bonjour à tous' }));
    store().updateTurn('t1', { translatedText: 'みなさん、' });
    store().endTurn('t1', { stage: 'error' });
    expect(store().turns[0].translationIncomplete).toBe(true);
    expect(store().turns[0].translatedText).toBe('みなさん、');
  });

  it('does not flag a turn the reader stopped', () => {
    store().startTurn(turn('t1', 'person_a', { sourceText: 'bonjour' }));
    store().updateTurn('t1', { translatedText: 'こん' });
    store().endTurn('t1', { stage: 'done' });
    expect(store().turns[0].translationIncomplete).toBeUndefined();
    expect(store().errorMark).toBeNull();
  });

  it('lets the mark go out by itself, while the turn stays', () => {
    store().startTurn(turn('t1', 'person_a', { sourceText: 'bonjour' }));
    store().endTurn('t1', { stage: 'error' });
    jest.advanceTimersByTime(ERROR_MARK_TTL_MS);
    expect(store().errorMark).toBeNull();
    expect(store().turns[0].stage).toBe('error');
  });

  it('puts the mark out when the next turn starts, and keeps it out', () => {
    store().startTurn(turn('t1', 'person_a', { sourceText: 'bonjour' }));
    store().endTurn('t1', { stage: 'error' });
    store().startTurn(turn('t2', 'person_b'));
    expect(store().errorMark).toBeNull();
    // The listener's own turn ending must not bring the old mark back.
    store().endTurn('t2', { stage: 'done' });
    expect(store().errorMark).toBeNull();
  });

  it('does not let an old failure\'s clock put out a newer mark', () => {
    store().startTurn(turn('t1', 'person_a', { sourceText: 'un' }));
    store().endTurn('t1', { stage: 'error' });
    jest.advanceTimersByTime(ERROR_MARK_TTL_MS - 1_000);
    store().startTurn(turn('t2', 'person_b', { sourceText: 'に' }));
    store().endTurn('t2', { stage: 'error' });
    jest.advanceTimersByTime(1_000);
    expect(store().errorMark).toEqual({ speakerId: 'person_b', turnId: 't2' });
  });
});
