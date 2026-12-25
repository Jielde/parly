// LanguagePickerSheet — language picker that docks to either the top or
// bottom edge of the screen.
//
// In the conversation screen the phone is a flat table between two
// speakers. Each speaker has THEIR OWN picker that slides from THEIR side
// of the table, with content oriented for THEIR view:
//   - Bottom picker (`side='bottom'`): the conventional bottom sheet for
//     the local user.
//   - Top picker (`side='top'`): anchored to the screen's top edge, with
//     bottom-rounded corners (mirror of the bottom variant) and the entire
//     inner content rotated 180° so the partner reads it upright.
//
// Implementation: an in-screen overlay (NOT a native <Modal>), animated by
// Reanimated. The sheet is always mounted; opening/closing translates it
// in and out via a shared value. We chose this over the platform Modal
// because the Modal's Android Dialog window kept producing a visible
// upward jump whenever the user touched the sheet — multiple iterations
// of fixes inside the Modal couldn't make the slide stable. An in-screen
// overlay sidesteps the entire native Dialog layer.
//
// Two earlier risks we explicitly handle:
//   1) JNI crash from a previous Reanimated-on-Modal layering — doesn't
//      apply here because the views are never unmounted; we only
//      translate them off-screen on close.
//   2) Bottom-anchored content shifting when its measured height changed
//      mid-animation — we cache what the list is built from (excluded
//      language, selection, shortcuts) during render via a ref so the list
//      stays byte-identical through close.
//
// Because it is not a native dialog, Android's Back button knows nothing
// about it: the sheet listens for Back itself while it is open, or Back
// would act on the screen underneath and leave the conversation.
//
// What the list contains and how it is ordered is `buildPickerList`
// (languageList.ts); this file is the sheet around it.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BackHandler,
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { color, radius, space } from '../theme';
import { haptics } from '../haptics';
import { LANGUAGES } from '../../app/languages';
import {
  deviceLocale,
  languageNameIn,
  primaryLanguage,
  uiStrings,
  useUiLanguage,
} from '../../i18n/ui';
import { log } from '../../services/log/logStore';
import { buildPickerList, type PickerRow } from './languageList';

interface LanguagePickerSheetProps {
  readonly visible: boolean;
  /** Which edge the picker docks to. Defaults to 'bottom'. */
  readonly side?: 'top' | 'bottom';
  readonly excludeCode?: string;     // hide language already used by the other slot
  /** A second language to leave out, where two are already taken. */
  readonly alsoExcludeCode?: string;
  /** The language this slot holds now: marked in the list and pinned first. */
  readonly selectedCode?: string;
  /** More languages to pin on top, most wanted first (the current pair, say).
   *  The app language and the phone's language are always added after them. */
  readonly suggestedCodes?: readonly string[];
  /** Language of the sheet's own words (title, search, headings, language
   *  names). Defaults to the app language. The partner's sheet passes the
   *  partner's language; one the interface does not ship in reads in English. */
  readonly uiLanguage?: string;
  readonly onSelect: (code: string) => void;
  readonly onClose: () => void;
}

/** What the list is built from, held still while the sheet slides out. */
interface ListSource {
  readonly excludeCode: string | undefined;
  readonly selectedCode: string | undefined;
  readonly suggestedCodes: readonly string[];
}

// Off-screen distance used to park the sheet when not visible. Using the
// full screen height guarantees the sheet is fully out of view regardless
// of its measured height.
const SCREEN_HEIGHT = Dimensions.get('window').height;

const SLIDE_IN_MS = 320;
const SLIDE_OUT_MS = 260;

