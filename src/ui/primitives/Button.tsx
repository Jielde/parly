// Button — primary / secondary / danger variants.

import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { Text } from './Text';
import { color, motion, radius, space } from '../theme';
import { haptics } from '../haptics';

interface ButtonProps {
  readonly label: string;
  readonly onPress: () => void;
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  readonly disabled?: boolean;
  /** Work in progress: shows a spinner in place of the label and ignores
   *  presses, without the greyed-out look of a button that cannot be used. */
  readonly busy?: boolean;
  /** Spoken name, when the visible label alone would not say enough. */
  readonly accessibilityLabel?: string;
  readonly style?: ViewStyle;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  disabled = false,
  busy = false,
  accessibilityLabel,
  style,
}: ButtonProps): React.JSX.Element {
  const press = useSharedValue(0);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - 0.025 * press.value }],
  }));

  const handle = () => {
    if (disabled || busy) return;
    haptics.tap();
    onPress();
  };

  const variantStyle = variantStyles[variant];
  const disabledStyle = disabled ? variantStyles[`${variant}Disabled`] : null;

  return (
    <Pressable
      onPressIn={() => { press.value = withSpring(1, motion.springSnappy); }}
      onPressOut={() => { press.value = withSpring(0, motion.springSnappy); }}
      onPress={handle}
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}>
      <Animated.View style={[styles.base, variantStyle, disabledStyle, animatedStyle, style]}>
        {busy ? (
          <ActivityIndicator
            size="small"
            color={variant === 'primary' ? color.fgInk : color.fgMuted}
          />
        ) : (
          <Text
            variant="button"
            tone={
              disabled
                ? 'fgGhost'
                : variant === 'primary'
                ? 'fgInk'
                : variant === 'danger'
                ? 'error'
                : 'fg'
            }
            style={styles.label}>
            {label}
          </Text>
        )}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    paddingVertical: 14,
    paddingHorizontal: space.lg,
    borderRadius: radius.md,
    // A finger-sized target whatever the label's line height comes to.
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
  },
  // A long label (German, or a large system font) wraps inside the button
  // instead of running out of it.
  label: {
    flexShrink: 1,
    textAlign: 'center',
  },
});

const variantStyles = StyleSheet.create({
  primary: {
    backgroundColor: color.fg,
  },
  primaryDisabled: {
    backgroundColor: color.surface1,
  },
  secondary: {
    backgroundColor: color.surface2,
    borderWidth: 1,
    borderColor: color.hairline,
  },
  secondaryDisabled: {
    backgroundColor: color.surface1,
    borderColor: color.hairline,
    opacity: 0.5,
  },
  danger: {
    backgroundColor: color.errorSoft,
    borderWidth: 1,
    borderColor: color.errorBorder,
  },
  dangerDisabled: {
    opacity: 0.4,
  },
  ghost: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: color.hairlineStrong,
  },
  ghostDisabled: {
    opacity: 0.4,
  },
});

// Tiny visual divider used inside Settings cards.
export function Divider({ inset = 0 }: { readonly inset?: number }): React.JSX.Element {
  return <View style={[dividerStyles.line, { marginHorizontal: inset }]} />;
}

const dividerStyles = StyleSheet.create({
  line: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.hairline,
  },
});
