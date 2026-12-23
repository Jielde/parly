// SettingsScreen — the owner's page, in the app language.
//
// Two faces. Opened without a key it is the setup guide (account, credit,
// key, paste), and it stays the guide until the screen is left, however much
// is typed: the guide is where "Verify key" and "Start talking" live. Opened
// with a key it is the settings page, ordered by how often an owner needs
// each thing: app language, the Mistral account, the names, then the engine
// choices folded away under "Advanced", and erasing the history last.

import React, { useEffect, useRef, useState } from 'react';
import {
  Dimensions,
  Keyboard,
  Linking,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  STT_MODELS,
  TRANSCRIPTION_MODES,
  TRANSLATION_MODELS,
  useSettingsStore,
} from '../store/settingsStore';
import { formatPeople, parsePeople } from '../app/names';
import { useConversationStore } from '../store/conversationStore';
import { validateMistralApiKey, type KeyValidation } from '../services/auth/validateApiKey';
import { log } from '../services/log/logStore';
import { formatLongDate, useUi, useUiLanguage } from '../i18n/ui';
import type { RootStackParamList } from '../navigation/types';
import {
  Button,
  DuskBackdrop,
  Surface,
  Text,
  color,
  haptics,
  space,
} from '../ui';
import { AppLanguageChips } from './settings/AppLanguageSelector';
import { BillingHelp } from './settings/BillingHelp';
import { ChoiceRows } from './settings/ChoiceRows';
import { ConfirmAction } from './settings/ConfirmAction';
import { Disclosure } from './settings/Disclosure';
import { KeyValidationLine } from './settings/KeyValidationLine';
import { OnboardingSteps } from './settings/OnboardingSteps';
import { Section } from './settings/Section';
import {
  connectionCardFor,
  draftKeyOutcome,
  keyStatusAfter,
  looksLikePaste,
  needsBillingHelp,
  statusOfStoredKey,
} from './settings/keyStatus';

// The three pages of Mistral's website the owner is sent to, in the order the
// guide needs them. All three sit behind Mistral's login, which sends the
// visitor on to the page asked for once signed in.
const MISTRAL_ACCOUNT_URL = 'https://console.mistral.ai/';
const MISTRAL_BILLING_URL = 'https://admin.mistral.ai/organization/billing';
const MISTRAL_KEYS_URL = 'https://console.mistral.ai/api-keys';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

