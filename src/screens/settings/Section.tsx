import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, color, space } from '../../ui';
import { SectionGlyph, type SectionGlyphName } from './SectionGlyph';

interface SectionProps {
  /** In ordinary case; the section sets it in small capitals. */
  readonly label: string;
  /** A small line drawing before the caption, decorative. */
  readonly glyph?: SectionGlyphName;
  readonly children: React.ReactNode;
}

export function Section({ label, glyph, children }: SectionProps): React.JSX.Element {
  return (
    <View style={styles.section}>
      <View style={styles.head}>
        {glyph !== undefined && <SectionGlyph name={glyph} />}
        {/* Spoken as the word itself, not as a run of capitals. */}
        <Text
          variant="caption"
          tone="fgMuted"
          accessibilityRole="header"
          accessibilityLabel={label}
          style={styles.sectionLabel}>
          {label.toUpperCase()}
        </Text>
      </View>
      <View>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  // A hairline above each caption separates one group from the next.
  section: {
    marginBottom: space.xl,
    paddingTop: space.lg,
    borderTopWidth: StyleSheet.hairlineWidth * 2,
    borderTopColor: color.hairlineStrong,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: space.sm,
  },
  // Takes the rest of the line, so a long caption wraps beside the glyph.
  sectionLabel: {
    flex: 1,
    letterSpacing: 1.8,
  },
});
