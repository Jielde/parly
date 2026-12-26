// SavedConversationScreen — one kept conversation, read by the phone's owner:
// the summary they may ask for, then every sentence in their own language with
// the other person's under it. A tap on a sentence plays its translation.

import React, { useEffect, useState } from 'react';
import { FlatList, Pressable, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  MIN_TURNS_TO_SUMMARIZE,
  asPlainText,
  guestTextOf,
  ownerTextOf,
  type SavedConversation,
  type SavedTurn,
} from '../app/savedConversation';
import { formatMoment, useUi, useUiLanguage } from '../i18n/ui';
import type { RootStackParamList } from '../navigation/types';
import { log } from '../services/log/logStore';
import { summarizeConversation, type SummaryResult } from '../services/summary/summarizer';
import { nativeTTSService } from '../services/tts/NativeTTSService';
import { useHistoryStore } from '../store/historyStore';
import { useSettingsStore } from '../store/settingsStore';
import { Button, Surface, Text, color, haptics, radius, space } from '../ui';
import { VoiceBadge } from './follow/VoiceBadge';
import { ConfirmAction } from './settings/ConfirmAction';

type Props = NativeStackScreenProps<RootStackParamList, 'SavedConversation'>;

function SummaryCard({ conversation }: { readonly conversation: SavedConversation }): React.JSX.Element {
  const ui = useUi();
  const apiKey = useSettingsStore((s) => s.mistralApiKey);
  const setSummary = useHistoryStore((s) => s.setSummary);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Exclude<SummaryResult['status'], 'ok'> | null>(null);
  const { summary, turns } = conversation;

  if (summary === null && turns.length < MIN_TURNS_TO_SUMMARIZE) {
    return (
      <Text variant="serif" tone="fgMuted" style={styles.hint}>
        {ui.history.tooShort}
      </Text>
    );
  }

  const summarize = async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    const result = await summarizeConversation(conversation, apiKey);
    if (result.status === 'ok') setSummary(conversation.id, result.summary);
    else setFailure(result.status);
    setBusy(false);
  };

  const failureText = {
    account: ui.history.accountError,
    network: ui.history.networkError,
    failed: ui.history.failedError,
  };
  const stale = summary !== null && summary.turnCount < turns.length;

  return (
    <View style={styles.summary}>
      {summary !== null && (
        <Surface>
          <Text variant="caption" tone="fgMuted">
            {ui.history.summary.toUpperCase()}
          </Text>
          <Text variant="body" tone="fg" selectable accessibilityRole="header" style={styles.title}>
            {summary.title}
          </Text>
          {summary.points.map((point) => (
            <Text key={point} variant="body" tone="fg" selectable style={styles.point}>
              {`•  ${point}`}
            </Text>
          ))}
          {summary.todo.length > 0 && (
            <Text variant="caption" tone="fgMuted" style={styles.todo}>
              {ui.history.todo.toUpperCase()}
            </Text>
          )}
          {summary.todo.map((item) => (
            <Text key={item} variant="body" tone="fg" selectable style={styles.point}>
              {`☐  ${item}`}
            </Text>
          ))}
          <Text variant="serif" tone="fgMuted" style={styles.hint}>
            {stale ? ui.history.stale : ui.history.check}
          </Text>
        </Surface>
      )}
      {(summary === null || stale) && (
        <Button
          label={summary === null ? ui.history.summarize : ui.history.summarizeAgain}
          variant={summary === null ? 'primary' : 'secondary'}
          busy={busy}
          onPress={() => void summarize()}
        />
      )}
      {failure !== null && (
        <Text variant="bodySmall" tone="error" accessibilityLiveRegion="polite">
          {failureText[failure]}
        </Text>
      )}
    </View>
  );
}

