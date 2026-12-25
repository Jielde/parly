// SettingsScreen — the owner's page, in the app language.
//
// Two faces. Opened without a key it is the setup guide (account, credit,
// key, paste), and it stays the guide until the screen is left, however much
// is typed: the guide is where "Verify key" and "Start talking" live. Opened
// with a key it is the settings page: one page, one scroll, ordered by when
// each thing is needed, every section under its own caption and pictogram.
// What is touched just before a conversation comes first and stays open: the
// names, then the earphone switch. What is set once is a row that says how it
// stands and opens in place: translation style, listening mode and speech
// recognition under "Advanced", then the Mistral account, then the log under
// "Help". The saved conversations and emptying the screen are last. The
// Mistral account takes the top of the page instead only when the key needs
// attention. The app's language is the pill beside the title, as on the
// first screen: it shows a flag and the language's own name, so whoever
// cannot read the page finds it without scrolling.

import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { useHistoryStore } from '../store/historyStore';
import { validateMistralApiKey, type KeyValidation } from '../services/auth/validateApiKey';
import { log } from '../services/log/logStore';
import { routedSpeechNative } from '../services/tts/routedSpeechNative';
import { formatLongDate, useUi, useUiLanguage } from '../i18n/ui';
import type { RootStackParamList } from '../navigation/types';
import {
  Button,
  DuskBackdrop,
  LanguagePickerSheet,
  Surface,
  Text,
  color,
  haptics,
  space,
} from '../ui';
import { AccountPanel } from './settings/AccountPanel';
import { AppLanguageChips, AppLanguageTrigger } from './settings/AppLanguageSelector';
import { ChoiceRows } from './settings/ChoiceRows';
import { SecondLanguage } from './settings/SecondLanguage';
import { ConfirmAction } from './settings/ConfirmAction';
import { EarphoneTranslation } from './settings/EarphoneTranslation';
import { OnboardingSteps } from './settings/OnboardingSteps';
import { Section } from './settings/Section';
import { SettingRow } from './settings/SettingRow';
import { SwitchRow } from './settings/SwitchRow';
import { fieldStyles } from './settings/fieldStyles';
import {
  connectionCardFor,
  draftKeyOutcome,
  keyStatusAfter,
  looksLikePaste,
  needsBillingHelp,
  statusOfStoredKey,
} from './settings/keyStatus';
import {
  accountRowOpen,
  accountStartsFirst,
  engineSummary,
  keyboardOverlap,
  samePeople,
  scrollToReveal,
} from './settings/layout';

// The three pages of Mistral's website the owner is sent to, in the order the
// guide needs them. All three sit behind Mistral's login, which sends the
// visitor on to the page asked for once signed in.
const MISTRAL_ACCOUNT_URL = 'https://console.mistral.ai/';
const MISTRAL_BILLING_URL = 'https://admin.mistral.ai/organization/billing';
const MISTRAL_KEYS_URL = 'https://console.mistral.ai/api-keys';

// Room kept under a text box brought above the keyboard, so the button that
// follows it shows too; and the smaller one under anything else that opens.
const INPUT_BREATHING = 120;
const REVEAL_BREATHING = space.lg;

/** The rows that fold their choices away. All closed when the page opens. */
type RowId = 'translation' | 'listening' | 'engine' | 'account';
const ROWS_CLOSED: Readonly<Record<RowId, boolean>> = {
  translation: false,
  listening: false,
  engine: false,
  account: false,
};

/** Anything that can say where it is on the screen: a View, a TextInput. */
interface Measurable {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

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
  const ownerLanguage = useSettingsStore(s => s.personA.language);
  const guestLanguage = useSettingsStore(s => s.personB.language);
  const secondLanguage = useSettingsStore(s => s.guestSecondLanguage);
  const setSecondLanguage = useSettingsStore(s => s.setGuestSecondLanguage);
  const [choosingSecondLanguage, setChoosingSecondLanguage] = useState(false);
  const closeSecondLanguage = useCallback(() => setChoosingSecondLanguage(false), []);
  const clearConversation = useConversationStore(s => s.clear);
  const keepConversations = useSettingsStore(s => s.keepConversations);
  const setKeepConversations = useSettingsStore(s => s.setKeepConversations);
  const savedCount = useHistoryStore(s => s.conversations.length);

