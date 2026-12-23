import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useUi, useUiLanguage } from '../../i18n/ui';
import { log } from '../../services/log/logStore';
import type { AudioOutputs, RoutedSpeechNative } from '../../services/tts/routedSpeechNative';
import { useSettingsStore } from '../../store/settingsStore';
import { Button, Text, color, haptics, space } from '../../ui';
import { earphoneStatusFor } from './earphoneStatus';
import { playSpeakerTest } from './speakerTest';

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
      <Pressable
        onPress={() => {
          haptics.tick();
          setEnabled(!enabled);
        }}
        accessibilityRole="switch"
        accessibilityLabel={ui.settings.earphone.label}
        accessibilityHint={ui.settings.earphone.hint}
        accessibilityState={{ checked: enabled }}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
        <Text variant="body" tone="fg" style={styles.label}>
          {ui.settings.earphone.label}
        </Text>
        <View style={[styles.track, enabled && styles.trackOn]}>
          <View style={[styles.thumb, enabled && styles.thumbOn]} />
        </View>
      </Pressable>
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

const TRACK_WIDTH = 44;
const THUMB = 20;
const TRACK_PADDING = 2;

const styles = StyleSheet.create({
  // The page's flat row, as SettingRow draws it: the track and the thumb
  // alone say on or off, so the label never looks switched off itself.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: space.sm,
  },
  rowPressed: {
    opacity: 0.6,
  },
  // Lets a long label wrap beside the switch instead of pushing it out.
  label: { flex: 1, marginRight: space.sm },
  track: {
    width: TRACK_WIDTH,
    height: THUMB + TRACK_PADDING * 2,
    borderRadius: (THUMB + TRACK_PADDING * 2) / 2,
    padding: TRACK_PADDING,
    backgroundColor: color.surface3,
  },
  trackOn: {
    backgroundColor: color.ok,
  },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: color.fgMuted,
  },
  thumbOn: {
    backgroundColor: color.fgInk,
    marginLeft: TRACK_WIDTH - THUMB - TRACK_PADDING * 2,
  },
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
