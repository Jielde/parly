import React from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import type { KeyValidation } from '../../services/auth/validateApiKey';
import { useUi } from '../../i18n/ui';
import { BillingHelp } from './BillingHelp';
import { KeyValidationLine } from './KeyValidationLine';
import { Button, Surface, Text, color, radius, space } from '../../ui';

// ── Step ────────────────────────────────────────────────────────────────────

function Step({
  number,
  title,
  children,
}: {
  readonly number: string;
  readonly title: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.step}>
      <View style={styles.stepHeader}>
        <View style={styles.stepNumber}>
          <Text variant="bodySmall" tone="fg">
            {number}
          </Text>
        </View>
        <Text variant="body" tone="fg" accessibilityRole="header" style={styles.stepTitle}>
          {title}
        </Text>
      </View>
      <View style={styles.stepContent}>{children}</View>
    </View>
  );
}

// ── OnboardingSteps ─────────────────────────────────────────────────────────

export interface OnboardingStepsProps {
  /** What is in the box. A draft: the screen stores it once it is verified,
   *  so typing never swaps this guide for the ordinary settings page. */
  readonly draftKey: string;
  readonly keyValidation: KeyValidation | null;
  readonly validating: boolean;
  /** The key in the box has been verified and stored. */
  readonly keyOk: boolean;
  readonly showBillingHelp: boolean;
  readonly onChangeKey: (v: string) => void;
  readonly onOpenAccount: () => void;
  readonly onOpenBilling: () => void;
  readonly onOpenKeys: () => void;
  readonly onValidate: () => void;
  readonly onStart: () => void;
  readonly inputRef: React.RefObject<TextInput | null>;
  readonly onApiInputFocus: () => void;
  readonly onApiInputBlur: () => void;
}

/**
 * The first-launch guide, in the order the work is actually done: an account,
 * then credit, then a key, then the paste. Each of the three trips to
 * Mistral's website has its own button and lands on the page its step talks
 * about — a key made before billing is switched on is the key that fails.
 */
export function OnboardingSteps({
  draftKey,
  keyValidation,
  validating,
  keyOk,
  showBillingHelp,
  onChangeKey,
  onOpenAccount,
  onOpenBilling,
  onOpenKeys,
  onValidate,
  onStart,
  inputRef,
  onApiInputFocus,
  onApiInputBlur,
}: OnboardingStepsProps): React.JSX.Element {
  const ui = useUi();
  const steps = ui.onboarding;
  const hasInput = draftKey.trim().length > 0;
  return (
    <View>
      <Text variant="body" tone="fgMuted" style={styles.onboardingIntro}>
        {steps.intro}
      </Text>

      <Step number="1" title={steps.accountTitle}>
        <Text variant="body" tone="fgMuted" style={styles.stepBody}>
          {steps.accountBody}
        </Text>
        <Button label={`${steps.accountButton}  ↗`} variant="secondary" onPress={onOpenAccount} />
      </Step>

      <Step number="2" title={steps.billingTitle}>
        <Text variant="body" tone="fgMuted" style={styles.stepBody}>
          {steps.billingBody}
        </Text>
        <Button label={`${steps.billingButton}  ↗`} variant="secondary" onPress={onOpenBilling} />
      </Step>

      <Step number="3" title={steps.keyTitle}>
        <Text variant="body" tone="fgMuted" style={styles.stepBody}>
          {steps.keyBody}
        </Text>
        <Button label={`${steps.keyButton}  ↗`} variant="secondary" onPress={onOpenKeys} />
      </Step>

      <Step number="4" title={steps.pasteTitle}>
        <Surface style={styles.inputCard}>
          {/* Deliberately NOT secureTextEntry: the user needs to see that the
              paste took the whole key — masking it as dots hides the #1
              failure of this flow (a partial clipboard grab), and an API key
              gains ~nothing from masking during entry on a personal device. */}
          <TextInput
            ref={inputRef}
            value={draftKey}
            onChangeText={onChangeKey}
            onFocus={onApiInputFocus}
            onBlur={onApiInputBlur}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            editable={!keyOk}
            style={styles.input}
            placeholder={steps.placeholder}
            placeholderTextColor={color.fgFaint}
            accessibilityLabel={steps.placeholder}
          />
        </Surface>
        <Text variant="serif" tone="fgMuted" style={styles.tip}>
          {steps.pasteTip}
        </Text>

        {/* One primary action at a time: verify until the key works, then
            start. A verified key no longer offers to be verified. */}
        {hasInput && !keyOk && (
          <View style={styles.verifyZone}>
            <Button label={steps.verify} busy={validating} onPress={onValidate} />
          </View>
        )}

        {hasInput && <KeyValidationLine state={keyValidation} validating={validating} />}

        <BillingHelp visible={hasInput && showBillingHelp} onOpenBilling={onOpenBilling} />

        {keyOk && (
          <View style={styles.successZone}>
            <Text variant="body" tone="ok" style={styles.successLine}>
              ✓  {steps.allSet}
            </Text>
            <Button label={`${steps.start}  →`} onPress={onStart} />
          </View>
        )}
      </Step>
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  onboardingIntro: {
    lineHeight: 22,
    marginBottom: space.xxl,
  },
  step: {
    marginBottom: space.xl,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: space.sm,
  },
  stepNumber: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.sm,
  },
  stepTitle: {
    flex: 1,
    fontWeight: '500',
  },
  stepContent: {
    paddingLeft: 28 + space.sm,
  },
  stepBody: {
    lineHeight: 22,
    marginBottom: space.md,
  },
  tip: {
    marginTop: space.xs,
    paddingHorizontal: 4,
  },
  inputCard: {
    paddingVertical: 4,
  },
  input: {
    color: color.fg,
    fontSize: 15,
    fontFamily: undefined,
    paddingHorizontal: space.sm,
    paddingVertical: 12,
    letterSpacing: 0.2,
  },
  verifyZone: {
    marginTop: space.md,
  },
  successZone: {
    marginTop: space.lg,
    padding: space.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.okBorder,
    backgroundColor: color.okSoft,
  },
  successLine: {
    fontWeight: '500',
    marginBottom: space.sm,
  },
});