export function SettingsScreen({ navigation }: Props): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const ui = useUi();
  const uiLanguage = useUiLanguage();
  const apiKey = useSettingsStore(s => s.mistralApiKey);
  const keyStatus = useSettingsStore(s => s.keyStatus);
  const setApiKey = useSettingsStore(s => s.setMistralApiKey);
  const setKeyStatus = useSettingsStore(s => s.setKeyStatus);
  const translationModel = useSettingsStore(s => s.translationModel);
  const setTranslationModel = useSettingsStore(s => s.setTranslationModel);
  const transcriptionMode = useSettingsStore(s => s.transcriptionMode);
  const setTranscriptionMode = useSettingsStore(s => s.setTranscriptionMode);
  const sttModel = useSettingsStore(s => s.sttModel);
  const setSttModel = useSettingsStore(s => s.setSttModel);
  const people = useSettingsStore(s => s.people);
  const setPeople = useSettingsStore(s => s.setPeople);
  const clearConversation = useConversationStore(s => s.clear);

  // Decided once, when the screen opens. Deciding it on "is there a key right
  // now" took the guide away at the first pasted character — before anyone
  // could press Verify — and deciding it on "is the key valid" would throw an
  // owner whose key later fails back into the welcome page, away from every
  // other setting.
  const [onboarding] = useState(() => apiKey.trim() === '');

  // Committed on blur, not on every keystroke: each commit rebuilds the name
  // index and re-configures the pipeline, and neither is anyone's business
  // halfway through typing a name.
  const [draftPeople, setDraftPeople] = useState(() => formatPeople(people));

  // The settings store hydrates from disk asynchronously, so the first render
  // of this screen can carry the defaults rather than the saved list.
  // Without this the field would show the wrong names and — worse — blurring
  // it would commit them over the saved ones.
  useEffect(() => {
    setDraftPeople(formatPeople(people));
  }, [people]);

  const [keyValidation, setKeyValidation] = useState<KeyValidation | null>(null);
  const [validating, setValidating] = useState(false);
  // A key being typed is a draft, in the guide and in "change key" alike. It
  // reaches the store only through `draftKeyOutcome`, so a working key is
  // never traded for a worse one and a single tap can never strand the user
  // keyless — Mistral's console never re-shows an existing key.
  const [editingKey, setEditingKey] = useState(false);
  const [draftKey, setDraftKey] = useState('');
  const draftKeyRef = useRef('');
  // A paste in the guide that nothing has stored or refused yet. Kept if the
  // owner walks away without pressing Verify: see the unmount effect.
  const unsavedDraftRef = useRef('');
  const [historyCleared, setHistoryCleared] = useState(false);

  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const inputFocusedRef = useRef(false);
  const scrollYRef = useRef(0);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', e => {
      if (!inputFocusedRef.current || !inputRef.current || !scrollRef.current) return;
      const kbHeight = e.endCoordinates.height;
      inputRef.current.measure((_fx, _fy, _w, h, _px, py) => {
        const screenHeight = Dimensions.get('window').height;
        const inputBottom = py + h;
        const visibleBottom = screenHeight - kbHeight;
        const breathing = 120;
        if (inputBottom > visibleBottom - breathing) {
          const delta = inputBottom - (visibleBottom - breathing);
          scrollRef.current?.scrollTo({
            y: scrollYRef.current + delta,
            animated: true,
          });
        }
      });
    });
    return () => showSub.remove();
  }, []);

  // Leaving the guide with a key in the box that was never verified: keep it,
  // unverified, exactly as the app always did. The conversation screen checks
  // an unverified key by itself in the background, so the owner who pastes
  // and goes straight back is not made to start again.
  useEffect(() => {
    return () => {
      const unsaved = unsavedDraftRef.current.trim();
      const settings = useSettingsStore.getState();
      if (unsaved !== '' && settings.mistralApiKey.trim() === '') {
        settings.setMistralApiKey(unsaved);
      }
    };
  }, []);

  const onApiInputFocus = () => { inputFocusedRef.current = true; };
  const onApiInputBlur = () => { inputFocusedRef.current = false; };

  const noteUnexpectedAnswer = (result: KeyValidation) => {
    // The reader gets "try again in a minute"; the number goes where whoever
    // is asked to look into it will find it.
    if (result.status === 'unknown') {
      log.warn(`[settings] key check answered HTTP ${result.httpStatus}`);
    }
  };

  /** Validate the stored key ("Check the key"). */
  const onValidateKey = async () => {
    setValidating(true);
    setKeyValidation(null);
    try {
      const result = await validateMistralApiKey(apiKey);
      noteUnexpectedAnswer(result);
      setKeyValidation(result);
      // A verdict about the key or its account moves the status, so the card
      // above never contradicts the line below; network/unknown leave it alone.
      setKeyStatus(keyStatusAfter(result, useSettingsStore.getState().keyStatus));
      if (result.status === 'ok') haptics.tick();
      else haptics.error();
    } finally {
      setValidating(false);
    }
  };

  const changeDraft = (next: string) => {
    draftKeyRef.current = next;
    setDraftKey(next);
  };

  /** Validate a typed key; store it only as `draftKeyOutcome` allows. */
  const validateDraft = async (candidate: string) => {
    setValidating(true);
    setKeyValidation(null);
    try {
      const result = await validateMistralApiKey(candidate);
      // The box was edited while Mistral was answering: this verdict is about
      // text that is no longer there.
      if (draftKeyRef.current.trim() !== candidate.trim()) return;
      noteUnexpectedAnswer(result);
      setKeyValidation(result);
      const stored = useSettingsStore.getState();
      const storeAs = draftKeyOutcome(
        result,
        statusOfStoredKey(stored.mistralApiKey, stored.keyStatus),
      );
      // Stored below, or refused: either way it is no longer "unsaved". Only
      // a key nobody could check, held back to protect one already in use,
      // stays in the box — and there is then a stored key, so leaving the
      // screen does not put it in either.
      unsavedDraftRef.current = '';
      if (storeAs !== null) {
        setApiKey(candidate.trim());
        setKeyStatus(storeAs);
        // The guide keeps the key in view next to its verdict; the settings
        // page folds the form away, since the card now speaks for this key.
        if (!onboarding) {
          setEditingKey(false);
          changeDraft('');
        }
      }
      if (result.status === 'ok') haptics.tick();
      else haptics.error();
    } finally {
      setValidating(false);
    }
  };

  // validateMistralApiKey answers with a verdict for every failure it knows;
  // anything else has nothing to tell the reader and must not go unhandled.
  const verifyDraft = (candidate: string) => {
    validateDraft(candidate).catch((err) => {
      log.warn('[settings] key check failed', String(err));
    });
  };

  const onChangeDraft = (next: string) => {
    const previous = draftKeyRef.current;
    changeDraft(next);
    setKeyValidation(null);
    if (onboarding) unsavedDraftRef.current = next;
    // A paste is a finished key: check it without waiting to be asked.
    if (!validating && looksLikePaste(previous, next)) verifyDraft(next);
  };

  const onStartEditingKey = () => {
    changeDraft('');
    setKeyValidation(null);
    setEditingKey(true);
  };

  const onCancelEditingKey = () => {
    setEditingKey(false);
    changeDraft('');
    setKeyValidation(null);
  };

  // Erases, and stays: the owner asked a question and gets the answer here,
  // not a screen that closed under their finger.
  const onClearHistory = () => {
    clearConversation();
    setHistoryCleared(true);
  };

  const openMistral = (url: string) => {
    Linking.openURL(url).catch((err) => {
      log.warn('[settings] could not open Mistral website', String(err));
    });
  };

  const onStartConversation = () => {
    haptics.done();
    navigation.goBack();
  };

  const keyOk = keyValidation?.status === 'ok';
  const connectionCard = connectionCardFor(keyStatus, ui);
  // A rejected key gets its replacement box without being asked for it: the
  // card says "paste a new key below", so there has to be a below.
  const showKeyForm = editingKey || keyStatus === 'invalid';
  const showBillingHelp = needsBillingHelp(keyValidation, validating, keyStatus);
  const draftEmpty = draftKey.trim() === '';

  return (
    <View style={styles.root}>
      <DuskBackdrop />
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + space.xxl + 280 },
        ]}
        onScroll={e => {
          scrollYRef.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled">
          {/* HEADER */}
          <View style={styles.header}>
            <View style={styles.eyebrowRow}>
              <View style={[styles.eyebrowDot, { backgroundColor: color.accentB }]} />
              <Text variant="caption" tone="fgGhost" style={styles.eyebrow}>
                PARLY
              </Text>
              <View style={[styles.eyebrowDot, { backgroundColor: color.accentA }]} />
            </View>
            <Text variant="serifHero" tone="fg" accessibilityRole="header">
              {onboarding ? ui.settings.welcomeTitle : ui.settings.title}
            </Text>
            <Text variant="serif" tone="fgMuted" style={styles.subhead}>
              {onboarding ? ui.settings.welcomeSubtitle : ui.settings.subtitle}
            </Text>
          </View>

          {/* The first thing on either face: whoever cannot read this page
              must be able to change that before anything else. */}
          <Section label={ui.appLanguage.title}>
            <AppLanguageChips />
          </Section>

          {onboarding ? (
            <View style={styles.guide}>
              <OnboardingSteps
                draftKey={draftKey}
                keyValidation={keyValidation}
                validating={validating}
                keyOk={keyOk}
                showBillingHelp={showBillingHelp}
                onChangeKey={onChangeDraft}
                onOpenAccount={() => openMistral(MISTRAL_ACCOUNT_URL)}
                onOpenBilling={() => openMistral(MISTRAL_BILLING_URL)}
                onOpenKeys={() => openMistral(MISTRAL_KEYS_URL)}
                onValidate={() => verifyDraft(draftKey)}
                onStart={onStartConversation}
                inputRef={inputRef}
                onApiInputFocus={onApiInputFocus}
                onApiInputBlur={onApiInputBlur}
              />
              {/* A key check that fails is exactly when somebody helping from
                  afar asks for the log, and this face has no "Advanced". */}
              <View style={styles.guideLogs}>
                <Button
                  label={ui.settings.logs}
                  variant="ghost"
                  onPress={() => navigation.navigate('Logs')}
                />
                <Text variant="serif" tone="fgMuted" style={styles.hintLine}>
                  {ui.settings.logsHint}
                </Text>
              </View>
            </View>
          ) : (
            <>
              <Section label={ui.settings.account}>
                <Surface style={styles.connectedCard}>
                  <View style={styles.connectedRow}>
                    <View style={[styles.connectedDot, { backgroundColor: color[connectionCard.tone] }]} />
                    <View style={styles.flex}>
                      <Text variant="body" tone="fg">{connectionCard.title}</Text>
                      <Text variant="bodySmall" tone="fgMuted">
                        {connectionCard.subtitle}
                      </Text>
                    </View>
                  </View>
                </Surface>

                <KeyValidationLine state={keyValidation} validating={validating} />
                <BillingHelp
                  visible={showBillingHelp}
                  onOpenBilling={() => openMistral(MISTRAL_BILLING_URL)}
                />

                {showKeyForm ? (
                  <View style={styles.keyForm}>
                    <Text variant="bodySmall" tone="fgMuted" style={styles.keyFormHint}>
                      {ui.key.editHint}
                    </Text>
                    <Surface style={styles.inputCard}>
                      <TextInput
                        ref={inputRef}
                        value={draftKey}
                        onChangeText={onChangeDraft}
                        onFocus={onApiInputFocus}
                        onBlur={onApiInputBlur}
                        autoCapitalize="none"
                        autoCorrect={false}
                        spellCheck={false}
                        style={styles.input}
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
                        onPress={() => verifyDraft(draftKey)}
                      />
                      <Button
                        label={`${ui.key.openKeys}  ↗`}
                        variant="secondary"
                        onPress={() => openMistral(MISTRAL_KEYS_URL)}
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
                    <Button
                      label={ui.key.check}
                      variant="secondary"
                      busy={validating}
                      onPress={onValidateKey}
                    />
                    <Button label={ui.key.change} variant="ghost" onPress={onStartEditingKey} />
                  </View>
                )}
              </Section>

              <Section label={ui.settings.conversation}>
                <Surface style={styles.inputCard}>
                  <TextInput
                    value={draftPeople}
                    onChangeText={setDraftPeople}
                    onBlur={() => setPeople(parsePeople(draftPeople))}
                    onSubmitEditing={() => setPeople(parsePeople(draftPeople))}
                    autoCapitalize="words"
                    autoCorrect={false}
                    spellCheck={false}
                    multiline
                    style={styles.input}
                    placeholder={ui.settings.namesPlaceholder}
                    placeholderTextColor={color.fgFaint}
                    accessibilityLabel={ui.settings.namesLabel}
                  />
                </Surface>
                <Text variant="serif" tone="fgMuted" style={styles.hintLine}>
                  {ui.settings.namesHint}
                </Text>
              </Section>

              <Disclosure label={ui.settings.advanced} hint={ui.settings.advancedHint}>
                <Section label={ui.settings.translation}>
                  <ChoiceRows
                    choices={TRANSLATION_MODELS.map(m => ({
                      id: m.id,
                      label: ui.settings.translationChoices[m.id],
                      detail: m.name,
                    }))}
                    selectedId={translationModel}
                    onSelect={setTranslationModel}
                  />
                </Section>

                <Section label={ui.settings.listening}>
                  <ChoiceRows
                    choices={TRANSCRIPTION_MODES.map(m => ({
                      id: m.id,
                      label: ui.settings.listeningChoices[m.id],
                      detail: ui.settings.listeningDetails[m.id],
                    }))}
                    selectedId={transcriptionMode}
                    onSelect={setTranscriptionMode}
                  />
                </Section>

                <Section label={ui.settings.engine}>
                  <ChoiceRows
                    choices={STT_MODELS.map(m => ({
                      id: m.id,
                      label:
                        m.retires === null ? ui.settings.engineCurrent : ui.settings.enginePrevious,
                      detail:
                        m.retires === null
                          ? m.name
                          : `${m.name}  ·  ${ui.settings.retires(formatLongDate(m.retires, uiLanguage))}`,
                    }))}
                    selectedId={sttModel}
                    onSelect={setSttModel}
                  />
                  <Text variant="serif" tone="fgMuted" style={styles.hintLine}>
                    {ui.settings.engineHint}
                  </Text>
                </Section>

                <Button
                  label={ui.settings.logs}
                  variant="secondary"
                  onPress={() => navigation.navigate('Logs')}
                />
                <Text variant="serif" tone="fgMuted" style={styles.hintLine}>
                  {ui.settings.logsHint}
                </Text>
              </Disclosure>

              <Section label={ui.settings.history}>
                {historyCleared ? (
                  <Text
                    variant="bodySmall"
                    tone="fgMuted"
                    accessibilityLiveRegion="polite"
                    style={styles.cleared}>
                    {ui.settings.historyCleared}
                  </Text>
                ) : (
                  <ConfirmAction
                    label={ui.settings.clearHistory}
                    question={ui.settings.clearHistoryQuestion}
                    detail={ui.settings.clearHistoryDetail}
                    confirmLabel={ui.settings.clearHistoryConfirm}
                    cancelLabel={ui.settings.cancel}
                    onConfirm={onClearHistory}
                  />
                )}
              </Section>
            </>
          )}

          <Text variant="serif" tone="fgGhost" style={styles.versionTag}>
            PARLY
          </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  hintLine: { marginTop: space.sm, lineHeight: 19, paddingHorizontal: 4 },
  guideLogs: { marginTop: space.xl },
  flex: { flex: 1 },
  content: {
    paddingHorizontal: space.xl,
    paddingTop: space.lg,
  },
  header: {
    paddingTop: space.md,
    paddingBottom: space.xxl,
  },
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: space.md,
  },
  eyebrowDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
    marginHorizontal: 8,
    opacity: 0.85,
  },
  eyebrow: {
    letterSpacing: 2.4,
  },
  subhead: {
    marginTop: space.md,
    paddingRight: space.xl,
    lineHeight: 20,
  },
  guide: {
    marginBottom: space.xxl,
  },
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
    paddingHorizontal: 4,
  },
  inputCard: {
    paddingVertical: 4,
  },
  input: {
    color: color.fg,
    fontSize: 15,
    paddingHorizontal: space.sm,
    paddingVertical: 12,
    letterSpacing: 0.2,
  },
  cleared: {
    paddingHorizontal: 4,
    paddingVertical: space.sm,
  },
  versionTag: {
    textAlign: 'center',
    marginTop: space.lg,
    opacity: 0.45,
  },
});
