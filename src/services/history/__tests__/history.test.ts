import { CONVERSATION_GAP_MS, asPlainText, type SavedTurn } from '../../../app/savedConversation';
import { useConversationStore, type Turn } from '../../../store/conversationStore';
import { createHistoryStore } from '../../../store/historyStore';
import { conversationFilesOn, type HistoryFs } from '../conversationFiles';
import { recordConversations } from '../recorder';

function fakeFs(files = new Map<string, string>()) {
  const stuck = new Set<string>();
  const fs: HistoryFs = {
    DocumentDirectoryPath: '/docs',
    exists: async (p) => files.has(p) || [...files.keys()].some((k) => k.startsWith(`${p}/`)),
    mkdir: async () => {},
    readDir: async (p) =>
      [...files.keys()]
        .filter((k) => k.startsWith(`${p}/`))
        .map((path) => ({ path, name: path.slice(p.length + 1) })),
    readFile: async (p) => files.get(p) ?? '',
    writeFile: async (p, contents) => {
      files.set(p, contents);
    },
    moveFile: async (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    unlink: async (p) => {
      if (stuck.has(p)) throw new Error('EACCES');
      files.delete(p);
    },
  };
  return { fs, files, stuck };
}

const T0 = 1_800_000_000_000;

function turn(id: string, at: number, patch: Partial<Turn> = {}): Turn {
  return {
    id,
    speakerId: 'person_a',
    sourceLang: 'fr',
    targetLang: 'ja',
    sourceText: `dit ${id}`,
    translatedText: `traduit ${id}`,
    stage: 'done',
    startedAt: at,
    ...patch,
  };
}

const saved = (id: string, at: number): SavedTurn => ({
  id,
  speakerId: 'person_a',
  sourceLang: 'fr',
  targetLang: 'ja',
  sourceText: `dit ${id}`,
  translatedText: `traduit ${id}`,
  at,
});

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe('saved conversations', () => {
  const disk = fakeFs();
  let history = createHistoryStore(conversationFilesOn(disk.fs));
  let keep = true;
  let stop = () => {};

  beforeEach(async () => {
    disk.files.clear();
    disk.stuck.clear();
    keep = true;
    history = createHistoryStore(conversationFilesOn(disk.fs));
    await history.getState().load();
    useConversationStore.getState().clear();
    stop = recordConversations(useConversationStore, history, () => keep);
  });
  afterEach(() => stop());

  const say = (t: Turn, end: Partial<Turn> = {}) => {
    const store = useConversationStore.getState();
    store.startTurn({ ...t, stage: 'recording' });
    store.updateTurn(t.id, { stage: 'speaking' });
    store.endTurn(t.id, end);
  };
  const ids = () => history.getState().conversations.map((c) => c.turns.map((t) => t.id));

  it('keeps finished turns, once each, and reads them back after a restart', async () => {
    say(turn('a', T0));
    say(turn('b', T0 + 60_000, { speakerId: 'person_b', sourceLang: 'en', targetLang: 'fr' }));
    expect(ids()).toEqual([['a', 'b']]);
    await settle();

    const reopened = createHistoryStore(conversationFilesOn(disk.fs));
    await reopened.getState().load();
    expect(reopened.getState().conversations).toEqual(history.getState().conversations);
    // The screen is empty after a restart: what is said next is a new
    // conversation, however soon, and the one after it continues that.
    reopened.getState().record(saved('c', T0 + 120_000));
    reopened.getState().record(saved('d', T0 + 130_000));
    expect(reopened.getState().conversations.map((c) => c.turns.length)).toEqual([2, 2]);
  });

  it('leaves out failed and empty turns, and everything while switched off', () => {
    say(turn('failed', T0), { stage: 'error' });
    say(turn('empty', T0, { sourceText: '', translatedText: '' }));
    keep = false;
    say(turn('off', T0));
    keep = true;
    say(turn('on', T0));
    expect(ids()).toEqual([['on']]);
  });

  it('opens a new conversation after a long silence, or once the screen is emptied', () => {
    say(turn('a', T0));
    say(turn('b', T0 + CONVERSATION_GAP_MS + 1));
    useConversationStore.getState().clear();
    say(turn('c', T0 + CONVERSATION_GAP_MS + 1000));
    expect(ids()).toEqual([['c'], ['b'], ['a']]);
  });

  it('does not lose a turn finished before the files were read', async () => {
    await disk.fs.writeFile(
      '/docs/conversations/old.json',
      JSON.stringify({ id: 'old', startedAt: T0, turns: [saved('old', T0)], summary: null }),
      'utf8',
    );
    const slow = createHistoryStore(conversationFilesOn(disk.fs));
    slow.getState().record(saved('new', T0 + 1000));
    await slow.getState().load();
    expect(slow.getState().conversations.map((c) => c.turns.map((t) => t.id))).toEqual([['new'], ['old']]);
  });

  it('skips a file it cannot read without losing the others', async () => {
    say(turn('a', T0));
    await settle();
    disk.files.set('/docs/conversations/bad.json', '{"id":"bad"');
    const reopened = createHistoryStore(conversationFilesOn(disk.fs));
    await reopened.getState().load();
    expect(reopened.getState().conversations).toHaveLength(1);
  });

  it('deletes from the phone, and says so when it could not', async () => {
    say(turn('a', T0));
    say(turn('b', T0 + CONVERSATION_GAP_MS + 1));
    // Straight away: the deletion waits for the save still being written.
    disk.stuck.add('/docs/conversations/a.json');
    expect(await history.getState().remove(['a', 'b'])).toBe(false);
    expect(ids()).toEqual([['a']]);
    expect([...disk.files.keys()]).toEqual(['/docs/conversations/a.json']);
    disk.stuck.clear();
    expect(await history.getState().remove(['a'])).toBe(true);
    expect(disk.files.size).toBe(0);
  });

  it('shares the summary and both sides of every sentence', () => {
    say(turn('a', T0));
    history.getState().setSummary('a', { title: 'Hôtel', points: ['302'], todo: ['Payer'], turnCount: 1 });
    expect(asPlainText(history.getState().conversations[0], 'hier')).toBe(
      'hier\n\nHôtel\n• 302\n☐ Payer\n\n→ dit a\n   traduit a',
    );
  });
});

it('keeps the voice numbers of a followed conversation, and does not print a line twice', async () => {
  const { fs } = fakeFs();
  const files = conversationFilesOn(fs);
  const heard: SavedTurn = { ...saved('v', T0), speakerId: 'person_b', sourceLang: 'ja', targetLang: 'fr', voice: 3 };
  const own: SavedTurn = { ...heard, id: 'w', sourceLang: 'fr', sourceText: 'Oui.', translatedText: 'Oui.', voice: 1 };
  const conversation = { id: 'v', startedAt: T0, turns: [heard, own], summary: null };
  await files.save(conversation);
  expect(await files.loadAll()).toEqual([conversation]);
  expect(asPlainText(conversation, 'Hier')).toBe('Hier\n\n(3) traduit v\n   dit v\n(1) Oui.');
});
