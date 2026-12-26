// The number a voice was given, on a colour of its own.

import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useUi } from '../../i18n/ui';
import { Text, color } from '../../ui';

/** All light enough to carry dark text. The number is what identifies the
 *  voice; past the end of the list the colours come round again. */
const VOICE_COLORS = [color.accentB, color.accentA, color.ok, color.warn, '#E3A6F0', '#8FD0FF'] as const;

export function voiceColor(voice: number): string {
  return VOICE_COLORS[(voice - 1) % VOICE_COLORS.length];
}

interface VoiceBadgeProps {
  readonly voice: number;
  readonly style?: StyleProp<ViewStyle>;
}

export function VoiceBadge({ voice, style }: VoiceBadgeProps): React.JSX.Element {
  const ui = useUi();
  return (
    <View
      accessible
      accessibilityLabel={ui.follow.person(voice)}
      style={[styles.badge, { backgroundColor: voiceColor(voice) }, style]}>
      <Text variant="bodySmall" tone="fgInk" maxFontSizeMultiplier={1.2} style={styles.number}>
        {voice}
      </Text>
    </View>
  );
}

const SIZE = 26;

const styles = StyleSheet.create({
  badge: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  number: { fontWeight: '700' },
});
