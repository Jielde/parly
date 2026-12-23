import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import {
  UI_LANGUAGES,
  uiLanguageEndonym,
  useUi,
  useUiLanguage,
  type AppLanguage,
} from '../../i18n/ui';
import { useSettingsStore } from '../../store/settingsStore';
import { Text, color, haptics, radius, space } from '../../ui';

// The language of the app's own screens — not of either speaker. Two pieces,
// both reading and writing the one saved choice:
//
//   AppLanguageChips    every shipped language as a chip, each written in its
//                       own script (someone who cannot read the current
//                       language must still find theirs), plus "Automatic".
//   AppLanguageTrigger  the small pill, on the first screen and beside the
//                       settings title, that shows the current language and
//                       opens the chips.

/** Stands where a flag would for "follow the phone's language". */
const SYSTEM_GLYPH = '🌐';

interface ChipsProps {
  /** Called after a choice, so a caller that opened the chips can close them. */
  readonly onChosen?: () => void;
}

export function AppLanguageChips({ onChosen }: ChipsProps): React.JSX.Element {
  const ui = useUi();
  const choice = useSettingsStore(s => s.appLanguage);
  const setAppLanguage = useSettingsStore(s => s.setAppLanguage);

  const choices: ReadonlyArray<{ id: AppLanguage; flag: string; label: string; spoken: string }> = [
    {
      id: 'system',
      flag: SYSTEM_GLYPH,
      label: ui.appLanguage.system,
      spoken: `${ui.appLanguage.system}. ${ui.appLanguage.systemDetail}`,
    },
    ...UI_LANGUAGES.map(l => ({ id: l.code, flag: l.flag, label: l.endonym, spoken: l.endonym })),
  ];

  return (
    <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={ui.appLanguage.title}>
      {choices.map(c => {
        const selected = c.id === choice;
        return (
          <Pressable
            key={c.id}
            onPress={() => {
              haptics.tick();
              setAppLanguage(c.id);
              onChosen?.();
            }}
            accessibilityRole="radio"
            accessibilityLabel={c.spoken}
            accessibilityState={{ selected }}
            style={styles.chipHit}>
            {({ pressed }) => (
              <View
                style={[
                  styles.chip,
                  selected && styles.chipSelected,
                  pressed && styles.chipPressed,
                ]}>
                <Text variant="bodySmall" style={styles.flag}>
                  {c.flag}
                </Text>
                <Text variant="bodySmall" tone={selected ? 'fg' : 'fgMuted'}>
                  {c.label}
                </Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

interface TriggerProps {
  readonly open: boolean;
  readonly onPress: () => void;
}

export function AppLanguageTrigger({ open, onPress }: TriggerProps): React.JSX.Element {
  const ui = useUi();
  const code = useUiLanguage();
  const endonym = uiLanguageEndonym(code);
  const flag = UI_LANGUAGES.find(l => l.code === code)?.flag ?? SYSTEM_GLYPH;
  return (
    <Pressable
      onPress={() => {
        haptics.tick();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={ui.appLanguage.current(endonym)}
      accessibilityState={{ expanded: open }}
      style={styles.triggerHit}>
      {({ pressed }) => (
        <View style={[styles.chip, pressed && styles.chipPressed]}>
          <Text variant="bodySmall" style={styles.flag}>
            {flag}
          </Text>
          <Text variant="bodySmall" tone="fgMuted">
            {endonym}
          </Text>
          <Text variant="bodySmall" tone="fgMuted" style={styles.triggerArrow}>
            {open ? '▴' : '▾'}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    // The chips' own touch padding supplies the vertical gap.
    columnGap: space.xs,
    marginHorizontal: -2,
  },
  // The drawn chip is 36 tall at the ordinary font size; the box that takes the finger is 48.
  chipHit: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  triggerHit: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    // At least 36, and taller when the font size setting asks for it.
    minHeight: 36,
    paddingVertical: 6,
    paddingHorizontal: space.sm,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: color.hairlineStrong,
  },
  chipSelected: {
    backgroundColor: color.surface3,
    borderColor: color.ok,
  },
  chipPressed: {
    backgroundColor: color.surface2,
  },
  flag: {
    marginRight: space.xs,
  },
  triggerArrow: {
    marginLeft: space.xxs,
  },
});
