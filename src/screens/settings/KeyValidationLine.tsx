import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { KeyValidation } from '../../services/auth/validateApiKey';
import { useUi } from '../../i18n/ui';
import { Text, color, space } from '../../ui';
import { validationLineFor } from './keyStatus';

interface Props {
  readonly state: KeyValidation | null;
  readonly validating: boolean;
}

/**
 * The verdict of a key check: a coloured dot and one plain sentence, on a row
 * of its own so the longest of them has the full width to wrap in. Which
 * sentence is `validationLineFor`; nothing is rendered before the first check.
 */
export function KeyValidationLine({ state, validating }: Props): React.JSX.Element | null {
  const ui = useUi();
  const line = validationLineFor(state, validating, ui);
  if (line === null) return null;
  return (
    <View style={styles.line} accessibilityLiveRegion="polite">
      <View style={[styles.dot, { backgroundColor: color[line.tone] }]} />
      <Text variant="bodySmall" tone={line.tone} style={styles.text}>
        {line.text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: space.sm,
    paddingHorizontal: 4,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    // Centres the dot on the first line of text (19 pt line height).
    marginTop: 6,
    marginRight: space.xs,
  },
  text: {
    flex: 1,
  },
});
