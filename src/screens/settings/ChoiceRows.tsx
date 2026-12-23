import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text, color, haptics, radius, space } from '../../ui';

interface Choice<Id extends string> {
  readonly id: Id;
  /** What choosing this does, in the reader's words. */
  readonly label: string;
  /** Small print under the label: the product name behind the choice, or a
   *  line on what it costs. */
  readonly detail?: string;
}

interface ChoiceRowsProps<Id extends string> {
  /** What is being chosen, spoken once for the whole group. */
  readonly groupLabel: string;
  readonly choices: ReadonlyArray<Choice<Id>>;
  readonly selectedId: Id;
  readonly onSelect: (id: Id) => void;
}

/** A pick-one list. Settings has several of them, and they should not be able
 *  to look or announce themselves differently from one another. */
export function ChoiceRows<Id extends string>({
  groupLabel,
  choices,
  selectedId,
  onSelect,
}: ChoiceRowsProps<Id>): React.JSX.Element {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={groupLabel}>
      {choices.map(choice => {
        const selected = choice.id === selectedId;
        return (
          <Pressable
            key={choice.id}
            onPress={() => {
              haptics.tick();
              onSelect(choice.id);
            }}
            accessibilityRole="radio"
            accessibilityLabel={
              choice.detail === undefined ? choice.label : `${choice.label}. ${choice.detail}`
            }
            accessibilityState={{ selected }}
            style={({ pressed }) => [
              styles.row,
              pressed && styles.rowPressed,
              selected && styles.rowSelected,
            ]}>
            <View style={[styles.radio, selected && styles.radioSelected]} />
            <View style={styles.text}>
              <Text variant="body" tone={selected ? 'fg' : 'fgMuted'}>
                {choice.label}
              </Text>
              {choice.detail !== undefined && (
                <Text variant="serif" tone="fgMuted" style={styles.detail}>
                  {choice.detail}
                </Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: 12,
    minHeight: 48,
    borderRadius: radius.md,
    marginBottom: 2,
  },
  rowPressed: {
    backgroundColor: color.surface2,
  },
  rowSelected: {
    backgroundColor: color.surface1,
  },
  radio: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: color.hairlineStrong,
    marginRight: space.sm,
  },
  radioSelected: {
    borderColor: color.ok,
    backgroundColor: color.ok,
  },
  // Lets a long label wrap inside the row instead of running off its edge.
  text: { flex: 1 },
  detail: { marginTop: 2 },
});
