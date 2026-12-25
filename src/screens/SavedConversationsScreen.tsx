// SavedConversationsScreen — every conversation kept on the phone, newest
// first, reached from Settings > History. A row says when, in which languages
// and, once summarised, about what.

import React, { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { getLanguage } from '../app/languages';
import {
  guestLanguagesOf,
  ownerLanguageOf,
  ownerTextOf,
  type SavedConversation,
} from '../app/savedConversation';
import { formatMoment, useUi, useUiLanguage } from '../i18n/ui';
import type { RootStackParamList } from '../navigation/types';
import { useHistoryStore } from '../store/historyStore';
import { useSettingsStore } from '../store/settingsStore';
import { Text, color, haptics, space } from '../ui';
import { ConfirmAction } from './settings/ConfirmAction';

type Props = NativeStackScreenProps<RootStackParamList, 'SavedConversations'>;

function flagsOf(conversation: SavedConversation): string {
  return [ownerLanguageOf(conversation), ...guestLanguagesOf(conversation)]
    .map((code) => getLanguage(code).emoji)
    .join(' ');
}

export function SavedConversationsScreen({ navigation }: Props): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const ui = useUi();
  const language = useUiLanguage();
  const conversations = useHistoryStore((s) => s.conversations);
  const remove = useHistoryStore((s) => s.remove);
  const keep = useSettingsStore((s) => s.keepConversations);
  const [deleteFailed, setDeleteFailed] = useState(false);

  const deleteAll = (): void => {
    void remove(conversations.map((c) => c.id)).then((gone) => setDeleteFailed(!gone));
  };

  return (
    <FlatList
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxl }]}
      data={conversations}
      keyExtractor={(c) => c.id}
      ListEmptyComponent={
        <Text variant="body" tone="fgMuted" style={styles.empty}>
          {keep ? ui.history.empty : ui.history.emptyOff}
        </Text>
      }
      renderItem={({ item }) => (
        <Pressable
          onPress={() => {
            haptics.tick();
            navigation.navigate('SavedConversation', { id: item.id });
          }}
          accessibilityRole="button"
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
          <Text variant="body" tone="fg" numberOfLines={2}>
            {item.summary?.title ?? ownerTextOf(item.turns[0])}
          </Text>
          <Text variant="bodySmall" tone="fgMuted" style={styles.detail}>
            {`${formatMoment(item.startedAt, language)}  ·  ${flagsOf(item)}  ·  ${ui.history.turns(item.turns.length)}`}
          </Text>
        </Pressable>
      )}
      ListFooterComponent={
        conversations.length === 0 ? null : (
          <View style={styles.footer}>
            {deleteFailed && (
              <Text variant="bodySmall" tone="error" accessibilityLiveRegion="polite">
                {ui.history.deleteFailed}
              </Text>
            )}
            <ConfirmAction
              label={ui.history.deleteAll}
              question={ui.history.deleteAllQuestion}
              detail={ui.history.deleteAllDetail}
              confirmLabel={ui.history.deleteConfirm}
              cancelLabel={ui.settings.cancel}
              onConfirm={deleteAll}
            />
          </View>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  content: { paddingHorizontal: space.xl, paddingTop: space.sm },
  empty: { paddingVertical: space.xxl, textAlign: 'center' },
  row: {
    minHeight: 64,
    paddingVertical: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.hairlineStrong,
  },
  pressed: { opacity: 0.6 },
  detail: { marginTop: space.xxs },
  footer: { marginTop: space.xxl, gap: space.sm },
});
