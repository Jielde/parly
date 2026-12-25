import React from 'react';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import ReactTestRenderer, { act } from 'react-test-renderer';
import type { SavedTurn } from '../../app/savedConversation';
import type { RootStackParamList } from '../../navigation/types';
import { useHistoryStore } from '../../store/historyStore';
import { useSettingsStore } from '../../store/settingsStore';
import { globals } from '../../testing/globals';
import { SavedConversationScreen } from '../SavedConversationScreen';
import { SavedConversationsScreen } from '../SavedConversationsScreen';

// The first render loads most of React Native, which took a busy CI runner
// more than Jest's 5 s.
jest.setTimeout(30_000);

const Stack = createNativeStackNavigator<RootStackParamList>();

const turns: SavedTurn[] = [1, 2, 3, 4].map((n) => ({
  id: `t${n}`,
  speakerId: n % 2 === 0 ? 'person_b' : 'person_a',
  sourceLang: n % 2 === 0 ? 'ja' : 'fr',
  targetLang: n % 2 === 0 ? 'fr' : 'ja',
  sourceText: `source ${n}`,
  translatedText: `traduction ${n}`,
  at: n,
}));

const realFetch = globals.fetch;
afterEach(() => {
  globals.fetch = realFetch;
});

async function mount(open?: string): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <NavigationContainer>
        <Stack.Navigator initialRouteName={open === undefined ? 'SavedConversations' : 'SavedConversation'}>
          <Stack.Screen name="SavedConversations" component={SavedConversationsScreen} />
          <Stack.Screen
            name="SavedConversation"
            component={SavedConversationScreen}
            initialParams={{ id: open ?? '' }}
          />
        </Stack.Navigator>
      </NavigationContainer>,
    );
  });
  if (tree === undefined) throw new Error('not mounted');
  return tree;
}

/** Every string on the screen. */
const shown = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.type === 'string')
    .flatMap((n) => n.children)
    .filter((c) => typeof c === 'string')
    .join('\n');

beforeEach(async () => {
  useSettingsStore.setState({ appLanguage: 'fr', mistralApiKey: 'sk-key' });
  await useHistoryStore.getState().load();
  useHistoryStore.setState({
    conversations: [{ id: 'c', startedAt: 1, turns, summary: null }],
  });
});

it('lists what is kept, by what the owner said first', async () => {
  const tree = await mount();
  expect(shown(tree)).toContain('source 1');
  expect(shown(tree)).toContain('4 phrases');
  await act(async () => tree.unmount());
});

it('shows a summary once asked for, above the conversation', async () => {
  globals.fetch = async () => ({
    status: 200,
    text: async () =>
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: '{"title":"Hôtel","points":["Chambre 302"],"todo":["Payer la taxe"]}' },
          },
        ],
      }),
  });
  const tree = await mount('c');
  expect(shown(tree)).toContain('traduction 2');
  const button = tree.root.findAll((n) => n.props.label === 'Résumer')[0];
  await act(async () => button.props.onPress());
  expect(shown(tree)).toContain('Chambre 302');
  expect(shown(tree)).toContain('Payer la taxe');
  expect(useHistoryStore.getState().conversations[0].summary?.turnCount).toBe(4);
  expect(tree.root.findAll((n) => n.props.label === 'Résumer')).toHaveLength(0);
  await act(async () => tree.unmount());
});
