import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, Surface, Text, color, haptics, space } from '../../ui';

interface ConfirmActionProps {
  /** The button that starts it ("Clear history"). */
  readonly label: string;
  readonly question: string;
  /** What will be lost, in one sentence. */
  readonly detail: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly onConfirm: () => void;
  /** Called once the question is asked, so a page can scroll it into view. */
  readonly onAsk?: () => void;
}

/**
 * A destructive action that asks first. The first press changes nothing: it
 * opens the question in place, in the app's own style, with the way out
 * (cancel) drawn as large as the way through. Only the second, deliberate
 * press runs `onConfirm` — and nothing here navigates, so the person stays
 * where they were and sees what happened.
 */
export function ConfirmAction({
  label,
  question,
  detail,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onAsk,
}: ConfirmActionProps): React.JSX.Element {
  const [asking, setAsking] = useState(false);

  if (!asking) {
    return (
      <Button
        label={label}
        variant="danger"
        onPress={() => {
          setAsking(true);
          onAsk?.();
        }}
      />
    );
  }
  return (
    <Surface style={styles.card} accessibilityRole="alert">
      <Text variant="body" tone="fg">
        {question}
      </Text>
      <Text variant="bodySmall" tone="fgMuted" style={styles.detail}>
        {detail}
      </Text>
      <View style={styles.actions}>
        <View style={styles.action}>
          <Button label={cancelLabel} variant="secondary" onPress={() => setAsking(false)} />
        </View>
        <View style={styles.action}>
          <Button
            label={confirmLabel}
            variant="danger"
            onPress={() => {
              haptics.done();
              setAsking(false);
              onConfirm();
            }}
          />
        </View>
      </View>
    </Surface>
  );
}

const styles = StyleSheet.create({
  card: {
    borderColor: color.errorBorder,
  },
  detail: {
    marginTop: space.xxs,
  },
  actions: {
    flexDirection: 'row',
    gap: space.sm,
    marginTop: space.md,
  },
  action: {
    flex: 1,
  },
});
