import React from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { useUi } from '../../i18n/ui';
import type { KeyValidation } from '../../services/auth/validateApiKey';
import type { KeyStatus } from '../../store/settingsStore';
import { Button, Surface, Text, color, space } from '../../ui';
import { BillingHelp } from './BillingHelp';
import { KeyValidationLine } from './KeyValidationLine';
import { fieldStyles } from './fieldStyles';
import type { ConnectionCard } from './keyStatus';

interface Props {
  readonly connectionCard: ConnectionCard;
  /** The line just above the panel already gives the card's title and dot
   *  (the account row), so the card keeps only its explanation. */
  readonly statusNamedAbove: boolean;
  readonly keyStatus: KeyStatus;
  readonly keyValidation: KeyValidation | null;
  readonly validating: boolean;
  readonly showBillingHelp: boolean;
  /** The replacement box is showing: asked for, or opened by a refused key. */
  readonly showKeyForm: boolean;
  /** The owner pressed "Change key" (so there is a key to go back to). */
  readonly editingKey: boolean;
  readonly draftKey: string;
  readonly inputRef: React.RefObject<TextInput | null>;
  readonly onInputFocus: () => void;
  readonly onInputBlur: () => void;
  readonly onChangeDraft: (next: string) => void;
  /** Verify what is in the box and, if it is good, replace the stored key. */
  readonly onVerifyDraft: () => void;
  /** Check the stored key again. */
  readonly onValidateKey: () => void;
  readonly onStartEditingKey: () => void;
  readonly onCancelEditingKey: () => void;
  readonly onOpenBilling: () => void;
  readonly onOpenKeys: () => void;
}

/**
 * Everything about the Mistral account, in one piece: the status card, the
 * verdict of the last check, where billing is fixed, and either the two
 * everyday actions or the box for a replacement key. The page shows it at
 * the top when the key needs attention and inside a row when it does not,
 * never both, so there is one key box. It only draws: what a typed key may
 * replace, and when, is decided by the screen (see keyStatus).
 */
export function AccountPanel({
  connectionCard,
  statusNamedAbove,
  keyStatus,
  keyValidation,
  validating,
  showBillingHelp,
  showKeyForm,
  editingKey,
  draftKey,
  inputRef,
  onInputFocus,
  onInputBlur,
  onChangeDraft,
  onVerifyDraft,
  onValidateKey,
  onStartEditingKey,
  onCancelEditingKey,
  onOpenBilling,
  onOpenKeys,
}: Props): React.JSX.Element {
  const ui = useUi();
  const draftEmpty = draftKey.trim() === '';

  return (
    <View>
      <Surface style={styles.connectedCard}>
        {statusNamedAbove ? (
          <Text variant="bodySmall" tone="fgMuted">
            {connectionCard.subtitle}
          </Text>
        ) : (
          <View style={styles.connectedRow}>
            <View style={[styles.connectedDot, { backgroundColor: color[connectionCard.tone] }]} />
            <View style={styles.flex}>
              <Text variant="body" tone="fg">{connectionCard.title}</Text>
              <Text variant="bodySmall" tone="fgMuted">
                {connectionCard.subtitle}
              </Text>
            </View>
          </View>
        )}
      </Surface>

      <KeyValidationLine state={keyValidation} validating={validating} />
      <BillingHelp visible={showBillingHelp} onOpenBilling={onOpenBilling} />

      {showKeyForm ? (
        <View style={styles.keyForm}>
          <Text variant="bodySmall" tone="fgMuted" style={styles.keyFormHint}>
            {ui.key.editHint}
          </Text>
          <Surface style={fieldStyles.card}>
            <TextInput
              ref={inputRef}
              value={draftKey}
              onChangeText={onChangeDraft}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
              // The keyboard's own key does what the button under the box
              // does, for a key typed or corrected by hand.
              returnKeyType="done"
              onSubmitEditing={() => {
                // Not while a check is running: a pasted key starts one by
                // itself, and the button below is inert then too.
                if (!draftEmpty && !validating) onVerifyDraft();
              }}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              style={fieldStyles.input}
              placeholder={ui.key.newKeyPlaceholder}
              placeholderTextColor={color.fgFaint}
              accessibilityLabel={ui.key.newKeyPlaceholder}
            />
          </Surface>
          <View style={styles.stack}>
            <Button
              label={ui.key.verifyAndReplace}
              busy={validating}
              disabled={draftEmpty}
              onPress={onVerifyDraft}
            />
            <Button
              label={`${ui.key.openKeys}  ↗`}
              variant="secondary"
              onPress={onOpenKeys}
            />
            {/* A rejected key opens this form by itself; there is
                then nothing to go back to but checking it again. */}
            {editingKey ? (
              <Button
                label={ui.key.keepCurrent}
                variant="ghost"
                onPress={onCancelEditingKey}
              />
            ) : (
              <Button
                label={ui.key.check}
                variant="ghost"
                disabled={validating}
                onPress={onValidateKey}
              />
            )}
          </View>
        </View>
      ) : (
        <View style={styles.stack}>
          {/* A key nothing has checked yet: checking it is the one thing the
              card above asks for, so it is the filled button. */}
          <Button
            label={ui.key.check}
            variant={keyStatus === 'unvalidated' ? 'primary' : 'secondary'}
            busy={validating}
            onPress={onValidateKey}
          />
          <Button label={ui.key.change} variant="ghost" onPress={onStartEditingKey} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  connectedCard: {
    paddingHorizontal: space.md,
    paddingVertical: space.md,
  },
  connectedRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  connectedDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: space.sm,
  },
  // One column of full-width buttons: the same shape for every action on the
  // page, the most likely one on top.
  stack: {
    marginTop: space.md,
    gap: space.xs,
  },
  keyForm: {
    marginTop: space.md,
  },
  keyFormHint: {
    marginBottom: space.sm,
    paddingHorizontal: space.xxs,
  },
});
