import type { Turn } from '../../../store/conversationStore';
import { STOP_GUARD_MS, buildFeed, heroIndex, statusStage, stopArmed } from '../thread';

function turn(patch: Partial<Turn> & Pick<Turn, 'id' | 'speakerId'>): Turn {
  return {
    sourceLang: 'fr',
    targetLang: 'ja',
    sourceText: '',
    translatedText: '',
    stage: 'done',
    startedAt: 0,
    ...patch,
  };
}

describe('buildFeed', () => {
  const turns: Turn[] = [
    turn({ id: '1', speakerId: 'person_a', sourceText: ' Bonjour ', translatedText: 'こんにちは' }),
    turn({ id: '2', speakerId: 'person_b', sourceText: 'ありがとう', translatedText: 'Merci' }),
    turn({ id: '3', speakerId: 'person_a', sourceText: 'Où est la gare', stage: 'error' }),
    turn({
      id: '4',
      speakerId: 'person_b',
      sourceText: '駅は',
      translatedText: 'La gare est',
      stage: 'error',
      translationIncomplete: true,
    }),
    turn({ id: '5', speakerId: 'person_a', sourceText: 'en cours', stage: 'recording' }),
    turn({ id: '6', speakerId: 'person_a', sourceText: '  ', stage: 'error' }),
  ];

  it('shows a reader their own words and the partner translated', () => {
    expect(buildFeed(turns, 'person_a').map(i => `${i.kind}:${i.text}`)).toEqual([
      'own:Bonjour',
      'partner:Merci',
      'own:Où est la gare',
      'partner:La gare est…',
    ]);
  });

  it('keeps a failed own sentence, marked', () => {
    const failed = buildFeed(turns, 'person_a').find(i => i.id === '3');
    expect(failed?.failed).toBe(true);
  });

  it('marks a translation that was cut short', () => {
    const cut = buildFeed(turns, 'person_a').find(i => i.id === '4');
    expect(cut?.incomplete).toBe(true);
  });

  it('leaves out a turn still in flight and a failed turn with no words', () => {
    const ids = buildFeed(turns, 'person_a').map(i => i.id);
    expect(ids).not.toContain('5');
    expect(ids).not.toContain('6');
  });

  it('shows the other reader the mirror image', () => {
    expect(buildFeed(turns, 'person_b').map(i => `${i.kind}:${i.text}`)).toEqual([
      'partner:こんにちは',
      'own:ありがとう',
      'own:駅は',
    ]);
  });
});

describe('heroIndex', () => {
  it('is the newest partner message', () => {
    expect(
      heroIndex([
        { id: '1', kind: 'partner', text: 'a' },
        { id: '2', kind: 'partner', text: 'b' },
        { id: '3', kind: 'own', text: 'c' },
      ]),
    ).toBe(1);
  });

  it('is nothing when the newest partner message was cut short', () => {
    expect(
      heroIndex([
        { id: '1', kind: 'partner', text: 'a' },
        { id: '2', kind: 'partner', text: 'b…', incomplete: true },
      ]),
    ).toBe(-1);
  });

  it('is nothing in an empty thread', () => {
    expect(heroIndex([])).toBe(-1);
  });
});

describe('statusStage', () => {
  it("shows the reader's own turn first", () => {
    expect(statusStage('recording', 'speaking', false)).toBe('recording');
  });

  it("shows the partner's turn on its way otherwise", () => {
    expect(statusStage(null, 'translating', false)).toBe('translating');
  });

  it("never shows the partner's failure on the listener's half", () => {
    expect(statusStage(null, 'error', false)).toBeNull();
  });

  it('shows the error only where the mark says so, and nothing once a turn is done', () => {
    expect(statusStage(null, 'done', true)).toBe('error');
    expect(statusStage(null, 'done', false)).toBeNull();
    expect(statusStage('done', null, false)).toBeNull();
  });

  it('lets a turn in flight take over from an old error mark', () => {
    expect(statusStage(null, 'speaking', true)).toBe('speaking');
  });
});

describe('stopArmed', () => {
  it('ignores a tap that follows the release too closely', () => {
    expect(stopArmed(1_000 + STOP_GUARD_MS - 1, 1_000)).toBe(false);
  });

  it('accepts a later tap', () => {
    expect(stopArmed(1_000 + STOP_GUARD_MS, 1_000)).toBe(true);
  });
});