  // Decided once, when the screen opens. Deciding it on "is there a key right
  // now" took the guide away at the first pasted character — before anyone
  // could press Verify — and deciding it on "is the key valid" would throw an
  // owner whose key later fails back into the welcome page, away from every
  // other setting.
  const [onboarding] = useState(() => apiKey.trim() === '');
  // Also decided once: a key that needs attention puts the account at the top
  // of the page, and it stays there for this visit even once the key checks
  // out, instead of jumping down the page from under the owner's finger.
  const [accountFirst] = useState(() => accountStartsFirst(keyStatus));
  const [rowsOpen, setRowsOpen] = useState(ROWS_CLOSED);
  const toggleRow = (row: RowId) => {
    setRowsOpen(current => ({ ...current, [row]: !current[row] }));
  };
  // A key that stops being healthy opens the account row by itself. That
  // counts as opened: once the key is put right the panel stays, with the
  // "key works" line the owner was waiting for, until they fold it away.
  useEffect(() => {
    if (keyStatus === 'valid') return;
    setRowsOpen(current => (current.account ? current : { ...current, account: true }));
  }, [keyStatus]);
  const [choosingAppLanguage, setChoosingAppLanguage] = useState(false);

  // Committed when the owner is done with the field, not on every keystroke:
  // each commit rebuilds the name index and re-configures the pipeline, and
  // neither is anyone's business halfway through typing a name.
  const [draftPeople, setDraftPeople] = useState(() => formatPeople(people));
  const [namesFocused, setNamesFocused] = useState(false);
  // The same text for the code that runs when the screen goes away, and
  // whether the owner typed any of it. Only typed text is ever committed.
  const draftPeopleRef = useRef(draftPeople);
  const peopleDirtyRef = useRef(false);

  // The settings store hydrates from disk asynchronously, so the first render
  // of this screen can carry the defaults rather than the saved list.
  // Without this the field would show the wrong names.
  useEffect(() => {
    const saved = formatPeople(people);
    draftPeopleRef.current = saved;
    peopleDirtyRef.current = false;
    setDraftPeople(saved);
  }, [people]);

  const onChangePeople = (next: string) => {
    draftPeopleRef.current = next;
    peopleDirtyRef.current = true;
    setDraftPeople(next);
  };

  // Saves the typed names: on leaving the field, on the keyboard's Done key
  // and when the screen goes away. Nothing the owner did not type is saved,
  // so a list that had not loaded yet can never overwrite the saved one, and
  // names that did not change are not saved again.
  const commitPeople = useCallback(() => {
    if (!peopleDirtyRef.current) return;
    peopleDirtyRef.current = false;
    const parsed = parsePeople(draftPeopleRef.current);
    const settings = useSettingsStore.getState();
    if (!samePeople(parsed, settings.people)) {
      settings.setPeople(parsed);
      return;
    }
    // Nothing to save, so nothing will rewrite the field: tidy it here, or a
    // stray comma or a few spaces would stay in the box.
    const tidy = formatPeople(settings.people);
    draftPeopleRef.current = tidy;
    setDraftPeople(tidy);
  }, []);

  // Back with the field still focused: Android takes the screen away without
  // a blur, and the names typed just before a conversation were lost.
  useEffect(() => commitPeople, [commitPeople]);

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

