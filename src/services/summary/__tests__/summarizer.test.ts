import type { SavedConversation } from '../../../app/savedConversation';
import { globals } from '../../../testing/globals';
import { summarizeConversation, transcriptOf } from '../summarizer';

const conversation: SavedConversation = {
  id: 'c',
  startedAt: 0,
  summary: null,
  turns: [
    { id: '1', speakerId: 'person_a', sourceLang: 'fr', targetLang: 'en', sourceText: 'Bonjour', translatedText: 'Hello', at: 0 },
    { id: '2', speakerId: 'person_b', sourceLang: 'en', targetLang: 'fr', sourceText: 'Room 302', translatedText: 'Chambre 302', at: 1 },
  ],
};

const realFetch = globals.fetch;
afterEach(() => {
  globals.fetch = realFetch;
});

function answer(status: number, content: string, finish = 'stop') {
  const fetchMock = jest.fn(async (_url: string, _init: { body: string }) => ({
    status,
    text: async () => JSON.stringify({ choices: [{ finish_reason: finish, message: { content } }] }),
  }));
  globals.fetch = fetchMock;
  return fetchMock;
}

const GOOD = JSON.stringify({ title: 'Hôtel', points: ['Chambre 302', ' '], todo: [] });

it('sums up in the language the owner spoke, and notes how much it covers', async () => {
  const sent = answer(200, GOOD);
  expect(await summarizeConversation(conversation, 'sk-key')).toEqual({
    status: 'ok',
    summary: { title: 'Hôtel', points: ['Chambre 302'], todo: [], turnCount: 2 },
  });
  expect(sent.mock.calls[0][1].body).toContain('Write in French');
});

it('gives the other person’s original words beside the translation', () => {
  expect(transcriptOf(conversation)).toBe('OWNER: Bonjour\nOTHER: Chambre 302 [original: Room 302]');
});

it.each([
  ['a refused key', () => answer(401, ''), 'account'],
  ['no credit', () => answer(402, ''), 'account'],
  ['a busy server', () => answer(429, ''), 'failed'],
  ['an answer cut short', () => answer(200, GOOD, 'length'), 'failed'],
  ['an answer that is not a summary', () => answer(200, '{"title":""}'), 'failed'],
])('reports %s', async (_name, arrange, status) => {
  arrange();
  expect(await summarizeConversation(conversation, 'sk-key')).toEqual({ status });
});

it('reports a lost connection, and never sends an unsendable key', async () => {
  const fetchMock = jest.fn(async () => {
    throw new TypeError('Network request failed');
  });
  globals.fetch = fetchMock;
  expect(await summarizeConversation(conversation, 'sk-key')).toEqual({ status: 'network' });
  expect(await summarizeConversation(conversation, 'clé — pas une clé')).toEqual({ status: 'account' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('tells voices apart in a conversation the owner followed', async () => {
  const followed: SavedConversation = {
    ...conversation,
    turns: conversation.turns.map((t) => ({ ...t, speakerId: 'person_b', targetLang: 'fr', voice: 2 })),
  };
  expect(transcriptOf(followed)).toContain('VOICE 2: Chambre 302 [original: Room 302]');
  const sent = answer(200, GOOD);
  await summarizeConversation(followed, 'sk-key');
  expect(sent.mock.calls[0][1].body).toContain('listened to other people');
});
