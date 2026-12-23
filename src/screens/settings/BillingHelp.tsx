import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useUi } from '../../i18n/ui';
import { Button, Text, space } from '../../ui';

interface Props {
  /** `needsBillingHelp(...)`: the caller knows which key it is talking about. */
  readonly visible: boolean;
  readonly onOpenBilling: () => void;
}

/**
 * Where a key with no API access is fixed. Mistral's Free mode creates keys
 * that pass every check except actually being used, and the fix is on
 * Mistral's website, not here — so the sentence comes with the button that
 * goes there. Rendered wherever a key is verified: the setup guide, the
 * account section and the change-key form.
 */
export function BillingHelp({ visible, onOpenBilling }: Props): React.JSX.Element | null {
  const ui = useUi();
  if (!visible) return null;
  return (
    <View style={styles.billingHelp}>
      <Text variant="bodySmall" tone="fgMuted" style={styles.text}>
        {ui.key.billingHelp}
      </Text>
      <Button label={`${ui.key.openBilling}  ↗`} variant="secondary" onPress={onOpenBilling} />
    </View>
  );
}

const styles = StyleSheet.create({
  billingHelp: {
    marginTop: space.sm,
  },
  text: {
    lineHeight: 20,
    marginBottom: space.sm,
    paddingHorizontal: 4,
  },
});
