// ConversationScreen — bidirectional translation surface (Dusk).

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Linking,
  Pressable,
  StatusBar,
  StyleSheet,
  View,
  type AppStateStatus,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSettingsStore } from '../store/settingsStore';
import { useConversationStore, type NoticeAction } from '../store/conversationStore';
import { useNetworkStore } from '../store/networkStore';
import { getOrchestrator } from '../services/pipeline/orchestrator';
import { validateMistralApiKey } from '../services/auth/validateApiKey';
import { keyStatusAfter } from './settings/keyStatus';
import {
  STREAMING_DELAY_ACCURATE_MS,
  STREAMING_DELAY_FAST_MS,
} from '../services/stt/VoxtralRealtimeClient';
import type { PersonId } from '../app/types';
import type { RootStackParamList } from '../navigation/types';
import { HANDS_FREE_ENABLED } from '../app/featureFlags';
import { stringsFor } from '../i18n/strings';
import { uiStrings, useUi } from '../i18n/ui';
import {
  DuskBackdrop,
  LanguagePickerSheet,
  SeamControl,
  Text,
  color,
  haptics,
  space,
} from '../ui';
import type { SeamControlMode } from '../ui/primitives/SeamControl';
import { SeamBloom } from '../ui/animations/SeamBloom';
import { SpeakerHalf } from './conversation/SpeakerHalf';
import { NetworkPill } from './conversation/NetworkPill';
import { findLastTurn, useTurnHaptics } from './conversation/helpers';
import { CHROME_MAX_FONT_SCALE } from './conversation/halfLayout';
import { stopArmed } from './conversation/thread';

type Props = NativeStackScreenProps<RootStackParamList, 'Conversation'>;

type PickerSlot = 'partner' | 'self' | null;

/** Delay before prewarm after a key/model change — absorbs typing bursts. */
const PREWARM_DEBOUNCE_MS = 500;
/** Delay before silently validating a key the user never verified. */
const BACKGROUND_VALIDATE_DELAY_MS = 800;
/** How long "tap a button to exit" stays beside the discs each time
 *  hands-free starts. */
const HF_HINT_MS = 5000;
/** Android's own text-to-speech settings page, where a voice is installed. */
const TTS_SETTINGS_INTENT = 'com.android.settings.TTS_SETTINGS';

