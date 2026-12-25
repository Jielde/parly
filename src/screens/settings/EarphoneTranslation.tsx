import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useUi, useUiLanguage } from '../../i18n/ui';
import { log } from '../../services/log/logStore';
import type { AudioOutputs, RoutedSpeechNative } from '../../services/tts/routedSpeechNative';
import { useSettingsStore } from '../../store/settingsStore';
import { Button, Text, color, space } from '../../ui';
import { earphoneStatusFor } from './earphoneStatus';
import { playSpeakerTest } from './speakerTest';
import { SwitchRow } from './SwitchRow';

interface Props {
  /** The phone's audio outputs. The screen leaves this whole block out where
   *  there is no such module, since the switch could then do nothing. */
  readonly native: RoutedSpeechNative;
}

/** The outputs as the phone reports them, kept current while mounted. */
function useAudioOutputs(native: RoutedSpeechNative): AudioOutputs | null {
  const [outputs, setOutputs] = useState<AudioOutputs | null>(null);
  useEffect(() => {
    let mounted = true;
    const unsubscribe = native.onOutputsChanged(setOutputs);
    native.outputs().then(
      (answer) => {
        // A change that arrived meanwhile is newer than this answer.
        if (mounted) setOutputs(current => current ?? answer);
      },
      (err) => log.warn('[settings] could not read the audio outputs', String(err)),
    );
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [native]);
  return outputs;
}

/**
 * The loudspeaker test, offered while the guest's translations would go to
 * the loudspeaker: the one way to hear, before a conversation, how loud the
 * phone will speak to the guest (see playSpeakerTest for why it is needed).
 */
function SpeakerTest({ native }: Props): React.JSX.Element {
  const ui = useUi();
  const language = useUiLanguage();
  const [state, setState] = useState<'idle' | 'playing' | 'failed'>('idle');
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const play = (): void => {
    setState('playing');
    playSpeakerTest(native, ui.settings.earphone.testPhrase, language).then(
      (outcome) => {
        if (mounted.current) setState(outcome === 'played' ? 'idle' : 'failed');
      },
      (err) => log.warn('[settings] loudspeaker test failed', String(err)),
    );
  };

  return (
    <View style={styles.test}>
      <Button
        label={ui.settings.earphone.testSpeaker}
        variant="ghost"
        busy={state === 'playing'}
        onPress={play}
      />
      {state === 'failed' && (
        <Text variant="bodySmall" tone="fgMuted" style={styles.hint} accessibilityLiveRegion="polite">
          {ui.settings.earphone.testFailed}
        </Text>
      )}
      <Text variant="serif" tone="fgMuted" style={styles.hint}>
        {ui.settings.earphone.testSpeakerHint}
      </Text>
    </View>
  );
}

/**
 * "Translation in your earphone": the switch, what the phone sees plugged in
 * right now, one sentence on what the switch does and, once routing would
 * happen, a test of the loudspeaker. The headphones that mark the block are
 * drawn by its section's caption, not here. The status is shown whether the switch is on
 * or off: it is how the owner finds out, before a conversation, that the
 * earphone they are wearing is the one that counts.
 */
export function EarphoneTranslation({ native }: Props): React.JSX.Element {
  const ui = useUi();
  const enabled = useSettingsStore(s => s.earphoneTranslation);
  const setEnabled = useSettingsStore(s => s.setEarphoneTranslation);
  const outputs = useAudioOutputs(native);
  const status = earphoneStatusFor(outputs, ui);
  // The same conditions as a guest's translation going to the loudspeaker.
  const routesToSpeaker = enabled && outputs !== null && outputs.earphone !== null && outputs.speaker;

  return (
    <View>
      <SwitchRow
        label={ui.settings.earphone.label}
        hint={ui.settings.earphone.hint}
        on={enabled}
        onChange={setEnabled}
      />
      {status !== null && (
        <View style={styles.status} accessibilityLiveRegion="polite">
          <View style={[styles.dot, { backgroundColor: color[status.tone] }]} />
          <Text variant="bodySmall" tone={status.tone} style={styles.statusText}>
            {status.text}
          </Text>
        </View>
      )}
      <Text variant="serif" tone="fgMuted" style={styles.hint}>
        {ui.settings.earphone.hint}
      </Text>
      {routesToSpeaker && <SpeakerTest native={native} />}
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { marginTop: space.sm, lineHeight: 19 },
  status: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: space.xxs,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    // Centres the dot on the first line of text (19 pt line height).
    marginTop: 6,
    marginRight: space.xs,
  },
  statusText: { flex: 1 },
  test: { marginTop: space.md },
});