  const rootRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);
  const namesInputRef = useRef<TextInput>(null);
  const historyRef = useRef<View>(null);
  // Whichever text box has the keyboard: the key box or the names box.
  const focusedInputRef = useRef<React.RefObject<TextInput | null> | null>(null);
  const scrollYRef = useRef(0);

  // How much of the page the keyboard covers, added under the content so the
  // last things on the page can still be scrolled above it. Measured, since
  // some phones shrink the window for the keyboard and some draw over it.
  const [keyboardCover, setKeyboardCover] = useState(0);
  const keyboardCoverRef = useRef(0);
  const keyboardShownRef = useRef(false);
  const topInset = insets.top;

  // Scrolls down just enough for `target` to end above the keyboard (or the
  // bottom of the page), and not at all when it already does.
  const revealView = useCallback((target: Measurable | null, breathing: number) => {
    const page = rootRef.current;
    if (target === null || page === null) return;
    page.measureInWindow((_x, pageTop, _w, pageHeight) => {
      target.measureInWindow((_tx, top, _tw, height) => {
        const delta = scrollToReveal(
          { top, bottom: top + height + breathing },
          { top: pageTop + topInset, bottom: pageTop + pageHeight - keyboardCoverRef.current },
        );
        if (delta > 0) {
          scrollRef.current?.scrollTo({ y: scrollYRef.current + delta, animated: true });
        }
      });
    });
  }, [topInset]);

  const revealFocusedInput = useCallback(() => {
    requestAnimationFrame(() => {
      const focused = focusedInputRef.current;
      if (focused !== null) revealView(focused.current, INPUT_BREATHING);
    });
  }, [revealView]);

  /** For something that has just been asked to appear: look on the next
   *  frame, once it is on the page. */
  const revealSoon = (target: React.RefObject<View | null>) => {
    requestAnimationFrame(() => revealView(target.current, REVEAL_BREATHING));
  };
  const revealRow = (row: View) => revealView(row, REVEAL_BREATHING);

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', e => {
      keyboardShownRef.current = true;
      const keyboardHeight = e.endCoordinates.height;
      const page = rootRef.current;
      if (page === null) return;
      page.measureInWindow((_x, pageTop, _w, pageHeight) => {
        const cover = keyboardOverlap(
          pageTop + pageHeight,
          Dimensions.get('window').height,
          keyboardHeight,
        );
        keyboardCoverRef.current = cover;
        setKeyboardCover(cover);
        revealFocusedInput();
      });
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      keyboardShownRef.current = false;
      keyboardCoverRef.current = 0;
      setKeyboardCover(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [revealFocusedInput]);

  // Once more when the room under the content is really there: the scroll
  // asked for above cannot go further than the page was long at that moment.
  useEffect(() => {
    if (keyboardCover > 0) revealFocusedInput();
  }, [keyboardCover, revealFocusedInput]);

  const onInputFocus = (input: React.RefObject<TextInput | null>) => {
    focusedInputRef.current = input;
    // Going from one box to the other with the keyboard already up: nothing
    // announces that, so look now.
    if (keyboardShownRef.current) revealFocusedInput();
  };
  const onInputBlur = (input: React.RefObject<TextInput | null>) => {
    if (focusedInputRef.current === input) focusedInputRef.current = null;
  };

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

  const onApiInputFocus = () => onInputFocus(inputRef);
  const onApiInputBlur = () => onInputBlur(inputRef);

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
  // The header only promises what the page shows below it.
  const settingsSubtitle =
    routedSpeechNative === null ? ui.settings.subtitleNoEarphone : ui.settings.subtitle;
  const connectionCard = connectionCardFor(keyStatus, ui);
  // A rejected key gets its replacement box without being asked for it: the
  // card says "paste a new key below", so there has to be a below.
  const showKeyForm = editingKey || keyStatus === 'invalid';
  const showBillingHelp = needsBillingHelp(keyValidation, validating, keyStatus);

  // Inside its row the panel sits right under a line that already says how
  // the account stands; at the top of the page it has to say so itself.
  const accountPanel = (
    <AccountPanel
      statusNamedAbove={!accountFirst}
      connectionCard={connectionCard}
      keyStatus={keyStatus}
      keyValidation={keyValidation}
      validating={validating}
      showBillingHelp={showBillingHelp}
      showKeyForm={showKeyForm}
      editingKey={editingKey}
      draftKey={draftKey}
      inputRef={inputRef}
      onInputFocus={onApiInputFocus}
      onInputBlur={onApiInputBlur}
      onChangeDraft={onChangeDraft}
      onVerifyDraft={() => verifyDraft(draftKey)}
      onValidateKey={onValidateKey}
      onStartEditingKey={onStartEditingKey}
      onCancelEditingKey={onCancelEditingKey}
      onOpenBilling={() => openMistral(MISTRAL_BILLING_URL)}
      onOpenKeys={() => openMistral(MISTRAL_KEYS_URL)}
    />
  );

  return (
    // Never flattened away: it is measured to know where the page ends.
    <View ref={rootRef} collapsable={false} style={styles.root}>
      <DuskBackdrop />
      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: insets.bottom + space.xxl + keyboardCover },
        ]}
        onScroll={e => {
          scrollYRef.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled">
          {/* HEADER */}
          <View style={[styles.header, !onboarding && styles.headerSettings]}>
            <View style={[styles.topRow, !onboarding && styles.topRowSettings]}>
              <View style={[styles.eyebrowRow, onboarding && styles.eyebrowRowAlone]}>
                <View style={[styles.eyebrowDot, { backgroundColor: color.accentB }]} />
                <Text variant="caption" tone="fgGhost" style={styles.eyebrow}>
                  PARLY
                </Text>
                <View style={[styles.eyebrowDot, { backgroundColor: color.accentA }]} />
              </View>
              {/* The guide has the chips themselves, open, right below. */}
              {!onboarding && (
                <AppLanguageTrigger
                  open={choosingAppLanguage}
                  onPress={() => setChoosingAppLanguage(v => !v)}
                />
              )}
            </View>
            {/* Stays open after a choice: a wrong one can be put right at
                once, and nothing above the chips changes length. */}
            {!onboarding && choosingAppLanguage && (
              <View style={styles.languageChips}>
                <AppLanguageChips />
              </View>
            )}
            <Text variant="serifHero" tone="fg" accessibilityRole="header">
              {onboarding ? ui.settings.welcomeTitle : ui.settings.title}
            </Text>
            <Text variant="serif" tone="fgMuted" style={styles.subhead}>
              {onboarding ? ui.settings.welcomeSubtitle : settingsSubtitle}
            </Text>
          </View>

          {onboarding ? (
            <View style={styles.guide}>
              {/* The first thing on the guide: whoever cannot read this page
                  must be able to change that before anything else. */}
              <Section label={ui.appLanguage.title}>
                <AppLanguageChips />
              </Section>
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
                <Text variant="serif" tone="fgMuted" style={styles.guideHint}>
                  {ui.settings.logsHint}
                </Text>
              </View>
            </View>
          ) : (
            <>
              {/* Only a key that needs attention is worth the top of the
                  page; a healthy one is a row further down. */}
              {accountFirst && (
                <Section label={ui.settings.account} glyph="key">
                  {accountPanel}
                </Section>
              )}

              {/* The caption names the field; its longer label is kept for
                  the screen reader. */}
              <Section label={ui.settings.names} glyph="people">
                <Surface style={fieldStyles.card}>
                  <TextInput
                    ref={namesInputRef}
                    value={draftPeople}
                    onChangeText={onChangePeople}
                    onFocus={() => {
                      setNamesFocused(true);
                      onInputFocus(namesInputRef);
                    }}
                    onBlur={() => {
                      setNamesFocused(false);
                      onInputBlur(namesInputRef);
                      commitPeople();
                    }}
                    onSubmitEditing={commitPeople}
                    // Long lists still wrap, but the keyboard's key closes
                    // and saves instead of adding a line: names are
                    // separated by commas.
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    autoCapitalize="words"
                    autoCorrect={false}
                    spellCheck={false}
                    multiline
                    style={fieldStyles.input}
                    placeholder={ui.settings.namesPlaceholder}
                    placeholderTextColor={color.fgFaint}
                    accessibilityLabel={ui.settings.namesLabel}
                    accessibilityHint={ui.settings.namesHint}
                  />
                </Surface>
                {/* Help for whoever is filling the field in, out of the way
                    once it holds names. */}
                {(namesFocused || draftPeople.trim() === '') && (
                  <Text variant="serif" tone="fgMuted" style={styles.hintLine}>
                    {ui.settings.namesHint}
                  </Text>
                )}
              </Section>

              <Section label={ui.settings.secondLanguage.section} glyph="languages">
                <SecondLanguage onChoose={() => setChoosingSecondLanguage(true)} />
              </Section>

              {/* Only where the phone can actually route speech: a switch
                  that does nothing is worse than no switch. */}
              {routedSpeechNative !== null && (
                <Section label={ui.settings.earphone.section} glyph="earphone">
                  <EarphoneTranslation native={routedSpeechNative} />
                </Section>
              )}

              <Section label={ui.settings.advanced} glyph="sliders">
                <Text variant="serif" tone="fgMuted" style={styles.sectionHint}>
                  {ui.settings.advancedHint}
                </Text>
                <SettingRow
                  first
                  label={ui.settings.translation}
                  value={ui.settings.translationChoices[translationModel]}
                  open={rowsOpen.translation}
                  onToggle={() => toggleRow('translation')}
                  onOpened={revealRow}>
                  <ChoiceRows
                    groupLabel={ui.settings.translation}
                    choices={TRANSLATION_MODELS.map(m => ({
                      id: m.id,
                      label: ui.settings.translationChoices[m.id],
                      detail: m.name,
                    }))}
                    selectedId={translationModel}
                    onSelect={setTranslationModel}
                  />
                </SettingRow>

                <SettingRow
                  label={ui.settings.listening}
                  value={ui.settings.listeningChoices[transcriptionMode]}
                  open={rowsOpen.listening}
                  onToggle={() => toggleRow('listening')}
                  onOpened={revealRow}>
                  <ChoiceRows
                    groupLabel={ui.settings.listening}
                    choices={TRANSCRIPTION_MODES.map(m => ({
                      id: m.id,
                      label: ui.settings.listeningChoices[m.id],
                      detail: ui.settings.listeningDetails[m.id],
                    }))}
                    selectedId={transcriptionMode}
                    onSelect={setTranscriptionMode}
                  />
                </SettingRow>

                <SettingRow
                  label={ui.settings.engine}
                  value={engineSummary(sttModel, STT_MODELS, ui)}
                  open={rowsOpen.engine}
                  onToggle={() => toggleRow('engine')}
                  onOpened={revealRow}>
                  <ChoiceRows
                    groupLabel={ui.settings.engine}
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
                </SettingRow>
              </Section>

              {/* While the key needs attention the panel cannot be folded
                  away, so the row does not pretend it can: no toggle. The
                  caption already says whose account; the row says how it
                  stands, and is spoken with both. */}
              {!accountFirst && (
                <Section label={ui.settings.account} glyph="key">
                  <SettingRow
                    first
                    label={connectionCard.title}
                    dotTone={connectionCard.tone}
                    spokenLabel={`${ui.settings.account}. ${connectionCard.title}`}
                    open={accountRowOpen(rowsOpen.account, keyStatus)}
                    onToggle={keyStatus === 'valid' ? () => toggleRow('account') : undefined}
                    onOpened={revealRow}>
                    {accountPanel}
                  </SettingRow>
                </Section>
              )}

              <Section label={ui.settings.help} glyph="help">
                <SettingRow
                  first
                  label={ui.logs.title}
                  value={ui.settings.logsHint}
                  onPress={() => navigation.navigate('Logs')}
                />
              </Section>

              <Section label={ui.settings.history} glyph="history">
                <SettingRow
                  first
                  label={ui.history.title}
                  value={savedCount === 0 ? ui.history.none : ui.history.count(savedCount)}
                  onPress={() => navigation.navigate('SavedConversations')}
                />
                <SwitchRow
                  label={ui.history.keep}
                  hint={ui.history.keepHint}
                  on={keepConversations}
                  onChange={setKeepConversations}
                />
                <Text variant="serif" tone="fgMuted" style={styles.historyHint}>
                  {ui.history.keepHint}
                </Text>
                <View ref={historyRef} collapsable={false}>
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
                      onAsk={() => revealSoon(historyRef)}
                    />
                  )}
                </View>
              </Section>
            </>
          )}

          <Text variant="serif" tone="fgGhost" style={styles.versionTag}>
            PARLY
          </Text>
      </ScrollView>
      {!onboarding && (
        <LanguagePickerSheet
          visible={choosingSecondLanguage}
          excludeCode={guestLanguage}
          alsoExcludeCode={ownerLanguage}
          selectedCode={secondLanguage}
          onSelect={code => {
            setSecondLanguage(code);
            closeSecondLanguage();
          }}
          onClose={closeSecondLanguage}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  // Every grey line of the settings face starts at the page's left edge,
  // under its section's caption.
  hintLine: { marginTop: space.sm, lineHeight: 19 },
  historyHint: { marginBottom: space.lg, lineHeight: 19 },
  // The guide's own, set in a little like the tips of its steps.
  guideHint: { marginTop: space.sm, lineHeight: 19, paddingHorizontal: space.xxs },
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
  // The settings face starts closer to its title: what is needed just before
  // a conversation should sit as high on the page as it can.
  headerSettings: {
    paddingBottom: space.xl,
  },
  // The one line under a section's caption, before its rows.
  sectionHint: {
    marginBottom: space.sm,
    lineHeight: 19,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  // The language pill is 48 tall for the finger; the row gives the extra
  // height back so the title sits where it did.
  topRowSettings: {
    marginTop: -space.md,
  },
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  eyebrowRowAlone: {
    marginBottom: space.md,
  },
  languageChips: {
    marginBottom: space.sm,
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
  cleared: {
    paddingVertical: space.sm,
  },
  versionTag: {
    textAlign: 'center',
    marginTop: space.lg,
    opacity: 0.45,
  },
});
