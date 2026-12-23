import React, { useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { Text, color, haptics, motion, space } from '../../ui';

interface SettingRowProps {
  /** What the setting is, in ordinary case. */
  readonly label: string;
  /** The second line: how the setting stands right now, or, on a row that
   *  leads elsewhere, one sentence on what is behind it. */
  readonly value?: string;
  /** A status dot in a theme tone: before the value or, on a row that has
   *  no value, before the label. */
  readonly dotTone?: 'ok' | 'warn' | 'error';
  /** Whether the choices are showing. The row keeps no state of its own. */
  readonly open?: boolean;
  /** The first row under a section's caption: no rule above it. */
  readonly first?: boolean;
  /** What a screen reader says for the row, where the label and the value
   *  alone would not say enough. */
  readonly spokenLabel?: string;
  /** Opens or closes the row. Left out (with no `onPress` either), the row
   *  is not a control: it stays as `open` says, draws no "+" or "−" and
   *  takes no press, for a body that may not be folded away right now. */
  readonly onToggle?: () => void;
  /** Makes the row a way to another screen instead: no body, a "›". */
  readonly onPress?: () => void;
  /** Called on the frame after a press that opened the row, with the whole
   *  row, so the page can bring what just appeared into view. */
  readonly onOpened?: (row: View) => void;
  /** The choices, shown under the header while the row is open. */
  readonly children?: React.ReactNode;
}

/**
 * One setting on one line: its name, and under it how it is set today, so
 * nothing has to be opened just to be read. A tap opens the choices in place,
 * under the row, and a second tap folds them away. The same hairline, press
 * and "+" the page always used for what is folded, only one per setting.
 *
 * The value is set upright, in the face the page uses for what is read
 * rather than for its asides: it is the answer the row exists to give, and
 * the phone has no italic for Japanese, only a slanted imitation.
 *
 * Nothing here is cut to a line or a height: a long German label, a Japanese
 * value or the largest font size wrap and push the row taller.
 */
export function SettingRow({
  label,
  value,
  dotTone,
  open = false,
  first = false,
  spokenLabel,
  onToggle,
  onPress,
  onOpened,
  children,
}: SettingRowProps): React.JSX.Element {
  const rootRef = useRef<View>(null);
  const leadsElsewhere = onPress !== undefined;
  const fixed = onPress === undefined && onToggle === undefined;
  const spoken = spokenLabel ?? (value === undefined ? label : `${label}. ${value}`);

  const press = (): void => {
    haptics.tick();
    if (onPress !== undefined) {
      onPress();
      return;
    }
    onToggle?.();
    if (!open && onOpened !== undefined) {
      // The body exists only once the press has been rendered.
      requestAnimationFrame(() => {
        if (rootRef.current !== null) onOpened(rootRef.current);
      });
    }
  };

  const headerText = (
    <View style={styles.headerText}>
      {dotTone !== undefined && value === undefined ? (
        <View style={styles.labelLine}>
          <View style={[styles.dot, styles.labelDot, { backgroundColor: color[dotTone] }]} />
          <Text variant="body" tone="fg" style={styles.value}>
            {label}
          </Text>
        </View>
      ) : (
        <Text variant="body" tone="fg">
          {label}
        </Text>
      )}
      {value !== undefined && (
        <View style={styles.valueLine}>
          {dotTone !== undefined && (
            <View style={[styles.dot, { backgroundColor: color[dotTone] }]} />
          )}
          <Text variant="bodySmall" tone="fgMuted" style={styles.value}>
            {value}
          </Text>
        </View>
      )}
    </View>
  );

  return (
    // Never flattened away: the page measures this view to scroll to it.
    <View ref={rootRef} collapsable={false} style={[styles.root, first && styles.rootFirst]}>
      {fixed ? (
        <View accessible accessibilityLabel={spoken} style={styles.header}>
          {headerText}
        </View>
      ) : (
        <Pressable
          onPress={press}
          accessibilityRole="button"
          accessibilityLabel={spoken}
          accessibilityState={leadsElsewhere ? undefined : { expanded: open }}
          style={({ pressed }) => [styles.header, pressed && styles.headerPressed]}>
          {headerText}
          <Text variant="body" tone="fgMuted" style={styles.glyph}>
            {leadsElsewhere ? '›' : open ? '−' : '+'}
          </Text>
        </Pressable>
      )}
      {!leadsElsewhere && open && (
        <Animated.View entering={FadeIn.duration(motion.normal)} style={styles.body}>
          {children}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.hairlineStrong,
  },
  rootFirst: {
    borderTopWidth: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: space.sm,
  },
  headerPressed: {
    opacity: 0.6,
  },
  // Lets the label and the value wrap beside the glyph instead of under it.
  headerText: {
    flex: 1,
  },
  valueLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: 2,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    // Centres the dot on the first line of the value (19 pt line height).
    marginTop: 5,
    marginRight: space.xs,
  },
  labelLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  // Centres the dot on the first line of the label (22 pt line height).
  labelDot: {
    marginTop: 7,
  },
  // Lets the text wrap beside the dot.
  value: {
    flex: 1,
  },
  glyph: {
    fontSize: 20,
    lineHeight: 24,
    width: 32,
    textAlign: 'center',
  },
  body: {
    paddingTop: space.sm,
    paddingBottom: space.md,
  },
});
