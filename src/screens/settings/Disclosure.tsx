import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, color, haptics, space } from '../../ui';

interface DisclosureProps {
  /** In ordinary case; set in small capitals like a section label. */
  readonly label: string;
  /** One line under the label saying whether it is worth opening. */
  readonly hint: string;
  readonly children: React.ReactNode;
}

/**
 * A section that starts closed. Settings keeps what an owner might touch in
 * the open and puts the engine choices behind this: a hairline, a label and a
 * chevron, the same small capitals as every other section so it reads as one
 * of them — only further away.
 */
export function Disclosure({ label, hint, children }: DisclosureProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.root}>
      <Pressable
        onPress={() => {
          haptics.tick();
          setOpen(v => !v);
        }}
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${hint}`}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.header, pressed && styles.headerPressed]}>
        <View style={styles.headerText}>
          <Text variant="caption" tone="fgMuted" style={styles.label}>
            {label.toUpperCase()}
          </Text>
          <Text variant="serif" tone="fgMuted" style={styles.hint}>
            {hint}
          </Text>
        </View>
        <Text variant="body" tone="fgMuted" style={styles.chevron}>
          {open ? '−' : '+'}
        </Text>
      </Pressable>
      {open && <View style={styles.body}>{children}</View>}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.hairlineStrong,
    marginBottom: space.xxl,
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
  headerText: {
    flex: 1,
  },
  label: {
    letterSpacing: 1.8,
  },
  hint: {
    marginTop: 4,
  },
  chevron: {
    fontSize: 20,
    lineHeight: 24,
    width: 32,
    textAlign: 'center',
  },
  body: {
    paddingTop: space.md,
  },
});
