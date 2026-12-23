// LanguagePairScreen — first run / language re-pick.
//
// Visual: two huge typographic cards, swap rail between, primary CTA at
// the bottom. Tapping a card opens the bottom-sheet language picker.
// Long-press a filled card to clear it.
//
// It is also the very first screen anyone sees, so it carries the app-language
// selector: a small pill in the header showing the current language in its
// own script, which opens the list of shipped languages.
//
// The cards are stacked so the user reads them top-down. The conversation
// screen is the diplomatic / table-flat surface; this screen is single-user
// setup and renders upright.

import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSettingsStore } from '../store/settingsStore';
import { getLanguage } from '../app/languages';
import { log } from '../services/log/logStore';
import { useUi } from '../i18n/ui';
import type { RootStackParamList } from '../navigation/types';
import {
  Button,
  DuskBackdrop,
  LanguageCard,
  LanguagePickerSheet,
  SwapButton,
  Text,
  color,
  haptics,
  space,
} from '../ui';
import { AppLanguageChips, AppLanguageTrigger } from './settings/AppLanguageSelector';

type Props = NativeStackScreenProps<RootStackParamList, 'LanguagePair'>;

type Slot = 'partner' | 'self';

export function LanguagePairScreen({ navigation }: Props): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const ui = useUi();
  const [choosingAppLanguage, setChoosingAppLanguage] = useState(false);
  const personA = useSettingsStore(s => s.personA);
  const personB = useSettingsStore(s => s.personB);
  const setPersonLanguage = useSettingsStore(s => s.setPersonLanguage);
  const setLanguagePairConfigured = useSettingsStore(s => s.setLanguagePairConfigured);

  // Bottom card = self (Person A, "you"). Top card = partner (Person B).
  const partnerCode = personB.language;
  const selfCode = personA.language;

  const partnerLang = partnerCode ? getLanguage(partnerCode) : null;
  const selfLang = selfCode ? getLanguage(selfCode) : null;

  const bothFilled = partnerCode !== '' && selfCode !== '';

  // Picker sheet state.
  const [pickerSlot, setPickerSlot] = useState<Slot | null>(null);

  const openPicker = (slot: Slot) => setPickerSlot(slot);
  const closePicker = () => setPickerSlot(null);

  const onPick = (code: string) => {
    if (pickerSlot === 'partner') setPersonLanguage('B', code);
    else if (pickerSlot === 'self') setPersonLanguage('A', code);
    haptics.tick();
    closePicker();
  };

  const clearPartner = () => setPersonLanguage('B', '');
  const clearSelf = () => setPersonLanguage('A', '');

  const swap = () => {
    if (!bothFilled) return;
    setPersonLanguage('B', selfCode);
    setPersonLanguage('A', partnerCode);
  };

  const onStart = () => {
    if (!bothFilled) return;
    log.info(`[pair] start: partner=${partnerCode} self=${selfCode}`);
    setLanguagePairConfigured(true);
    haptics.done();
    navigation.replace('Conversation');
  };

  const excludeForPicker =
    pickerSlot === 'partner' ? selfCode : pickerSlot === 'self' ? partnerCode : undefined;
  const selectedForPicker =
    pickerSlot === 'partner' ? partnerCode : pickerSlot === 'self' ? selfCode : undefined;

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Dusk atmosphere — same warm/cool gradient as the conversation
          surface, so the setup screen lives in the same world. */}
      <DuskBackdrop />

      {/* Header and cards scroll together when they do not fit: a long
          headline (French, German), a large system font or the app-language
          chips open can each ask for more than the screen has. When they do
          fit, nothing moves and the cards sit centred as before. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
      {/* Hairline header — editorial serif italic, peach + periwinkle dots
          flank the eyebrow as a tiny preview of the speaker palette. */}
      <View style={styles.header}>
        <View style={styles.headerInner}>
          <View style={styles.topRow}>
            <View style={styles.eyebrowRow}>
              <View style={[styles.eyebrowDot, { backgroundColor: color.accentB }]} />
              <Text variant="caption" tone="fgGhost" style={styles.eyebrow}>
                PARLY
              </Text>
              <View style={[styles.eyebrowDot, { backgroundColor: color.accentA }]} />
            </View>
            <AppLanguageTrigger
              open={choosingAppLanguage}
              onPress={() => setChoosingAppLanguage(v => !v)}
            />
          </View>
          {choosingAppLanguage && (
            <AppLanguageChips onChosen={() => setChoosingAppLanguage(false)} />
          )}
          {/* Two lines at most: a longer language shrinks a little instead
              of taking a third line from the cards. */}
          <Text
            variant="serifHero"
            tone="fg"
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            style={styles.headline}>
            {ui.pair.headline}
          </Text>
          <Text variant="serif" tone="fgMuted" style={styles.subhead}>
            {ui.pair.subhead}
          </Text>
        </View>
      </View>

      {/* Cards */}
      <View style={styles.cards}>
        <LanguageCard
          role="partner"
          language={partnerLang}
          accent={color.accentB}
          onPress={() => openPicker('partner')}
          onClear={partnerLang ? clearPartner : undefined}
        />
        <SwapButton disabled={!bothFilled} onPress={swap} accessibilityLabel={ui.pair.swap} />
        <LanguageCard
          role="self"
          language={selfLang}
          accent={color.accentA}
          onPress={() => openPicker('self')}
          onClear={selfLang ? clearSelf : undefined}
        />
      </View>
      </ScrollView>

      {/* Footer */}
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, space.md) }]}>
        <Button
          label={ui.pair.start}
          onPress={onStart}
          disabled={!bothFilled}
          style={styles.cta}
        />
        <Pressable
          onPress={() => navigation.navigate('Settings')}
          accessibilityRole="button"
          accessibilityLabel={ui.pair.openSettings}
          style={styles.settingsHit}>
          <Text variant="serif" tone="fgMuted">
            {ui.pair.settings}
          </Text>
        </Pressable>
      </View>

      <LanguagePickerSheet
        visible={pickerSlot !== null}
        excludeCode={excludeForPicker}
        selectedCode={selectedForPicker}
        suggestedCodes={[selfCode, partnerCode]}
        onSelect={onPick}
        onClose={closePicker}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.bg,
  },
  header: {
    paddingHorizontal: space.xl,
    paddingTop: space.xxl,
    paddingBottom: space.xl,
  },
  headerInner: {},
  // Eyebrow on the left, app-language pill on the right. The pill's 48 pt
  // touch box sets the row's height; the eyebrow used to sit 16 pt above the
  // headline, and the rest of that gap is now the row's own slack.
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: -space.md,
  },
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
  headline: {
    marginRight: space.sm,
  },
  subhead: {
    marginTop: space.md,
    paddingRight: space.xl,
    lineHeight: 20,
  },
  scroll: {
    flex: 1,
  },
  // At least as tall as the space between the status bar and the footer, so
  // the cards block can centre itself in what the header leaves.
  scrollContent: {
    flexGrow: 1,
  },
  cards: {
    flexGrow: 1,
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    paddingBottom: space.md,
    justifyContent: 'center',
  },
  footer: {
    paddingHorizontal: space.xl,
    paddingTop: space.md,
    alignItems: 'center',
  },
  cta: {
    alignSelf: 'stretch',
    paddingVertical: 16,
    marginBottom: space.md,
    borderRadius: 16,
  },
  // A word, with a finger-sized box around it.
  settingsHit: {
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: space.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