export function LanguagePickerSheet({
  visible,
  side = 'bottom',
  excludeCode,
  alsoExcludeCode,
  selectedCode,
  suggestedCodes,
  uiLanguage,
  onSelect,
  onClose,
}: LanguagePickerSheetProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState('');

  const appLanguage = useUiLanguage();
  // '' is a speaker who has not chosen yet: no language to prefer.
  const sheetLanguage = uiLanguage ? uiLanguage : appLanguage;
  const strings = uiStrings(sheetLanguage);

  // The shortcuts: this slot's language, whatever the caller added, then the
  // two languages this phone's owner most likely speaks.
  const shortcuts = [
    selectedCode ?? '',
    ...(suggestedCodes ?? []),
    appLanguage,
    primaryLanguage(deviceLocale()),
  ].join(',');

  // Snapshot the list's inputs during render via a ref. An effect would
  // update AFTER the first paint, briefly rendering with the exclude not
  // applied, which the bottom-anchored sheet translates into a top-edge jump.
  // Choosing a language changes the selection in the same breath as it hides
  // the sheet, so the closing list keeps the mark where it was.
  const sourceRef = useRef<ListSource>({
    excludeCode,
    selectedCode,
    suggestedCodes: shortcuts.split(','),
  });
  const shortcutsRef = useRef(shortcuts);
  if (visible && (
    sourceRef.current.excludeCode !== excludeCode ||
    sourceRef.current.selectedCode !== selectedCode ||
    shortcutsRef.current !== shortcuts
  )) {
    sourceRef.current = { excludeCode, selectedCode, suggestedCodes: shortcuts.split(',') };
    shortcutsRef.current = shortcuts;
  }
  const source = sourceRef.current;

  // Android Back closes the sheet instead of acting on the screen under it.
  // Registered only while open, and after the navigator's own listener, so
  // this one is asked first.
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  // Reset the search filter on the false → true transition only. Closing
  // keeps the filter so the list size doesn't change mid-slide-out.
  const wasVisibleRef = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      setFilter('');
    }
    wasVisibleRef.current = visible;
  }, [visible]);

  // ── Slide + fade animation ────────────────────────────────────────────────
  // translateY: parked at +SCREEN_HEIGHT (bottom variant) or -SCREEN_HEIGHT
  // (top variant) → 0 (in place). The sheet container itself is NOT rotated
  // (that's only for the inner content), so translateY moves it in normal
  // screen coordinates regardless of side. We just enter from the right edge.
  const offscreenY = side === 'top' ? -SCREEN_HEIGHT : SCREEN_HEIGHT;
  const translateY = useSharedValue(offscreenY);
  const backdropOpacity = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      translateY.value = withTiming(0, { duration: SLIDE_IN_MS });
      backdropOpacity.value = withTiming(0.62, { duration: SLIDE_IN_MS });
    } else {
      translateY.value = withTiming(offscreenY, { duration: SLIDE_OUT_MS });
      backdropOpacity.value = withTiming(0, { duration: SLIDE_OUT_MS });
    }
  }, [visible, offscreenY, translateY, backdropOpacity]);

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  // ── List composition ──────────────────────────────────────────────────────
  const list = useMemo(
    () =>
      buildPickerList({
        languages: LANGUAGES.filter(l => l.code !== alsoExcludeCode),
        nameOf: code => languageNameIn(strings, code),
        excludeCode: source.excludeCode,
        suggestedCodes: source.suggestedCodes,
        filter,
        locale: sheetLanguage,
      }),
    [strings, source, alsoExcludeCode, filter, sheetLanguage],
  );

  const renderRow = (row: PickerRow, group: string) => (
    <LanguageRow
      key={`${group}-${row.language.code}`}
      row={row}
      selected={row.language.code === source.selectedCode}
      accessibilityLabel={strings.picker.choose(row.label)}
      onPress={() => onSelect(row.language.code)}
    />
  );

  // Per-side styling. The sheet container's docking edge, rounded corners,
  // and safe-area padding all flip. The inner CONTENT (handle, search,
  // list) is wrapped in a 180° rotation for the top variant so the partner
  // reads it upright — the wrapper has flex:1 so the rotation pivots on
  // the sheet's centre.
  const sheetEdgeStyle = side === 'top' ? styles.sheetTop : styles.sheetBottom;
  const sheetSafePadding =
    side === 'top'
      ? { paddingTop: insets.top + space.md }
      : { paddingBottom: insets.bottom + space.md };
  const contentStyle = side === 'top' ? styles.contentRotated : styles.contentUpright;

  return (
    // Outer wrapper — absoluteFill within parent. pointerEvents toggles on
    // visibility so taps pass through to underlying UI when the sheet is
    // closed (it's still mounted and laid out).
    <View
      style={StyleSheet.absoluteFillObject}
      pointerEvents={visible ? 'auto' : 'none'}>
      {/* Backdrop — Reanimated opacity from 0 → 0.62. */}
      <Animated.View
        pointerEvents={visible ? 'auto' : 'none'}
        style={[styles.backdrop, backdropStyle]}>
        <Pressable
          style={StyleSheet.absoluteFillObject}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={strings.picker.close}
        />
      </Animated.View>

      {/* Sheet — fixed-percentage height, anchored to the side's edge.
          translateY drives the slide. Height is `'88%'` of the parent so
          the layout never depends on inner content size. */}
      <Animated.View
        style={[
          styles.sheet,
          sheetEdgeStyle,
          sheetSafePadding,
          sheetStyle,
        ]}>
        <View style={contentStyle}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={strings.picker.close}
            hitSlop={8}>
            <View style={styles.handle} />
          </Pressable>
          <View style={styles.searchWrap}>
            <Text variant="caption" tone="fgMuted" style={styles.searchLabel}>
              {strings.picker.title.toUpperCase()}
            </Text>
            {/* No search field on the top-side sheet: the system keyboard
                opens unrotated at the BOTTOM of the phone — the partner
                physically cannot type from their seat. Their shortcuts and
                32 sorted languages scroll fine. */}
            {side !== 'top' && (
              <TextInput
                style={styles.search}
                placeholder={strings.picker.searchPlaceholder}
                placeholderTextColor={color.fgMuted}
                accessibilityLabel={strings.picker.searchPlaceholder}
                value={filter}
                onChangeText={setFilter}
                autoCapitalize="none"
                autoCorrect={false}
              />
            )}
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.list}>
            {list.suggested.length > 0 && (
              <View style={styles.group}>
                <Text variant="caption" tone="fgFaint" style={styles.groupTitle}>
                  {strings.picker.suggested.toUpperCase()}
                </Text>
                {list.suggested.map(row => renderRow(row, 'suggested'))}
              </View>
            )}
            {list.all.length > 0 && (
              <View style={styles.group}>
                {/* Only a heading when there is another group to tell it from. */}
                {list.suggested.length > 0 && (
                  <Text variant="caption" tone="fgFaint" style={styles.groupTitle}>
                    {strings.picker.all.toUpperCase()}
                  </Text>
                )}
                {list.all.map(row => renderRow(row, 'all'))}
              </View>
            )}
            {list.all.length === 0 && (
              <Text variant="body" tone="fgMuted" style={styles.empty}>
                {strings.picker.empty}
              </Text>
            )}
          </ScrollView>
        </View>
      </Animated.View>
    </View>
  );
}

