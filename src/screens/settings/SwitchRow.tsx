import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, color, haptics, space } from '../../ui';

interface SwitchRowProps {
  readonly label: string;
  /** What the switch does, for a screen reader. */
  readonly hint: string;
  readonly on: boolean;
  readonly onChange: (on: boolean) => void;
}

/** A setting that is on or off, as one line of the page. */
export function SwitchRow({ label, hint, on, onChange }: SwitchRowProps): React.JSX.Element {
  return (
    <Pressable
      onPress={() => {
        haptics.tick();
        onChange(!on);
      }}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: on }}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      <Text variant="body" tone="fg" style={styles.label}>
        {label}
      </Text>
      <View style={[styles.track, on && styles.trackOn]}>
        <View style={[styles.thumb, on && styles.thumbOn]} />
      </View>
    </Pressable>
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
});
