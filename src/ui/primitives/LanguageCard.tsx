// LanguageCard — large typographic card representing one speaker's slot.
// Empty state shows a placeholder; filled state shows the endonym in big
// type, the language's name in the app language + emoji as supporting
// metadata.

import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { Text } from './Text';
import { color, motion, radius, space } from '../theme';
import { languageNameIn, useUi } from '../../i18n/ui';
import type { Language } from '../../app/types';

interface LanguageCardProps {
  /** Top card belongs to the partner, bottom card to the user. The label
   *  text changes accordingly. */
  readonly role: 'partner' | 'self';
  readonly language: Language | null;
  readonly accent: string;
  readonly onPress: () => void;
  readonly onClear?: () => void;
}

export function LanguageCard({
  role,
  language,
  accent,
  onPress,
  onClear,
}: LanguageCardProps): React.JSX.Element {
  const press = useSharedValue(0);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - 0.02 * press.value }],
    opacity: 1 - 0.05 * press.value,
  }));

  const ui = useUi();
  const roleLabel = role === 'partner' ? ui.pair.otherLanguage : ui.pair.yourLanguage;
  const name = language ? languageNameIn(ui, language.code) ?? language.name : null;

  return (
    <Pressable
      onPressIn={() => {
        press.value = withSpring(1, motion.springSnappy);
      }}
      onPressOut={() => {
        press.value = withSpring(0, motion.springSnappy);
      }}
      onPress={onPress}
      onLongPress={onClear}
      accessibilityRole="button"
      accessibilityLabel={
        name !== null ? ui.pair.cardFilled(roleLabel, name) : ui.pair.cardEmpty(roleLabel)
      }>
      <Animated.View
        style={[
          styles.card,
          language ? styles.cardFilled : styles.cardEmpty,
          language && { borderColor: `${accent}38` },
          animatedStyle,
        ]}>
        <View style={styles.metaRow}>
          <View style={[styles.dot, { backgroundColor: language ? accent : color.fgFaint }]} />
          {/* Whose card this is: said nowhere else, so it is not whispered. */}
          <Text variant="caption" tone="fgMuted" style={styles.metaLabel}>
            {roleLabel.toUpperCase()}
          </Text>
        </View>

        {language ? (
          <View>
            <Text variant="displayLarge" tone="fg" style={styles.endonym}>
              {language.endonym}
            </Text>
            <View style={styles.subRow}>
              <Text style={styles.emoji}>{language.emoji}</Text>
              <Text variant="bodySmall" tone="fgMuted">
                {name}
              </Text>
              <Text variant="serifSmall" tone="fgGhost" style={styles.code}>
                {language.code.toLowerCase()}
              </Text>
            </View>
          </View>
        ) : (
          // The first screen's one instruction. Same large light type as
          // before, two tiers brighter; shrinks rather than wraps where the
          // sentence is longer than English.
          <Text
            variant="displayLarge"
            tone="fgMuted"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            style={styles.placeholder}>
            {ui.pair.tapToChoose}
          </Text>
        )}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.lg,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 132,
    justifyContent: 'space-between',
  },
  cardEmpty: {
    backgroundColor: 'transparent',
    borderColor: color.hairlineStrong,
  },
  cardFilled: {
    backgroundColor: color.surface1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: space.xs,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: 8,
  },
  metaLabel: {
    letterSpacing: 1.4,
  },
  endonym: {
    marginTop: 4,
  },
  placeholder: {
    marginTop: space.xs,
    fontWeight: '300',
  },
  subRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: space.sm,
  },
  emoji: {
    fontSize: 16,
    marginRight: space.xs,
  },
  code: {
    marginLeft: 'auto',
  },
});