function LanguageRow({
  row,
  selected,
  accessibilityLabel,
  onPress,
}: {
  readonly row: PickerRow;
  readonly selected: boolean;
  readonly accessibilityLabel: string;
  readonly onPress: () => void;
}): React.JSX.Element {
  const { language, label } = row;
  const handle = () => {
    log.info(`[picker] row tap code=${language.code} name=${language.name}`);
    haptics.tick();
    onPress();
  };
  return (
    <Pressable
      onPress={handle}
      style={({ pressed }) => [
        styles.row,
        selected && styles.rowSelected,
        pressed && styles.rowPressed,
      ]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected }}>
      <Text style={styles.rowEmoji}>{language.emoji}</Text>
      <View style={styles.rowText}>
        <Text variant="body" tone="fg">{language.endonym}</Text>
        <Text variant="bodySmall" tone="fgMuted">{label}</Text>
      </View>
      {selected ? (
        <View style={styles.selectedDot} />
      ) : (
        <Text variant="serifSmall" tone="fgGhost">{language.code.toLowerCase()}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'black',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: '88%',
    backgroundColor: color.bg,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: color.hairline,
  },
  sheetBottom: {
    bottom: 0,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderTopWidth: 1,
  },
  sheetTop: {
    top: 0,
    borderBottomLeftRadius: radius.xl,
    borderBottomRightRadius: radius.xl,
    borderBottomWidth: 1,
  },
  contentUpright: {
    flex: 1,
  },
  contentRotated: {
    flex: 1,
    transform: [{ rotate: '180deg' }],
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: color.fgGhost,
    marginTop: space.sm,
    marginBottom: space.md,
  },
  searchWrap: {
    paddingHorizontal: space.xl,
    paddingBottom: space.md,
  },
  searchLabel: {
    marginBottom: space.xs,
  },
  search: {
    backgroundColor: color.surface1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.hairline,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    color: color.fg,
    fontSize: 15,
  },
  list: {
    paddingHorizontal: space.md,
    paddingBottom: space.xl,
  },
  group: {
    marginBottom: space.md,
  },
  groupTitle: {
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
    marginBottom: 2,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: 12,
    borderRadius: radius.md,
  },
  rowPressed: {
    backgroundColor: color.surface2,
  },
  // The language this slot holds now: the same quiet fill and seafoam dot a
  // selected choice has in Settings.
  rowSelected: {
    backgroundColor: color.surface1,
  },
  selectedDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: color.ok,
    marginRight: 2,
  },
  rowEmoji: {
    fontSize: 22,
    marginRight: space.md,
  },
  rowText: {
    flex: 1,
  },
  empty: {
    textAlign: 'center',
    paddingVertical: space.xl,
  },
});
