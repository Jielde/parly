import React from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Text, color } from '../../ui';
import { CHROME_MAX_FONT_SCALE } from './halfLayout';

interface LanguageChipProps {
  /** Language name in its own script — shown upper-cased. */
  readonly endonym: string;
  readonly code: string;
  /** What a screen reader says for the chip, in its reader's language. */
  readonly accessibilityLabel: string;
  readonly accent: string;
  readonly onPress: () => void;
  /** Sizing of the touch box around the chip (the chip itself never changes). */
  readonly style?: StyleProp<ViewStyle>;
}

/** A half's language, and the way to change it. The outline is the chip; the
 *  Pressable around it is the touch box, which the caller may make taller.
 *  A long name gives way with an ellipsis before it pushes a neighbour out. */
export function LanguageChip({
  endonym,
  code,
  accessibilityLabel,
  accent,
  onPress,
  style,
}: LanguageChipProps): React.JSX.Element {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={14}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[styles.hit, style]}>
      {({ pressed }) => (
        <View style={[styles.chip, pressed && styles.chipPressed]}>
          <View style={[styles.dot, { backgroundColor: accent }]} />
          <Text
            variant="caption"
            tone="fgMuted"
            numberOfLines={1}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.endonym}>
            {endonym.toUpperCase()}
          </Text>
          <Text
            variant="serifSmall"
            tone="fgFaint"
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.code}>
            {code.toLowerCase()}
          </Text>
          <Text
            variant="serifSmall"
            tone="fgGhost"
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={styles.chevron}>
            ▾
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hit: {
    flexShrink: 1,
    minWidth: 0,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairline,
  },
  chipPressed: {
    backgroundColor: color.surface2,
    borderColor: color.hairlineStrong,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 8,
  },
  endonym: {
    flexShrink: 1,
  },
  code: {
    marginLeft: 8,
  },
  chevron: {
    marginLeft: 8,
    opacity: 0.7,
  },
});
