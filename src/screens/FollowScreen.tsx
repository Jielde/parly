// FollowScreen — other people are talking and the owner wants to keep up. The
// whole screen is theirs: every sentence in their language with the original
// under it, a number for each voice, and the earphone for the sound.

import React, { useEffect, useMemo } from 'react';
import { AppState, FlatList, StyleSheet, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { secondGuestLanguage } from '../app/guestLanguage';
import { stringsFor } from '../i18n/strings';
import { useUi, type UiStrings } from '../i18n/ui';
import { getFollowSession } from '../services/follow/follow';
import type { FollowSession } from '../services/follow/FollowSession';
import {
  STREAMING_DELAY_ACCURATE_MS,
  STREAMING_DELAY_FAST_MS,
} from '../services/stt/VoxtralRealtimeClient';
import type { NoticeKey } from '../store/conversationStore';
import { useFollowStore, type FollowLine } from '../store/followStore';
import { useSettingsStore } from '../store/settingsStore';
import { Button, FadeEdges, Text, color, space } from '../ui';
import { VoiceBadge } from './follow/VoiceBadge';
import { SwitchRow } from './settings/SwitchRow';

/** As tall as the list's own padding, so nothing at rest is dimmed. */
const FADE_PX = space.xl;

const LineRow = React.memo(function LineRow({ line }: { readonly line: FollowLine }): React.JSX.Element {
  const ui = useUi();
  const { translatedText, sourceText, stage } = line;
  const translated = translatedText !== null && translatedText !== sourceText;
  return (
    <View style={styles.line}>
      {line.voice !== null && <VoiceBadge voice={line.voice} />}
      <View style={styles.words}>
        {translated && (
          <Text variant="displayHero" tone="fg">
            {translatedText}
          </Text>
        )}
        {/* The original leads until there is a translation to read. */}
        <Text
          variant={translated ? 'bodySmall' : 'body'}
          tone={translated || stage !== 'done' ? 'fgMuted' : 'fg'}>
          {sourceText}
        </Text>
        {stage === 'error' && (
          <Text variant="bodySmall" tone="error">
            {ui.follow.failed}
          </Text>
        )}
      </View>
    </View>
  );
});

function problemText(problem: NoticeKey, ui: UiStrings, ownerLanguage: string): string {
  switch (problem) {
    case 'micPermission':
    case 'keyInvalid':
    case 'noApiAccess':
      return stringsFor(ownerLanguage).notices[problem];
    default:
      return ui.follow.problem;
  }
}

function Intro({ languages }: { readonly languages: string }): React.JSX.Element {
  const ui = useUi();
  return (
    <View style={styles.intro}>
      <Text variant="serifHero" tone="fg" style={styles.languages}>
        {languages}
      </Text>
      <Text variant="body" tone="fg">
        {ui.follow.intro}
      </Text>
      <Text variant="body" tone="fgMuted">
        {ui.follow.tips}
      </Text>
      <Text variant="body" tone="fgMuted">
        {ui.follow.numbers}
      </Text>
    </View>
  );
}

interface FollowScreenProps {
  /** The real one, unless a test brings its own. */
  readonly session?: FollowSession;
}

export function FollowScreen({ session = getFollowSession() }: FollowScreenProps): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const ui = useUi();
  const owner = useSettingsStore((s) => s.personA.language);
  const guest = useSettingsStore((s) => s.personB.language);
  const second = useSettingsStore((s) => s.guestSecondLanguage);
  const status = useFollowStore((s) => s.status);
  const lines = useFollowStore((s) => s.lines);
  const problem = useFollowStore((s) => s.problem);
  const voiceState = useFollowStore((s) => s.voiceState);
  const readAloud = useFollowStore((s) => s.readAloud);
  const newestFirst = useMemo(() => [...lines].reverse(), [lines]);
  const fade = useSharedValue<number>(FADE_PX);

  useEffect(() => {
    session.enter(owner);
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') session.background();
    });
    return () => {
      sub.remove();
      session.leave();
    };
  }, [session, owner]);

  const extra = secondGuestLanguage(second, owner, guest);
  const room = extra === null ? [guest] : [guest, extra];

  const start = (): void => {
    const settings = useSettingsStore.getState();
    void session.start({
      apiKey: settings.mistralApiKey,
      translationModel: settings.translationModel,
      sttModel: settings.sttModel,
      sttStreamingDelayMs:
        settings.transcriptionMode === 'fast' ? STREAMING_DELAY_FAST_MS : STREAMING_DELAY_ACCURATE_MS,
      people: settings.people,
      ownerLanguage: owner,
      roomLanguages: room,
    });
  };

  const nameOf = (code: string): string =>
    Object.entries(ui.languageNames).find(([known]) => known === code)?.[1] ?? code;
  const listening = status !== 'off';
  const statusText = {
    off: problem === null ? null : problemText(problem, ui, owner),
    starting: ui.follow.starting,
    listening: ui.follow.listening,
    reconnecting: ui.follow.reconnecting,
  }[status];

  return (
    <View style={styles.root}>
      {lines.length === 0 ? (
        <View style={styles.list}>
          <Intro languages={ui.follow.languages(room.map(nameOf).join(', '), nameOf(owner))} />
        </View>
      ) : (
        <FadeEdges top={fade} bottom={fade} style={styles.list}>
          {/* Inverted: the newest line is the list's start, so it stays in view
              as lines come in, unless the reader has scrolled back. */}
          <FlatList
            inverted
            data={newestFirst}
            keyExtractor={(line) => String(line.id)}
            renderItem={({ item }) => <LineRow line={item} />}
            maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 120 }}
            contentContainerStyle={styles.listContent}
          />
        </FadeEdges>
      )}

      <View style={[styles.controls, { paddingBottom: insets.bottom + space.md }]}>
        {statusText !== null && (
          <Text
            variant="serif"
            tone={status === 'off' ? 'error' : status === 'reconnecting' ? 'warn' : 'fgMuted'}
            accessibilityLiveRegion="polite"
            style={styles.status}>
            {statusText}
          </Text>
        )}
        <SwitchRow
          label={ui.follow.voice}
          hint={ui.follow.voiceHint}
          on={readAloud}
          onChange={(on) => session.setReadAloud(on)}
        />
        {readAloud && (
          <Text variant="bodySmall" tone={voiceState === 'ready' ? 'fgMuted' : 'warn'} style={styles.voiceState}>
            {ui.follow.voiceStates[voiceState]}
          </Text>
        )}
        <Button
          label={listening ? ui.follow.stop : ui.follow.start}
          variant={listening ? 'secondary' : 'primary'}
          onPress={() => (listening ? session.stop() : start())}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  list: { flex: 1 },
  listContent: { paddingVertical: FADE_PX, paddingHorizontal: space.xl },
  intro: { flex: 1, justifyContent: 'center', gap: space.md, paddingHorizontal: space.xl },
  languages: { marginBottom: space.xs },
  line: { flexDirection: 'row', gap: space.sm, paddingVertical: space.sm },
  words: { flex: 1, gap: space.xxs },
  controls: { paddingHorizontal: space.xl, paddingTop: space.xs },
  status: { textAlign: 'center' },
  voiceState: { marginBottom: space.md },
});
