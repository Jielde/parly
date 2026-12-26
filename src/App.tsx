import React, { useEffect, useState } from 'react';
import { StatusBar, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguagePairScreen } from './screens/LanguagePairScreen';
import { ConversationScreen } from './screens/ConversationScreen';
import { FollowScreen } from './screens/FollowScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { LogsScreen } from './screens/LogsScreen';
import { SavedConversationScreen } from './screens/SavedConversationScreen';
import { SavedConversationsScreen } from './screens/SavedConversationsScreen';
import { deleteLeftoverRecordings } from './services/audio/AudioCaptureService';
import { nativeTTSService } from './services/tts/NativeTTSService';
import { initNetworkMonitor, disposeNetworkMonitor } from './services/network/monitor';
import { createMistralProbe } from './services/network/mistralProbe';
import { loadMistralApiKey, saveMistralApiKey } from './services/storage/secureStorage';
import { initLogStore, log } from './services/log/logStore';
import { recordConversations } from './services/history/recorder';
import { useConversationStore } from './store/conversationStore';
import { useHistoryStore } from './store/historyStore';
import { useSettingsStore } from './store/settingsStore';
import { useUi } from './i18n/ui';
import type { ProbeFn } from './services/network/NetworkMonitor';
import type { RootStackParamList } from './navigation/types';
import { color } from './ui';

// Kick off log store at module load so we capture errors as early as possible.
void initLogStore();

// Debounce keychain writes: the onboarding input feeds the store per
// keystroke, and each write serializes through the OS keychain. One write
// half a second after typing stops is enough.
const KEYCHAIN_SAVE_DEBOUNCE_MS = 500;

const Stack = createNativeStackNavigator<RootStackParamList>();

interface AppProps {
  /** The probe the network monitor runs. Defaults to the real one; a test
   *  hands in its own rather than replacing the module underneath. */
  readonly probe?: ProbeFn;
}

export default function App({ probe }: AppProps = {}): React.JSX.Element {
  const languagePairConfigured = useSettingsStore(s => s.languagePairConfigured);
  const ui = useUi();
  // Settings persist to disk asynchronously; hold navigation until the
  // rehydrate lands so a returning user opens on Conversation, not on an
  // empty LanguagePair flash. (Mic permission is requested lazily on first
  // PTT press — with context — not fire-and-forget here.)
  const [hydrated, setHydrated] = useState(useSettingsStore.persist.hasHydrated());

  useEffect(() => {
    const unsub = useSettingsStore.persist.onFinishHydration(() => setHydrated(true));
    if (useSettingsStore.persist.hasHydrated()) setHydrated(true);
    return unsub;
  }, []);

  useEffect(() => {
    log.info('[App] mount — initializing services');
    void nativeTTSService.init();
    void deleteLeftoverRecordings();
    void useHistoryStore.getState().load();
    const stopRecording = recordConversations(
      useConversationStore,
      useHistoryStore,
      () => useSettingsStore.getState().keepConversations,
    );

    let unsubscribeApiKey: (() => void) | null = null;
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    void loadMistralApiKey().then(key => {
      if (key) useSettingsStore.getState().hydrateMistralApiKey(key);
      let lastSaved = key;
      unsubscribeApiKey = useSettingsStore.subscribe(state => {
        if (state.mistralApiKey !== lastSaved) {
          if (saveTimer) clearTimeout(saveTimer);
          saveTimer = setTimeout(() => {
            saveTimer = null;
            // Read the live value: a pending save must never clobber the
            // keychain with an intermediate keystroke state.
            const current = useSettingsStore.getState().mistralApiKey;
            lastSaved = current;
            void saveMistralApiKey(current);
          }, KEYCHAIN_SAVE_DEBOUNCE_MS);
        }
      });
    });

    const networkMonitor = initNetworkMonitor({ probe: probe ?? createMistralProbe() });
    networkMonitor.start();

    return () => {
      disposeNetworkMonitor();
      stopRecording();
      unsubscribeApiKey?.();
      if (saveTimer) clearTimeout(saveTimer);
    };
  }, [probe]);

  if (!hydrated) {
    return <View style={splashStyle} />;
  }

  return (
    <ErrorBoundary>
    <GestureHandlerRootView style={gestureRootStyle}>
      <SafeAreaProvider>
        <StatusBar barStyle="light-content" backgroundColor={color.bg} />
        <NavigationContainer>
          <Stack.Navigator
            initialRouteName={languagePairConfigured ? 'Conversation' : 'LanguagePair'}
            screenOptions={{
              headerShown: false,
              contentStyle: { backgroundColor: color.bg },
              animation: 'fade',
              animationDuration: 220,
            }}>
            <Stack.Screen name="LanguagePair" component={LanguagePairScreen} />
            <Stack.Screen name="Conversation" component={ConversationScreen} />
            <Stack.Screen
              name="Follow"
              component={FollowScreen}
              options={{
                headerShown: true,
                headerStyle: { backgroundColor: color.bg },
                headerTintColor: color.fgMuted,
                headerTitleStyle: { fontWeight: '400', fontSize: 16 },
                headerTitle: ui.follow.title,
                headerBackTitle: '',
                headerShadowVisible: false,
                animation: 'slide_from_bottom',
              }}
            />
            <Stack.Screen
              name="Settings"
              component={SettingsScreen}
              options={{
                headerShown: true,
                headerStyle: { backgroundColor: color.bg },
                headerTintColor: color.fgMuted,
                headerTitleStyle: { fontWeight: '400', fontSize: 16 },
                headerTitle: '',
                headerBackTitle: '',
                headerShadowVisible: false,
                animation: 'slide_from_bottom',
              }}
            />
            <Stack.Screen
              name="SavedConversations"
              component={SavedConversationsScreen}
              options={{
                headerShown: true,
                headerStyle: { backgroundColor: color.bg },
                headerTintColor: color.fgMuted,
                headerTitleStyle: { fontWeight: '400', fontSize: 16 },
                headerTitle: ui.history.title,
                headerBackTitle: '',
                headerShadowVisible: false,
                animation: 'slide_from_right',
              }}
            />
            <Stack.Screen
              name="SavedConversation"
              component={SavedConversationScreen}
              options={{
                headerShown: true,
                headerStyle: { backgroundColor: color.bg },
                headerTintColor: color.fgMuted,
                headerTitleStyle: { fontWeight: '400', fontSize: 16 },
                headerTitle: '',
                headerBackTitle: '',
                headerShadowVisible: false,
                animation: 'slide_from_right',
              }}
            />
            <Stack.Screen
              name="Logs"
              component={LogsScreen}
              options={{
                headerShown: true,
                headerStyle: { backgroundColor: color.bg },
                headerTintColor: color.fgMuted,
                headerTitleStyle: { fontWeight: '400', fontSize: 16 },
                headerTitle: ui.logs.title,
                headerBackTitle: '',
                headerShadowVisible: false,
                animation: 'slide_from_right',
              }}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </ErrorBoundary>
  );
}

const gestureRootStyle = { flex: 1 };
const splashStyle = { flex: 1, backgroundColor: color.bg };