function TurnRow({ turn, onPress }: { readonly turn: SavedTurn; readonly onPress: () => void }): React.JSX.Element {
  const mine = turn.speakerId === 'person_a';
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.turn,
        mine ? styles.mine : styles.theirs,
        pressed && styles.pressed,
      ]}>
      {turn.voice !== undefined && <VoiceBadge voice={turn.voice} style={styles.badge} />}
      <Text variant="body" tone="fg">
        {ownerTextOf(turn)}
      </Text>
      {guestTextOf(turn) !== ownerTextOf(turn) && (
        <Text variant="bodySmall" tone="fgMuted" style={styles.other}>
          {guestTextOf(turn)}
        </Text>
      )}
    </Pressable>
  );
}

export function SavedConversationScreen({ navigation, route }: Props): React.JSX.Element | null {
  const insets = useSafeAreaInsets();
  const ui = useUi();
  const language = useUiLanguage();
  const conversation = useHistoryStore((s) => s.conversations.find((c) => c.id === route.params.id));
  const remove = useHistoryStore((s) => s.remove);
  const [noVoice, setNoVoice] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  useEffect(() => () => nativeTTSService.stop(), []);

  if (conversation === undefined) return null;
  const when = formatMoment(conversation.startedAt, language);

  const listen = async (turn: SavedTurn): Promise<void> => {
    haptics.tick();
    nativeTTSService.stop();
    setNoVoice((await nativeTTSService.speakChunk(turn.translatedText, turn.targetLang)) === 'no-voice');
  };

  const share = (): void => {
    Share.share({ message: asPlainText(conversation, when) }).catch((e) => {
      log.warn('[history] could not share', String(e));
    });
  };

  const deleteIt = async (): Promise<void> => {
    if (await remove([conversation.id])) navigation.goBack();
    else setDeleteFailed(true);
  };

  return (
    <FlatList
      style={styles.root}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + space.xxl }]}
      data={conversation.turns}
      keyExtractor={(t) => t.id}
      renderItem={({ item }) => <TurnRow turn={item} onPress={() => void listen(item)} />}
      ListHeaderComponent={
        <View style={styles.header}>
          <Text variant="serifHero" tone="fg" accessibilityRole="header">
            {when}
          </Text>
          <SummaryCard conversation={conversation} />
          <Text
            variant="serif"
            tone={noVoice ? 'warn' : 'fgMuted'}
            accessibilityLiveRegion="polite"
            style={styles.hint}>
            {noVoice ? ui.history.noVoice : ui.history.listen}
          </Text>
        </View>
      }
      ListFooterComponent={
        <View style={styles.footer}>
          <Button label={ui.history.share} variant="secondary" onPress={share} />
          {deleteFailed && (
            <Text variant="bodySmall" tone="error" accessibilityLiveRegion="polite">
              {ui.history.deleteFailed}
            </Text>
          )}
          <ConfirmAction
            label={ui.history.deleteOne}
            question={ui.history.deleteOneQuestion}
            detail={ui.history.deleteOneDetail}
            confirmLabel={ui.history.deleteConfirm}
            cancelLabel={ui.settings.cancel}
            onConfirm={() => void deleteIt()}
          />
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  content: { paddingHorizontal: space.lg },
  header: { marginBottom: space.md },
  summary: { marginTop: space.lg, gap: space.sm },
  title: { marginTop: space.xs, fontWeight: '600' },
  point: { marginTop: space.xs },
  todo: { marginTop: space.md },
  hint: { marginTop: space.md, lineHeight: 19 },
  // The conversation screen's own sides and colours: the owner on the right.
  turn: {
    maxWidth: '88%',
    marginBottom: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderWidth: 1,
    borderRadius: radius.md,
  },
  mine: { alignSelf: 'flex-end', borderColor: color.accentAEdge },
  theirs: { alignSelf: 'flex-start', borderColor: color.accentBEdge },
  pressed: { opacity: 0.6 },
  other: { marginTop: space.xxs },
  badge: { marginBottom: space.xs },
  footer: { marginTop: space.xl, gap: space.sm },
});