export function ConversationScreen({ navigation }: Props): React.JSX.Element {
  const insets = useSafeAreaInsets();
  const personA = useSettingsStore(s => s.personA);
  const personB = useSettingsStore(s => s.personB);
  const setPersonLanguage = useSettingsStore(s => s.setPersonLanguage);
  const apiKey = useSettingsStore(s => s.mistralApiKey);
  const keyStatus = useSettingsStore(s => s.keyStatus);
  const setKeyStatus = useSettingsStore(s => s.setKeyStatus);
  const translationModel = useSettingsStore(s => s.translationModel);
  const transcriptionMode = useSettingsStore(s => s.transcriptionMode);
  const sttModel = useSettingsStore(s => s.sttModel);
  const people = useSettingsStore(s => s.people);
  const guestSecondLanguage = useSettingsStore(s => s.guestSecondLanguage);
  const hfDiscovered = useSettingsStore(s => s.hfDiscovered);
  const setHfDiscovered = useSettingsStore(s => s.setHfDiscovered);
  const turns = useConversationStore(s => s.turns);
  const activeTurnId = useConversationStore(s => s.activeTurnId);
  const conversationMode = useConversationStore(s => s.mode);
  const hfActiveSpeaker = useConversationStore(s => s.hfActiveSpeaker);
  const hfActivity = useConversationStore(s => s.hfActivity);
  const notices = useConversationStore(s => s.notices);
  const networkState = useNetworkStore(s => s.state);
  const [pickerSlot, setPickerSlot] = useState<PickerSlot>(null);
  const [hfFirstRun, setHfFirstRun] = useState(false);
  const [isHfPaused, setIsHfPaused] = useState(false);
  const [hfHint, setHfHint] = useState(false);
  // When the last push-to-talk hold was let go — see `stopArmed`.
  const releasedAtRef = useRef(0);

  // SeamBloom directional pulse state.
  const [seamPulseDir, setSeamPulseDir] = useState<0 | 1 | -1>(0);
  const prevHfSpeakerRef = useRef<PersonId | null>(null);

  // configure() is cheap and must be current before any turn; prewarm() opens
  // a real network request, so it's debounced and gated on a validated key —
  // typing a 64-char key must not fire dozens of doomed completions.
  useEffect(() => {
    getOrchestrator().configure({
      apiKey,
      translationModel,
      sttModel,
      sttStreamingDelayMs:
        transcriptionMode === 'fast'
          ? STREAMING_DELAY_FAST_MS
          : STREAMING_DELAY_ACCURATE_MS,
      people,
      guestSecondLanguage,
    });
    if (!apiKey || keyStatus !== 'valid') return;
    const timer = setTimeout(() => {
      void getOrchestrator().prewarm().catch(() => {});
    }, PREWARM_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [apiKey, translationModel, transcriptionMode, sttModel, people, guestSecondLanguage, keyStatus]);

  // A key that was pasted but never verified gets checked silently in the
  // background: garbage flips to 'invalid' (banner + disabled discs) instead
  // of sailing into a failing first turn under a green badge. An account that
  // had no API access is asked again the same way, so adding credit at Mistral
  // heals here without a trip through Settings; the same verdict twice sets
  // the same status and does not re-run this.
  useEffect(() => {
    if (!apiKey || networkState === 'offline') return;
    if (keyStatus !== 'unvalidated' && keyStatus !== 'noApiAccess') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void validateMistralApiKey(apiKey).then(result => {
        if (cancelled) return;
        // network/unknown leave it where it was — never punish a flaky link.
        setKeyStatus(keyStatusAfter(result, keyStatus));
      });
    }, BACKGROUND_VALIDATE_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [apiKey, keyStatus, networkState, setKeyStatus]);

  // Tear down live audio when the app backgrounds or the screen unmounts —
  // leaving the mic/WS open in either state would silently capture audio.
  // HF tears down its session; a mid-flight PTT turn is cancelled quietly.
  useEffect(() => {
    const teardown = () => {
      if (getOrchestrator().isHandsFreeActive()) {
        void getOrchestrator().disableHandsFree().catch(() => {});
      } else {
        void getOrchestrator().cancelTurn().catch(() => {});
      }
    };
    const onAppStateChange = (next: AppStateStatus) => {
      if (next !== 'active') teardown();
    };
    const sub = AppState.addEventListener('change', onAppStateChange);
    return () => {
      sub.remove();
      teardown();
    };
  }, []);

  // Leaving for Settings keeps this screen mounted underneath, so the effect
  // above does not run. A hold cannot survive the trip — the finger has left
  // the disc — but a recording a screen reader toggled on can, and would keep
  // the microphone open for as long as the owner stays away. Hands-free is
  // left alone: it is a mode somebody switched on, not a press in progress.
  useEffect(
    () =>
      navigation.addListener('blur', () => {
        if (getOrchestrator().isHandsFreeActive()) return;
        void getOrchestrator().cancelTurn().catch(() => {});
      }),
    [navigation],
  );

  // The same for a language sheet opening over the thread: whoever is
  // recording is done speaking for now. Ended, not cancelled — what was said
  // is still translated, as on a release.
  useEffect(() => {
    if (pickerSlot === null) return;
    void getOrchestrator().endTurn().catch(() => {});
  }, [pickerSlot]);

  const activeTurn = useMemo(
    () => turns.find(t => t.id === activeTurnId) ?? null,
    [turns, activeTurnId],
  );
  const lastTurnA = useMemo(() => findLastTurn(turns, 'person_a'), [turns]);
  const lastTurnB = useMemo(() => findLastTurn(turns, 'person_b'), [turns]);

  useTurnHaptics(activeTurn, lastTurnA, lastTurnB);

  // Track HF first-run state. Reset prevHfSpeakerRef on enter so the first
  // pulse of a fresh HF session always fires (even if it matches the last
  // speaker of the previous session).
  const prevModeRef = useRef(conversationMode);
  useEffect(() => {
    if (prevModeRef.current !== conversationMode) {
      if (conversationMode === 'hf') {
        setHfFirstRun(true);
        prevHfSpeakerRef.current = null;
      }
      if (conversationMode === 'ptt') setHfFirstRun(false);
      prevModeRef.current = conversationMode;
    }
  }, [conversationMode]);

  // In hands-free a disc looks like the talk button it is in push-to-talk,
  // and touching it switches the mode off. Each time the mode starts, both
  // halves say so beside the disc for a few seconds.
  useEffect(() => {
    if (conversationMode !== 'hf') return;
    setHfHint(true);
    const timer = setTimeout(() => setHfHint(false), HF_HINT_MS);
    return () => {
      clearTimeout(timer);
      setHfHint(false);
    };
  }, [conversationMode]);

  // Clear HF first-run when first translation fires.
  useEffect(() => {
    if (hfActiveSpeaker !== null && hfFirstRun) setHfFirstRun(false);
  }, [hfActiveSpeaker, hfFirstRun]);

  // Derive SeamBloom pulse direction from HF active speaker transitions.
  useEffect(() => {
    const prev = prevHfSpeakerRef.current;
    const curr = hfActiveSpeaker;
    prevHfSpeakerRef.current = curr;

    if (curr !== null && curr !== prev) {
      // person_b (top) speaking → translation goes to person_a (bottom) → pulse downward (1)
      // person_a (bottom) speaking → translation goes to person_b (top) → pulse upward (-1)
      const dir: 1 | -1 = curr === 'person_b' ? 1 : -1;
      setSeamPulseDir(dir);
      const t = setTimeout(() => setSeamPulseDir(0), 500);
      return () => clearTimeout(t);
    }
  }, [hfActiveSpeaker]);

  const noKey = apiKey.trim() === '';
  // Discs disable for a MISSING or definitively INVALID key. A merely
  // unverified key stays usable — background validation is racing, and an
  // offline start with a good stored key must not lock the table. An account
  // without API access ('noApiAccess') stays usable too: that verdict rests on
  // reading a 402 nobody here has seen from the live service, and it clears
  // the moment credit is added — a turn that does fail says to open Settings.
  const keyBlocked = noKey || keyStatus === 'invalid';
  const hasLanguages = Boolean(personA.language && personB.language);
  const showHfToggle = HANDS_FREE_ENABLED && !keyBlocked && hasLanguages;
  const isHfActive = conversationMode === 'hf';

  // Offline → pause HF; back online → resume. Keep UI mode='hf' throughout
  // so the microcopy can switch to "hands-free paused — offline" without
  // tearing down the Voxtral session.
  useEffect(() => {
    if (!isHfActive) {
      if (isHfPaused) setIsHfPaused(false);
      return;
    }
    if (networkState === 'offline' && !isHfPaused) {
      setIsHfPaused(true);
      void getOrchestrator().pauseHandsFree().catch(err => {
        console.warn('[Conversation] pauseHandsFree failed:', err);
      });
    } else if (networkState === 'online' && isHfPaused) {
      void getOrchestrator()
        .resumeHandsFree()
        .then(() => setIsHfPaused(false))
        .catch(err => {
          console.warn('[Conversation] resumeHandsFree failed:', err);
        });
    }
  }, [networkState, isHfActive, isHfPaused]);

  const handleMicPressIn = (speakerId: PersonId) => {
    if (keyBlocked || isHfActive) return;
    if (activeTurn && activeTurn.stage !== 'done' && activeTurn.stage !== 'error') return;
    const sourceLang = speakerId === 'person_a' ? personA.language : personB.language;
    const targetLang = speakerId === 'person_a' ? personB.language : personA.language;
    if (!sourceLang || !targetLang) return;

    // Known-offline press: answer immediately in the speaker's language
    // instead of opening a socket that dies against the handshake timeout.
    if (networkState === 'offline') {
      useConversationStore.getState().setNotice(speakerId, { key: 'offline', kind: 'info' });
      return;
    }

    void getOrchestrator()
      .beginTurn({ speakerId, sourceLang, targetLang })
      .catch(err => console.warn('[Conversation] turn failed:', err));
  };

  const handleMicPressOut = () => {
    if (isHfActive) return;
    releasedAtRef.current = Date.now();
    void getOrchestrator().endTurn().catch(err => {
      console.warn('[Conversation] endTurn failed:', err);
    });
  };

  // Tap on the live translation → in PTT, stop this turn (both discs
  // unlock); in HF, skip the rest of the readback — a long translation
  // nobody needs spoken to the end shouldn't hold the conversation hostage.
  const handleInterrupt = useCallback(() => {
    haptics.tick();
    if (isHfActive) {
      getOrchestrator().skipHfTurn();
      return;
    }
    void getOrchestrator().cancelTurn().catch(err => {
      console.warn('[Conversation] cancelTurn failed:', err);
    });
  }, [isHfActive]);

  // The visible way to do the same in push-to-talk: once the speaker has let
  // go, both discs show a stop square. Not in hands-free, where a tap on a
  // disc already means "leave hands-free".
  const handleStop = useCallback(() => {
    if (!stopArmed(Date.now(), releasedAtRef.current)) return;
    handleInterrupt();
  }, [handleInterrupt]);

  // The step a notice offers its reader. Only the owner's half carries one.
  const handleNoticeAction = useCallback(
    (action: NoticeAction) => {
      if (action === 'parlySettings') {
        navigation.navigate('Settings');
        return;
      }
      const opening =
        action === 'ttsSettings'
          ? // Not every phone has that page under this name: fall back to
            // the app's own system page rather than do nothing.
            Linking.sendIntent(TTS_SETTINGS_INTENT).catch(() => Linking.openSettings())
          : Linking.openSettings();
      void opening.catch(err => {
        console.warn('[Conversation] could not open phone settings:', err);
      });
    },
    [navigation],
  );

  const handleHfTap = useCallback(() => {
    if (!isHfActive) return;
    void getOrchestrator().disableHandsFree().catch(err => {
      console.warn('[Conversation] disableHandsFree failed:', err);
    });
  }, [isHfActive]);

  const handleToggleHf = useCallback(() => {
    // Any deliberate press on the seam control proves the reader found it —
    // retire the discoverability hint for good.
    if (!hfDiscovered) setHfDiscovered(true);
    if (isHfActive) {
      void getOrchestrator().disableHandsFree().catch(err => {
        console.warn('[Conversation] disableHandsFree failed:', err);
      });
    } else {
      const { language: pairA } = personA;
      const { language: pairB } = personB;
      if (!pairA || !pairB) return;
      const orchestrator = getOrchestrator();
      // Hands-free cannot start over a push-to-talk turn, and a tap that does
      // nothing is the one answer this control may not give: the turn in
      // flight is stopped first, exactly as its stop square would, and the
      // mode the tap asked for follows. `cancelTurn` is a no-op when idle.
      void orchestrator
        .cancelTurn()
        .then(() => orchestrator.enableHandsFree(pairA, pairB))
        .catch(err => {
          console.warn('[Conversation] enableHandsFree failed:', err);
        });
    }
  }, [isHfActive, personA, personB, hfDiscovered, setHfDiscovered]);

  const onPickLanguage = (code: string) => {
    if (pickerSlot === 'partner') setPersonLanguage('B', code);
    else if (pickerSlot === 'self') setPersonLanguage('A', code);
    setPickerSlot(null);
  };

  const topActiveTurn = activeTurn?.speakerId === 'person_b' ? activeTurn : null;
  const bottomActiveTurn = activeTurn?.speakerId === 'person_a' ? activeTurn : null;

  const firstRun = !noKey && turns.length === 0;

  const topIncomingTurn = lastTurnA;
  const bottomIncomingTurn = lastTurnB;

  // The half-duplex lock, made honest in the affordance (not just a silent
  // guard): while one person is recording, only their own disc stays live
  // (they're holding it) and the other is visibly disabled. From the release
  // until the turn is over, neither disc can start anything — both become the
  // way to stop the translation instead (`canStop`).
  const turnBusy =
    !isHfActive &&
    activeTurn !== null &&
    activeTurn.stage !== 'done' &&
    activeTurn.stage !== 'error';
  const recordingSide =
    turnBusy && activeTurn?.stage === 'recording' ? activeTurn.speakerId : null;
  const canStop = turnBusy && recordingSide === null;
  const discDisabled = (side: PersonId): boolean =>
    keyBlocked || (recordingSide !== null && recordingSide !== side);

  // Hands-free lives on the seam now (SeamControl), not in the footer.
  const hfMode: SeamControlMode = !isHfActive ? 'off' : isHfPaused ? 'paused' : 'on';

  // The key banner is the owner's business, so it speaks the app language
  // (src/i18n/ui), like the Settings page it leads to.
  const ui = useUi();
  // Each half's chrome speaks its reader's conversation language.
  const ownerStrings = stringsFor(personA.language);
  const bannerCopy = noKey
    ? ui.banner.noKey
    : keyStatus === 'invalid'
    ? ui.banner.invalid
    : null;

  return (
    <View style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor={color.bg} />
      <DuskBackdrop />

      {/* SeamBloom — the horizon breathes in the direction the turn went. */}
      {isHfActive && <SeamBloom pulseDirection={seamPulseDir} />}

      {/* TOP HALF — rotated 180deg so the partner sees everything upright. */}
      <View style={styles.half}>
        <View style={styles.flipped}>
          <SpeakerHalf
            speakerId="person_b"
            speakerLanguage={personB.language}
            partnerLanguage={personA.language}
            turns={turns}
            activeTurn={topActiveTurn}
            incomingTurn={topIncomingTurn}
            notice={notices.person_b}
            accent={color.accentB}
            accentRing={color.accentBRing}
            accentEdge={color.accentBEdge}
            // Same row as the bottom half, seen from the partner's side:
            // chip in their left corner, pill in their right, kept clear of
            // the status bar by the edge padding.
            identityAt="edge"
            edgePadding={insets.top + space.xxs}
            edgeContent={<NetworkPill state={networkState} lang={personB.language} />}
            disabled={discDisabled('person_b')}
            firstRun={firstRun}
            canStop={canStop}
            firstHfRun={hfFirstRun}
            hfHint={hfHint}
            // The guest's picker reads in the guest's language where the
            // interface ships in it (English otherwise) — so does its name.
            changeLanguageLabel={uiStrings(personB.language).picker.title}
            onPressIn={() => handleMicPressIn('person_b')}
            onPressOut={handleMicPressOut}
            onTap={handleHfTap}
            onInterrupt={handleInterrupt}
            onStop={handleStop}
            onChangeLanguage={() => setPickerSlot('partner')}
          />
        </View>
      </View>

      {/* BOTTOM HALF — user's upright view. */}
      <View style={styles.half}>
        <SpeakerHalf
          speakerId="person_a"
          speakerLanguage={personA.language}
          partnerLanguage={personB.language}
          turns={turns}
          activeTurn={bottomActiveTurn}
          incomingTurn={bottomIncomingTurn}
          notice={notices.person_a}
          accent={color.accentA}
          accentRing={color.accentARing}
          accentEdge={color.accentAEdge}
          // One row along the bottom of the screen, just above the gesture
          // bar: language chip in the left corner, pill + settings in the right.
          identityAt="edge"
          edgePadding={insets.bottom + space.xxs}
          edgeContent={
            <View style={styles.bottomEdge}>
              {/* The pill lives on BOTH edges — connection state must be
                  readable without turning the phone around. */}
              <NetworkPill state={networkState} lang={personA.language} />
              {!keyBlocked && hasLanguages && (
                <Pressable
                  style={[styles.settingsHit, styles.followHit]}
                  onPress={() => navigation.navigate('Follow')}
                  hitSlop={{ top: 8, bottom: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={ui.follow.title}>
                  <Text variant="serif" tone="fgMuted" maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
                    {ui.follow.link}
                  </Text>
                </Pressable>
              )}
              <View style={styles.edgeGap} />
              <Pressable
                style={styles.settingsHit}
                onPress={() => navigation.navigate('Settings')}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={ownerStrings.openSettings}>
                {/* fgMuted: this word is the only way to the settings. */}
                <Text variant="serif" tone="fgMuted" maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
                  {ownerStrings.settings}
                </Text>
              </Pressable>
            </View>
          }
          disabled={discDisabled('person_a')}
          firstRun={firstRun}
          canStop={canStop}
          firstHfRun={hfFirstRun}
          hfHint={hfHint}
          changeLanguageLabel={ui.picker.title}
          onPressIn={() => handleMicPressIn('person_a')}
          onPressOut={handleMicPressOut}
          onTap={handleHfTap}
          onInterrupt={handleInterrupt}
          onStop={handleStop}
          onNoticeAction={handleNoticeAction}
          onChangeLanguage={() => setPickerSlot('self')}
        />
      </View>

      {/* Hands-free control — a neutral voice wave seated dead-centre on the
          seam. The wave is the only live element in HF; the discs stay quiet. */}
      {showHfToggle && (
        <SeamControl
          mode={hfMode}
          activity={hfActivity}
          // Until first use, the wave carries its name — one label per
          // reader, each in their own language, the top one flipped.
          hintTop={hfDiscovered ? null : stringsFor(personB.language).handsFree}
          hintBottom={hfDiscovered ? null : ownerStrings.handsFree}
          accessibilityLabel={ownerStrings.a11yHandsFree}
          pausedLabel={ownerStrings.notices.hfPaused}
          onToggle={handleToggleHf}
        />
      )}

      {bannerCopy && (
        <View style={styles.bannerWrap} pointerEvents="box-none">
          <Pressable
            style={styles.banner}
            accessibilityRole="button"
            accessibilityLabel={`${bannerCopy.body} ${bannerCopy.hint}`}
            onPress={() => navigation.navigate('Settings')}>
            <Text variant="caption" tone="fgMuted" style={styles.bannerEyebrow}>
              {bannerCopy.eyebrow.toUpperCase()}
            </Text>
            <Text variant="body" tone="fg" style={styles.bannerBody}>
              {bannerCopy.body}
            </Text>
            <Text variant="bodySmall" tone="fgMuted" style={styles.bannerHint}>
              {bannerCopy.hint}
            </Text>
          </Pressable>
        </View>
      )}

      <LanguagePickerSheet
        side="top"
        visible={pickerSlot === 'partner'}
        uiLanguage={personB.language}
        selectedCode={personB.language}
        excludeCode={personA.language}
        onSelect={onPickLanguage}
        onClose={() => setPickerSlot(null)}
      />
      <LanguagePickerSheet
        side="bottom"
        visible={pickerSlot === 'self'}
        selectedCode={personA.language}
        excludeCode={personB.language}
        onSelect={onPickLanguage}
        onClose={() => setPickerSlot(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.bg },
  half: { flex: 1 },
  flipped: { flex: 1, transform: [{ rotate: '180deg' }] },

  // The link is a word; its touch box is a full 48 pt square-or-wider that
  // reaches into the screen margin, so the word still sits on the margin line.
  settingsHit: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: 'center',
    alignItems: 'flex-end',
    paddingHorizontal: space.sm,
    marginRight: -space.sm,
  },
  // Between two neighbours, not at the margin: no overhang, and no gap of its
  // own beyond the padding.
  followHit: { marginRight: 0, paddingRight: 0 },
  bottomEdge: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  // With the link's own left padding this keeps pill and word 20 pt apart.
  edgeGap: {
    width: space.lg - space.sm,
  },

  bannerWrap: {
    position: 'absolute',
    left: space.lg,
    right: space.lg,
    top: '47%',
    alignItems: 'center',
  },
  banner: {
    backgroundColor: color.bgElevated,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    minWidth: 240,
  },
  bannerEyebrow: {
    marginBottom: 6,
  },
  bannerBody: {
    marginBottom: 4,
  },
  bannerHint: {},
});
