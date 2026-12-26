// The one FollowSession of the app, wired to the real services on first use.

import { useFollowStore } from '../../store/followStore';
import { useHistoryStore } from '../../store/historyStore';
import { useSettingsStore } from '../../store/settingsStore';
import { audioCaptureService } from '../audio/AudioCaptureService';
import { getOrchestrator } from '../pipeline/orchestrator';
import { VoxtralRealtimeClient } from '../stt/VoxtralRealtimeClient';
import { transcribeClip } from '../stt/transcribeClip';
import { mistralTranslator } from '../translation/MistralTranslator';
import { routedSpeechNative } from '../tts/routedSpeechNative';
import { EarphoneVoice } from './EarphoneVoice';
import { FollowSession } from './FollowSession';

let instance: FollowSession | null = null;

export function getFollowSession(): FollowSession {
  instance ??= new FollowSession({
    capture: audioCaptureService,
    createTranscriber: () => new VoxtralRealtimeClient(),
    transcribeClip,
    translator: mistralTranslator,
    voice: new EarphoneVoice(routedSpeechNative, (voiceState) =>
      useFollowStore.setState({ voiceState }),
    ),
    store: useFollowStore,
    releaseMicrophone: async () => {
      await getOrchestrator().disableHandsFree();
      await getOrchestrator().cancelTurn();
    },
    history: {
      startNew: () => useHistoryStore.getState().closeCurrent(),
      keep: (turn) => {
        if (useSettingsStore.getState().keepConversations) useHistoryStore.getState().record(turn);
      },
    },
  });
  return instance;
}
