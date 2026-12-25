import React from 'react';
import { StyleSheet, View } from 'react-native';
import { secondGuestLanguage } from '../../app/guestLanguage';
import { getLanguage } from '../../app/languages';
import { languageNameIn, useUi } from '../../i18n/ui';
import { useSettingsStore } from '../../store/settingsStore';
import { Button, Text, space } from '../../ui';
import { SettingRow } from './SettingRow';

interface Props {
  /** Opens the language list, which the screen owns: it covers the page. */
  readonly onChoose: () => void;
}

/**
 * "The other person may also speak": the second language of a guest who
 * switches between two. Shown as none when the saved one is already a language
 * of the conversation, since the pipeline then ignores it as well.
 */
export function SecondLanguage({ onChoose }: Props): React.JSX.Element {
  const ui = useUi();
  const owner = useSettingsStore(s => s.personA.language);
  const guest = useSettingsStore(s => s.personB.language);
  const configured = useSettingsStore(s => s.guestSecondLanguage);
  const setConfigured = useSettingsStore(s => s.setGuestSecondLanguage);
  const active = secondGuestLanguage(configured, owner, guest);

  return (
    <View>
      <SettingRow
        first
        label={ui.settings.secondLanguage.label}
        value={
          active === null
            ? ui.settings.secondLanguage.none
            : `${getLanguage(active).emoji} ${languageNameIn(ui, active)}`
        }
        onPress={onChoose}
      />
      <Text variant="serif" tone="fgMuted" style={styles.hint}>
        {ui.settings.secondLanguage.hint}
      </Text>
      {active !== null && (
        <Button
          label={ui.settings.secondLanguage.remove}
          variant="ghost"
          onPress={() => setConfigured('')}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  hint: { marginTop: space.sm, lineHeight: 19 },
});
