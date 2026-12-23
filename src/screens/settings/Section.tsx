import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, space } from '../../ui';

interface SectionProps {
  /** In ordinary case; the section sets it in small capitals. */
  readonly label: string;
  readonly children: React.ReactNode;
}

export function Section({ label, children }: SectionProps): React.JSX.Element {
  return (
    <View style={styles.section}>
      <Text
        variant="caption"
        tone="fgMuted"
        accessibilityRole="header"
        style={styles.sectionLabel}>
        {label.toUpperCase()}
      </Text>
      <View>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginBottom: space.xxl,
  },
  sectionLabel: {
    marginBottom: space.sm,
    letterSpacing: 1.8,
  },
});
