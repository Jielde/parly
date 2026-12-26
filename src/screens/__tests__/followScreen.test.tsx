import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import ReactTestRenderer, { act } from 'react-test-renderer';
import type { SavedTurn } from '../../app/savedConversation';
import { FollowSession } from '../../services/follow/FollowSession';
import type { StreamingCallbacks } from '../../services/stt/VoxtralRealtimeClient';
import { useFollowStore } from '../../store/followStore';
import { useSettingsStore } from '../../store/settingsStore';
import { FollowScreen } from '../FollowScreen';

// The first render loads most of React Native.
jest.setTimeout(30_000);

const metrics = { frame: { x: 0, y: 0, width: 360, height: 780 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };

it('listens, shows each voice with its translation, and stops on leaving', async () => {
  useSettingsStore.setState({
    appLanguage: 'fr',
    mistralApiKey: 'sk',
    personA: { ...useSettingsStore.getState().personA, language: 'fr' },
    personB: { ...useSettingsStore.getState().personB, language: 'ja' },
  });
  const kept: SavedTurn[] = [];
  let on: StreamingCallbacks | undefined;
  let micOpen = false;
  const session = new FollowSession({
    capture: {
      hasPermission: async () => true,
      requestPermission: async () => true,
      startStreaming: () => { micOpen = true; },
      stopStreaming: async () => { micOpen = false; },
    },
    createTranscriber: () => ({
      start: async (_options, callbacks) => { on = callbacks; },
      feedAudio: () => {},
      cancel: () => {},
    }),
    transcribeClip: async () => '何時に出発しますか。',
    translator: { translateStream: async (r) => r.onDone('À quelle heure partons-nous ?') },
    voice: { open: () => {}, close: () => {}, silence: () => {}, say: () => {} },
    store: useFollowStore,
    releaseMicrophone: async () => {},
    history: { startNew: () => {}, keep: (t) => kept.push(t) },
  });

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={metrics}>
        <FollowScreen session={session} />
      </SafeAreaProvider>,
    );
  });
  if (tree === undefined) throw new Error('not mounted');
  const { root } = tree;
  const shown = () =>
    root
      .findAll((n) => typeof n.type === 'string')
      .flatMap((n) => n.children)
      .filter((c) => typeof c === 'string')
      .join('\n');
  const press = (label: string) =>
    act(async () => root.findAll((n) => n.props.label === label)[0].props.onPress());

  expect(shown()).toContain('Japonais → Français');
  await press("Commencer l'écoute");
  expect(micOpen).toBe(true);
  await act(async () => on?.onPiece?.('何時に出発しますか。', 'speaker_1'));
  expect(shown()).toContain('À quelle heure partons-nous ?');
  expect(shown()).toContain('何時に出発しますか。');
  expect(root.findAll((n) => n.props.accessibilityLabel === 'Personne 1').length).toBeGreaterThan(0);
  expect(kept).toHaveLength(1);

  await act(async () => tree?.unmount());
  expect(micOpen).toBe(false);
  expect(useFollowStore.getState().status).toBe('off');
});
