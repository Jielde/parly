import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LayoutChangeEvent, TextStyle } from 'react-native';
import { Pressable, StyleSheet, Text as RNText, View, useWindowDimensions } from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  runOnJS,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
  Easing,
} from 'react-native-reanimated';
import type { NoticeAction, SpeakerNotice, Turn } from '../../store/conversationStore';
import { useConversationStore } from '../../store/conversationStore';
import type { PersonId } from '../../app/types';
import { getLanguage } from '../../app/languages';
import { noticeText, stringsFor } from '../../i18n/strings';
import { stageMicrocopy } from './helpers';
import { fadeBand, hiddenAbove, hiddenBelow } from './fade';
import { LanguageChip } from './LanguageChip';
import {
  CHROME_MAX_FONT_SCALE,
  FADE_REST_PX,
  SEAM_CLEARANCE,
  STATUS_ROW_GAP,
  STATUS_ROW_MIN,
  feedHeight,
  planHalf,
  statusRowHeight,
} from './halfLayout';
import { LIVE_TAIL_UNITS, heroStepFor, tailByUnits } from './textFit';
import { buildFeed, heroIndex, statusStage } from './thread';
import {
  READER_AWAY,
  READER_END,
  READER_LIVE,
  liveOffset,
  readerPosition,
  reattachIn,
  type ReaderPosition,
} from './threadScroll';
import {
  FadeEdges,
  PTTButton,
  StateMorph,
  Text,
  color,
  font,
  motion,
  radius,
  space,
} from '../../ui';
import type { DiscMode } from '../../ui/primitives/PTTButton';
import { DISC_SIZE_HF, roomBesideDisc } from '../../ui/primitives/discGeometry';

// ── History feed ────────────────────────────────────────────────────────────
//
// Each half carries the whole conversation, readable by ITS reader without
// turning the phone: partner turns render their translation (already in the
// reader's language), the reader's own turns render what they said (their
// words, their language). The newest partner message keeps the hero
// treatment; everything older recedes into a quieter, smaller register the
// reader can scroll back through. What goes in the feed is decided in
// ./thread; how much room text takes is estimated in ./textFit.

/** Share of the text column a partner line may take (`maxWidth` below). */
const PARTNER_COLUMN = 0.88;

const HistoryLine = React.memo(function HistoryLine({
  kind,
  text,
  edge,
  failed,
  failedLabel,
}: {
  readonly kind: 'partner' | 'own';
  readonly text: string;
  /** Outline colour of the reader's own lines. */
  readonly edge: string;
  /** Own sentence whose turn failed — see `FeedItem.failed`. */
  readonly failed: boolean;
  /** The word "error" in the reader's language, for screen readers. */
  readonly failedLabel: string;
}): React.JSX.Element {
  // A sentence that did not get through keeps its bubble and its type — it is
  // still what the speaker said — and gets one small dot in the error tint
  // beside it: enough to tell it from the ones that were translated.
  if (kind === 'own' && failed) {
    return (
      <View style={styles.ownFailed} accessible accessibilityLabel={`${failedLabel}: ${text}`}>
        <View style={styles.failedDot} />
        <View style={[styles.ownBubble, styles.ownBubbleInRow, { borderColor: edge }]}>
          <Text variant="serif" tone="fgMuted">
            {text}
          </Text>
        </View>
      </View>
    );
  }
  // Read as a thread: what the partner said sits at the reader's left in the
  // sans "reading" voice; the reader's own words sit at their right, set
  // apart in a thin outline and the serif chrome voice — a quote of
  // themselves, not a reading.
  return kind === 'partner' ? (
    <RNText style={styles.historyPartner}>{text}</RNText>
  ) : (
    <View style={[styles.ownBubble, { borderColor: edge }]}>
      <Text variant="serif" tone="fgMuted">
        {text}
      </Text>
    </View>
  );
});

/** Scroll slack (px) beyond which the reader counts as "away from live". */
const DETACH_SLACK_PX = 56;
/** Height the history's dissolve deepens to once text has scrolled out past that end: one line of
 *  the largest type in the feed, so no line is ever cut through its middle. */
const FADE_FULL_PX = font.displayHero.lineHeight;
/** Smallest side a control of this half may be touched at. */
const TOUCH_MIN_PX = 48;
/** Drawn diameter of the jump-to-latest control. */
const JUMP_SIZE = 30;
/** Diameter of the dot that marks unseen text on it. */
const JUMP_DOT = 8;
/** How long a reader who scrolled away is left alone, after their last touch,
 *  before a turn that has just started brings the thread back to it. */
const REATTACH_IDLE_MS = 1500;

// ── SpeakerHalf ─────────────────────────────────────────────────────────────

export interface SpeakerHalfProps {
  readonly speakerId: PersonId;
  readonly speakerLanguage: string;
  readonly partnerLanguage: string;
  /** Full conversation — each half derives its own reader's view. */
  readonly turns: readonly Turn[];
  readonly activeTurn: Turn | null;
  readonly incomingTurn: Turn | null;
  /** Notice addressed to THIS half's reader, rendered in their language.
   *  Errors land on the speaker's own half — they are the one who can act. */
  readonly notice: SpeakerNotice | null;
  readonly accent: string;
  readonly accentRing: string;
  /** Outline of this speaker's own lines in the feed. */
  readonly accentEdge: string;
  /** Where this half's language chip lives. `row`: in the status row above
   *  the disc. `edge`: at the start of the pinned edge row, with `edgeContent`
   *  at its end — the disc then sits centred above that row. */
  readonly identityAt: 'row' | 'edge';
  /** Padding past the edge row: the safe-area inset on this half's outer edge
   *  plus breathing room. Keeps the row clear of the status / gesture bar. */
  readonly edgePadding: number;
  /** What the pinned edge row carries besides the chip. */
  readonly edgeContent: React.ReactNode;
  readonly disabled: boolean;
  /** Push-to-talk, after the release: a tap on the disc stops the turn. */
  readonly canStop: boolean;
  readonly firstRun: boolean;
  /** Show the HF welcome card ("Just speak. Tap any disc to exit."). */
  readonly firstHfRun?: boolean;
  /** Hands-free has just been switched on: say, beside the disc, that
   *  touching it is the way out. */
  readonly hfHint: boolean;
  /** "Choose a language", in this reader's language, for screen readers. */
  readonly changeLanguageLabel: string;
  readonly onPressIn: () => void;
  readonly onPressOut: () => void;
  /** Fired on a single tap in HF mode — typically exits hands-free. */
  readonly onTap?: () => void;
  /** Tap on the streaming/spoken translation — interrupts (PTT) or skips
   *  the rest of the readback (HF). */
  readonly onInterrupt?: () => void;
  /** Tap on the disc while `canStop` — stops the turn in flight. */
  readonly onStop?: () => void;
  /** The reader took the step a notice offers (`SpeakerNotice.action`). */
  readonly onNoticeAction?: (action: NoticeAction) => void;
  readonly onChangeLanguage: () => void;
}

export function SpeakerHalf({
  speakerId,
  speakerLanguage,
  partnerLanguage,
  turns,
  activeTurn,
  incomingTurn,
  notice,
  accent,
  accentRing,
  accentEdge,
  identityAt,
  edgePadding,
  edgeContent,
  disabled,
  canStop,
  firstRun,
  firstHfRun = false,
  hfHint,
  changeLanguageLabel,
  onPressIn,
  onPressOut,
  onTap,
  onInterrupt,
  onStop,
  onNoticeAction,
  onChangeLanguage,
}: SpeakerHalfProps): React.JSX.Element {
  const speakerLang = getLanguage(speakerLanguage);
  const partnerLang = getLanguage(partnerLanguage);
  const t = stringsFor(speakerLanguage);

  const conversationMode = useConversationStore(s => s.mode);
  const hfUnroutedSpeaker = useConversationStore(s => s.hfUnroutedSpeaker);
  const hfLive = useConversationStore(s => s.hfLive);
  const errorMark = useConversationStore(s => s.errorMark);
  const handsFree = conversationMode === 'hf';

  // What this half has to share out. None of it depends on what has been
  // said, so the plan — and with it the disc — holds still through a
  // conversation and only changes with the window, the font scale or the mode.
  const { fontScale } = useWindowDimensions();
  const [halfSize, setHalfSize] = useState({ width: 0, height: 0 });
  const [edgeRowHeight, setEdgeRowHeight] = useState(0);
  const onHalfLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setHalfSize(prev => (prev.width === width && prev.height === height ? prev : { width, height }));
  };
  const onEdgeRowLayout = (e: LayoutChangeEvent) => {
    setEdgeRowHeight(e.nativeEvent.layout.height);
  };
  const chipOnEdge = identityAt === 'edge';
  const plan = planHalf(
    halfSize.height,
    edgeRowHeight + (chipOnEdge ? 0 : statusRowHeight(fontScale)),
    fontScale,
  );

  // Derive disc mode from conversation mode. In HF the disc never reacts
  // per-speaker — we don't know who is talking until audio is transcribed and
  // routed — so both discs hold the neutral resting look; the seam voice wave
  // is the only live element. See SeamControl.
  // In push-to-talk the recording look lasts exactly as long as the mic is
  // open: from the release on, a disc that kept pulsing would have people
  // talking into a closed mic.
  const recording = activeTurn !== null && activeTurn.stage === 'recording';
  const discMode: DiscMode = (() => {
    if (conversationMode !== 'ptt') return { kind: 'hf-idle' };
    if (recording) return { kind: 'ptt-active' };
    return canStop ? { kind: 'ptt-stop' } : { kind: 'ptt-idle' };
  })();

  // Disc + bloom blink down to 15% on an unrouted utterance from this side.
  const unroutedFade = useSharedValue(1);
  const hfUnroutedHere = hfUnroutedSpeaker === speakerId;
  useEffect(() => {
    if (hfUnroutedHere) {
      unroutedFade.value = withTiming(0.15, { duration: 80 });
      const timer = setTimeout(() => {
        unroutedFade.value = withTiming(1, { duration: 520 });
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [hfUnroutedHere, unroutedFade]);
  const unroutedFadeStyle = useAnimatedStyle(() => ({
    opacity: unroutedFade.value,
  }));

  const feed = useMemo(() => buildFeed(turns, speakerId), [turns, speakerId]);
  const heroIdx = heroIndex(feed);
  const hasHero = heroIdx !== -1;

  // Hero type for as long as the translation fits the room the feed has here.
  const feedRoom =
    feedHeight(
      halfSize.height,
      edgeRowHeight + (chipOnEdge ? 0 : statusRowHeight(fontScale)),
      handsFree ? DISC_SIZE_HF : plan.pttDiscSize,
    ) - FADE_REST_PX * 2;
  const columnWidth = (halfSize.width - space.xl * 2) * PARTNER_COLUMN;
  const heroFont: TextStyle =
    hasHero && heroStepFor(feed[heroIdx].text, columnWidth, feedRoom, fontScale) === 'compact'
      ? font.displayCompact
      : font.displayHero;

  const incomingStage = incomingTurn?.stage ?? null;

  const ownSource = activeTurn?.sourceText ?? '';

  const reveal = useSharedValue(0);
  useEffect(() => {
    reveal.value = hasHero
      ? withTiming(1, { duration: motion.normal, easing: Easing.out(Easing.quad) })
      : withTiming(0, { duration: motion.fast });
  }, [hasHero, reveal]);

  const bigStyle = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: (1 - reveal.value) * 6 }],
  }));

  // Live hands-free partial — the words appear on the speaker's own half
  // while they are still talking, so a long turn never looks like a dead
  // phone. Attribution comes from the text classifier's live guess.
  const hfLiveHere =
    conversationMode === 'hf' &&
    activeTurn === null &&
    hfLive !== null &&
    hfLive.side === speakerId &&
    hfLive.text.length > 0;

  // What this speaker is saying right now, written straight into the thread
  // where it will stay once the turn is done. Only its end is kept: the head
  // of a long turn is old news and must not push the conversation away.
  const liveOwn = hfLiveHere
    ? tailByUnits(hfLive.text, LIVE_TAIL_UNITS)
    : activeTurn !== null &&
        activeTurn.stage !== 'done' &&
        activeTurn.stage !== 'error' &&
        ownSource.trim().length > 0
      ? tailByUnits(ownSource.trim(), LIVE_TAIL_UNITS)
      : null;

  // ── Scroll position ──────────────────────────────────────────────────────
  //
  // The thread rests on its last line, with one exception: a translation that
  // is the newest thing in it is read from its FIRST line (see ./threadScroll).
  // A reader who scrolls somewhere else is left there — the ↓ control waits —
  // until they come back or a new turn starts.
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  // A conversation is read from its newest line; a welcome card is read from
  // its headline, so with nothing said yet the area stays at its start.
  const hasLiveEnd = feed.length > 0 || liveOwn !== null;
  // The translation the thread is anchored on: the hero, while nothing —
  // neither a reply nor the reader's own live words — has come after it.
  const anchorId =
    hasHero && heroIdx === feed.length - 1 && liveOwn === null ? feed[heroIdx].id : null;
  const newest = feed.length > 0 ? feed[feed.length - 1] : null;
  // Changes whenever something new is written at the end of the thread.
  const newestKey = `${feed.length}/${newest?.id ?? ''}/${newest?.text.length ?? 0}/${liveOwn !== null}`;
  // What the callbacks below need of the latest render.
  const live = useRef({ anchorId, hasLiveEnd, newestKey });
  useEffect(() => {
    live.current = { anchorId, hasLiveEnd, newestKey };
  });

  const attachedRef = useRef(true);
  const [detached, setDetachedState] = useState(false);
  // Attached, but resting above the end: there is more of this message below.
  const [held, setHeld] = useState(false);
  // `newestKey` as it was when the reader left; anything else since is unseen.
  const [leftAtKey, setLeftAtKey] = useState<string | null>(null);
  // Sizes and resting place as this thread last knew them.
  const geometry = useRef({ content: 0, viewport: 0, target: 0 });
  // Top of the hero in content coordinates, and whose top it is.
  const heroTop = useRef<{ id: string; y: number } | null>(null);
  // The hero the reader asked to see the end of: it is followed from then on.
  const releasedId = useRef<string | null>(null);
  const jumping = useRef(false);
  const dragging = useRef(false);
  const lastTouchAt = useRef(0);
  const reattachPending = useRef(false);
  const reattachTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinQueued = useRef(false);
  // Where the thread rests, for the scroll handler on the UI thread.
  const target = useSharedValue(0);
  const position = useSharedValue<ReaderPosition>(READER_LIVE);

  const cancelReattach = useCallback(() => {
    if (reattachTimer.current !== null) clearTimeout(reattachTimer.current);
    reattachTimer.current = null;
  }, []);
  useEffect(() => cancelReattach, [cancelReattach]);

  const setAttached = useCallback(
    (attached: boolean) => {
      if (attached) {
        reattachPending.current = false;
        cancelReattach();
      } else if (attachedRef.current) {
        setLeftAtKey(live.current.newestKey);
      }
      attachedRef.current = attached;
      setDetachedState(!attached);
    },
    [cancelReattach],
  );

  /** Works out where the thread rests now and records it on both threads. */
  const rest = useCallback((): number => {
    const g = geometry.current;
    const { anchorId: id } = live.current;
    const top = heroTop.current;
    const anchorY =
      id !== null && top !== null && top.id === id && releasedId.current !== id ? top.y : null;
    const y = liveOffset(g.content, g.viewport, anchorY, FADE_FULL_PX);
    g.target = y;
    target.value = y;
    setHeld(Math.max(0, g.content - g.viewport) - y > DETACH_SLACK_PX);
    return y;
  }, [target]);

  // Streaming text grows the content every few frames, and the text area
  // itself changes height with the disc below it: each time, a reader who is
  // with the thread is put back where it rests. One frame later, so that the
  // content and the window have both reported their new size.
  const pin = useCallback(() => {
    if (pinQueued.current) return;
    pinQueued.current = true;
    requestAnimationFrame(() => {
      pinQueued.current = false;
      const y = rest();
      if (live.current.hasLiveEnd && attachedRef.current) {
        scrollRef.current?.scrollTo({ y, animated: false });
      }
    });
  }, [rest, scrollRef]);

  /** Brings the reader back to the thread. `toEnd`: they asked for the very
   *  end (the ↓ control), so a translation being held on its first line is
   *  followed from now on. */
  const goLive = useCallback(
    (toEnd: boolean) => {
      if (toEnd) releasedId.current = live.current.anchorId;
      jumping.current = true;
      setAttached(true);
      scrollRef.current?.scrollTo({ y: rest(), animated: true });
    },
    [rest, scrollRef, setAttached],
  );
  const jumpToLatest = useCallback(() => goLive(true), [goLive]);

  // The scroll handler reports each change of the reader's position. It
  // judged against a resting place that may be a frame old, so anything but
  // "live" is checked again here, where the thread was last sent is known.
  const onReaderMoved = useCallback(
    (reported: ReaderPosition, y: number) => {
      const g = geometry.current;
      const where =
        reported === READER_LIVE
          ? reported
          : readerPosition(y, g.content, g.viewport, g.target, DETACH_SLACK_PX);
      if (where === READER_AWAY) {
        // Still on the way of an animated jump.
        if (!jumping.current) setAttached(false);
        return;
      }
      jumping.current = false;
      setAttached(true);
      if (where === READER_END) {
        releasedId.current = live.current.anchorId;
        pin();
      }
    },
    [pin, setAttached],
  );

  // A turn that has just started matters more than history: a reader who
  // wandered off is brought back to it — once they have left the thread
  // alone for a moment, never from under their finger.
  const scheduleReattach = useCallback(() => {
    cancelReattach();
    if (!reattachPending.current || dragging.current) return;
    reattachTimer.current = setTimeout(() => {
      reattachTimer.current = null;
      if (!reattachPending.current || attachedRef.current || dragging.current) return;
      reattachPending.current = false;
      goLive(false);
    }, reattachIn(Date.now(), lastTouchAt.current, REATTACH_IDLE_MS));
  }, [cancelReattach, goLive]);
  const onDrag = useCallback(
    (down: boolean) => {
      dragging.current = down;
      lastTouchAt.current = Date.now();
      if (down) {
        jumping.current = false;
        cancelReattach();
      } else {
        scheduleReattach();
      }
    },
    [cancelReattach, scheduleReattach],
  );
  const newestTurnId = turns.length > 0 ? turns[turns.length - 1].id : null;
  useEffect(() => {
    if (attachedRef.current) return;
    reattachPending.current = true;
    scheduleReattach();
  }, [newestTurnId, scheduleReattach]);

  // The anchor comes and goes with what is newest in the thread.
  useEffect(() => {
    pin();
  }, [anchorId, pin]);

  // Scroll geometry, mirrored on the UI thread so the dissolve at each end can
  // follow what is actually hidden there (see ./fade).
  const offsetY = useSharedValue(0);
  const contentHeight = useSharedValue(0);
  const viewportHeight = useSharedValue(0);
  const fadeTop = useDerivedValue(() =>
    fadeBand(
      FADE_REST_PX,
      hiddenAbove(offsetY.value, contentHeight.value, viewportHeight.value),
      FADE_FULL_PX,
      viewportHeight.value,
    ),
  );
  // The live end only deepens once the reader has really left it. Streaming
  // text grows the content a frame or two before the scroll catches up; within
  // the same slack that counts as "still at the live end", that must not dim
  // the newest line.
  const fadeBottom = useDerivedValue(() =>
    fadeBand(
      FADE_REST_PX,
      hiddenBelow(offsetY.value, contentHeight.value, viewportHeight.value) - DETACH_SLACK_PX,
      FADE_FULL_PX,
      viewportHeight.value,
    ),
  );

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (e) => {
      offsetY.value = e.contentOffset.y;
      contentHeight.value = e.contentSize.height;
      viewportHeight.value = e.layoutMeasurement.height;
      const where = readerPosition(
        e.contentOffset.y,
        e.contentSize.height,
        e.layoutMeasurement.height,
        target.value,
        DETACH_SLACK_PX,
      );
      if (where !== position.value) {
        position.value = where;
        runOnJS(onReaderMoved)(where, e.contentOffset.y);
      }
    },
    onBeginDrag: () => {
      runOnJS(onDrag)(true);
    },
    onEndDrag: () => {
      runOnJS(onDrag)(false);
    },
  });
  const onContentSizeChange = (_width: number, height: number) => {
    contentHeight.value = height;
    geometry.current.content = height;
    pin();
  };
  const onViewportLayout = (e: LayoutChangeEvent) => {
    const { height } = e.nativeEvent.layout;
    viewportHeight.value = height;
    geometry.current.viewport = height;
    pin();
  };
  const onHeroLayout = (id: string) => (e: LayoutChangeEvent) => {
    heroTop.current = { id, y: e.nativeEvent.layout.y };
    pin();
  };
  // Unseen: the reader is elsewhere and the end of the thread has changed.
  const unseen = detached && leftAtKey !== null && leftAtKey !== newestKey;

  // The error mark belongs to the person whose turn failed — the one who can
  // say it again — and never to the one who was only listening.
  const errorHere = errorMark !== null && errorMark.speakerId === speakerId;
  const stageForMorph = statusStage(activeTurn?.stage ?? null, incomingStage, errorHere);
  const showMorph = stageForMorph !== null;

  // A tap on the live translation interrupts the turn (PTT) or skips the
  // rest of the readback (HF) — the half-duplex lock needs a door-open
  // button once the machine holds the floor.
  const interruptible =
    onInterrupt !== undefined &&
    (incomingStage === 'translating' || incomingStage === 'speaking');

  const chip = (
    <LanguageChip
      endonym={speakerLang.endonym}
      code={speakerLang.code}
      accessibilityLabel={`${speakerLang.endonym}. ${changeLanguageLabel}`}
      accent={accent}
      onPress={onChangeLanguage}
      style={chipOnEdge ? styles.edgeChip : undefined}
    />
  );

  // Beside the disc the microcopy gives way with an ellipsis rather than run
  // under the rim; in its own row it keeps its width and the chip gives way.
  const microcopyStyle = chipOnEdge ? styles.microcopyBeside : styles.microcopy;
  // Beside the disc a word too long for one line takes a second one before
  // it is cut: a clipped stage word says nothing.
  const microcopyLines = chipOnEdge ? 2 : 1;
  // An utterance nobody could be given ("again?") is no longer a word here:
  // it is a sentence in the notice below the thread, which stays long enough
  // to be read. The disc still blinks.
  const status = (
    <>
      {hfLiveHere && !showMorph && (
        <Text
          variant="serif"
          tone="fgMuted"
          numberOfLines={microcopyLines}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={microcopyStyle}>
          {t.listening}
        </Text>
      )}
      {showMorph && (
        <View style={chipOnEdge ? styles.statusRowBeside : styles.statusRow}>
          <Text
            variant="serif"
            tone="fgMuted"
            numberOfLines={microcopyLines}
            maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            style={microcopyStyle}>
            {stageMicrocopy(stageForMorph, speakerLanguage)}
          </Text>
          <View style={styles.morphSlot}>
            <StateMorph stage={stageForMorph} accent={accent} size={18} />
          </View>
        </View>
      )}
    </>
  );
  // Where the chip is on the edge row, the microcopy has no row of its own to
  // share: it is laid over the corner of the disc's slot, in the room the rim
  // leaves there, and costs the feed nothing.
  const chromeScale = Math.min(fontScale, CHROME_MAX_FONT_SCALE);
  const besideDisc = roomBesideDisc(
    halfSize.width,
    handsFree ? DISC_SIZE_HF : plan.pttDiscSize,
    Math.max(STATUS_ROW_MIN, font.serif.lineHeight * chromeScale),
    space.xl,
  ) - space.xxs;

  // The way out of hands-free, said in the other corner of the disc's slot
  // for a few seconds each time the mode starts. Two lines: it is a sentence.
  // Not while the welcome card, which ends on the same sentence, is up.
  const welcomeIdle = feed.length === 0 && liveOwn === null && !activeTurn;
  const showHfHint = hfHint && handsFree && chipOnEdge && !(welcomeIdle && firstHfRun);
  const hintRoom = roomBesideDisc(
    halfSize.width,
    DISC_SIZE_HF,
    font.serif.lineHeight * chromeScale * 2,
    space.xl,
  ) - space.xxs;

  // What a screen reader says for the disc, by what a press does right now.
  const discLabel = handsFree
    ? t.tapToExit
    : discMode.kind === 'ptt-stop'
      ? t.a11yStop
      : `${t.a11yHoldToSpeak} — ${speakerLang.endonym}`;

  // Three bands, seam → outer edge. Only the first can give way: the disc and
  // the edge row are laid out at their own size and stay on screen whatever
  // the conversation above them holds.
  return (
    <View style={styles.root} onLayout={onHalfLayout}>
      <View style={styles.body}>
        <View style={styles.seamClear} />

        <View style={styles.big}>
          <View style={styles.feedWrap}>
            <FadeEdges top={fadeTop} bottom={fadeBottom} style={styles.bigFade}>
              <Animated.ScrollView
                ref={scrollRef}
                onScroll={scrollHandler}
                onContentSizeChange={onContentSizeChange}
                onLayout={onViewportLayout}
                scrollEventThrottle={16}
                style={styles.bigScroll}
                contentContainerStyle={styles.bigScrollContent}
                showsVerticalScrollIndicator={false}
                bounces={false}>
                {feed.map((item, idx) =>
                  idx === heroIdx ? (
                    <Pressable
                      key={item.id}
                      style={styles.partnerLine}
                      onLayout={onHeroLayout(item.id)}
                      onPress={interruptible ? onInterrupt : undefined}
                      disabled={!interruptible}
                      accessibilityRole={interruptible ? 'button' : undefined}
                      accessibilityLabel={interruptible ? `${t.a11yStop}. ${item.text}` : undefined}>
                      <Animated.Text style={[styles.bigText, heroFont, bigStyle]}>
                        {item.text}
                      </Animated.Text>
                    </Pressable>
                  ) : (
                    <HistoryLine
                      key={item.id}
                      kind={item.kind}
                      text={item.text}
                      edge={accentEdge}
                      failed={item.failed === true}
                      failedLabel={t.error}
                    />
                  ),
                )}
                {liveOwn !== null && (
                  <View style={[styles.ownBubble, { borderColor: accentEdge }]}>
                    <Text variant="serif" tone="fgMuted">
                      {liveOwn}
                    </Text>
                  </View>
                )}
                {welcomeIdle && firstRun && !firstHfRun && (
                  <View style={styles.welcome}>
                    <Text variant="serifHero" tone="fgFaint" style={styles.welcomeHeadline}>
                      {t.holdToSpeak}
                    </Text>
                    <View style={styles.welcomeFlow}>
                      <Text variant="serifSmall" tone="fgMuted">
                        {speakerLang.endonym.toUpperCase()}
                      </Text>
                      <Text variant="serifSmall" tone="fgMuted" style={styles.welcomeFlowArrow}>
                        →
                      </Text>
                      <Text variant="serifSmall" tone="fgMuted">
                        {partnerLang.endonym.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                )}
                {welcomeIdle && firstHfRun && (
                  <View style={styles.welcome}>
                    <Text variant="serifHero" tone="fgFaint" style={styles.welcomeHeadline}>
                      {t.justSpeak}
                    </Text>
                    <Text variant="serifSmall" tone="fgMuted" style={styles.welcomeHfHint}>
                      {t.tapToExit}
                    </Text>
                  </View>
                )}
              </Animated.ScrollView>
            </FadeEdges>
            {/* More below: the reader is elsewhere in the thread, or a long
                translation is being held on its first line. The box is the
                touch target, kept inside the feed; the circle is the drawing. */}
            {(detached || held) && (
              <Pressable
                style={styles.jumpHit}
                onPress={jumpToLatest}
                accessibilityRole="button"
                accessibilityLabel={unseen ? `${t.a11yLatest} — ${t.newMessage}` : t.a11yLatest}>
                <View style={[styles.jumpChip, unseen && { borderColor: accentRing }]}>
                  <RNText style={styles.jumpArrow} maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
                    ↓
                  </RNText>
                </View>
                {unseen && <View style={[styles.jumpDot, { backgroundColor: accent }]} />}
              </Pressable>
            )}
          </View>

          {/* The notice stays put below the thread instead of scrolling with
              it: wherever the reader is in the history, what went wrong and
              the way to fix it are on screen. */}
          {notice !== null && (
            <View style={styles.notice}>
              <Text variant="body" tone={notice.kind === 'error' ? 'error' : 'fgMuted'}>
                {notice.kind === 'error' ? '⚠  ' : ''}
                {noticeText(speakerLanguage, notice)}
              </Text>
              {notice.action !== undefined && onNoticeAction !== undefined && (
                <Pressable
                  style={styles.noticeActionHit}
                  onPress={() => {
                    if (notice.action !== undefined) onNoticeAction(notice.action);
                  }}
                  accessibilityRole="button">
                  {({ pressed }) => (
                    <View style={[styles.noticeAction, pressed && styles.noticeActionPressed]}>
                      <Text variant="bodySmall" tone="fg">
                        {t.openSettings}
                      </Text>
                    </View>
                  )}
                </Pressable>
              )}
            </View>
          )}
        </View>

        {!chipOnEdge && (
          <View style={styles.identityRow}>
            {chip}
            <View style={styles.identityGap} />
            {status}
          </View>
        )}

        <View style={styles.flex} />
      </View>

      <View style={styles.discBand}>
        <Animated.View style={[styles.buttonSlot, unroutedFadeStyle]}>
          <PTTButton
            size={plan.pttDiscSize}
            label={speakerLanguage || '—'}
            accessibilityLabel={discLabel}
            accent={accent}
            accentRing={accentRing}
            active={recording}
            disabled={disabled}
            mode={discMode}
            onPressIn={onPressIn}
            onPressOut={onPressOut}
            onTap={onTap}
            onStop={onStop}
          />
        </Animated.View>
        {showHfHint && (
          <Animated.View
            pointerEvents="none"
            entering={FadeIn.duration(motion.normal)}
            exiting={FadeOut.duration(motion.slow)}
            style={[styles.hintBeside, { maxWidth: Math.max(0, hintRoom) }]}>
            <Text
              variant="serif"
              tone="fgMuted"
              numberOfLines={2}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
              {t.tapToExit}
            </Text>
          </Animated.View>
        )}
        {chipOnEdge && (
          <View pointerEvents="none" style={[styles.statusBeside, { maxWidth: Math.max(0, besideDisc) }]}>
            {status}
          </View>
        )}
      </View>

      <View
        pointerEvents="box-none"
        onLayout={onEdgeRowLayout}
        style={[
          styles.edgeRow,
          chipOnEdge ? styles.edgeRowSplit : styles.edgeRowCentred,
          { paddingBottom: edgePadding },
        ]}>
        {chipOnEdge && chip}
        {edgeContent}
      </View>
    </View>
  );
}

// ── Styles ──────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  // Column, seam → outer edge: body (shrinks), disc (fixed), edge row (fixed).
  root: {
    flex: 1,
  },
  flex: { flex: 1 },

  // Everything that depends on how much has been said. It takes what the disc
  // and the edge row leave, and clips rather than push either of them out.
  body: {
    flex: 1,
    minHeight: 0,
    paddingHorizontal: space.xl,
    overflow: 'hidden',
  },

  // Keeps the feed clear of the seam control. No padding toward the feed:
  // the feed's own resting padding is the gap.
  seamClear: {
    height: SEAM_CLEARANCE,
  },

  // As tall as its text, up to whatever the body has left — then it scrolls.
  // `planHalf` keeps that remainder above one hero line on any half it can.
  big: {
    flexShrink: 1,
    minHeight: 0,
  },
  // The scrolling thread and the jump control laid over its corner.
  feedWrap: {
    flexShrink: 1,
    minHeight: 0,
  },
  bigFade: {
    flexShrink: 1,
    minHeight: 0,
  },
  bigScroll: {
    flexGrow: 0,
  },
  bigScrollContent: {
    flexGrow: 1,
    justifyContent: 'flex-start',
    // Must equal FADE_REST_PX: parks resting text clear of the fade bands, so
    // only text on its way out of view ever dissolves.
    paddingTop: FADE_REST_PX,
    paddingBottom: FADE_REST_PX,
  },
  bigText: {
    color: color.fg,
  },
  historyPartner: {
    fontFamily: font.sansFamily,
    fontSize: 17,
    lineHeight: 24,
    fontWeight: '300',
    letterSpacing: -0.2,
    color: color.fgMuted,
    marginBottom: space.sm,
    alignSelf: 'flex-start',
    maxWidth: '88%',
  },
  // The newest message keeps the same gap below it as every other line, so
  // a reply does not sit tight under it and then drift away once it ages.
  partnerLine: {
    alignSelf: 'flex-start',
    maxWidth: '88%',
    marginBottom: space.sm,
  },
  ownBubble: {
    alignSelf: 'flex-end',
    maxWidth: '80%',
    marginBottom: space.sm,
    paddingVertical: 7,
    paddingHorizontal: space.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    borderBottomRightRadius: radius.xs - 2,
  },
  // A failed own line: the usual bubble, with a dot before it.
  ownFailed: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-end',
    maxWidth: '88%',
    marginBottom: space.sm,
  },
  ownBubbleInRow: {
    alignSelf: 'auto',
    maxWidth: '100%',
    flexShrink: 1,
    marginBottom: 0,
  },
  failedDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginRight: space.xs,
    backgroundColor: color.error,
  },
  notice: {
    paddingTop: space.xs,
  },
  // The action is a small outlined pill; its touch box is a full 48 pt tall.
  noticeActionHit: {
    alignSelf: 'flex-start',
    minHeight: TOUCH_MIN_PX,
    justifyContent: 'center',
  },
  noticeAction: {
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
  },
  noticeActionPressed: {
    backgroundColor: color.surface2,
  },
  jumpHit: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: TOUCH_MIN_PX,
    height: TOUCH_MIN_PX,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingBottom: space.xs,
  },
  jumpChip: {
    width: JUMP_SIZE,
    height: JUMP_SIZE,
    borderRadius: JUMP_SIZE / 2,
    backgroundColor: color.bgElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // On the rim of the circle, in the reader's accent: unseen text below.
  jumpDot: {
    position: 'absolute',
    right: 0,
    bottom: space.xs + JUMP_SIZE - JUMP_DOT,
    width: JUMP_DOT,
    height: JUMP_DOT,
    borderRadius: JUMP_DOT / 2,
  },
  jumpArrow: {
    color: color.fgMuted,
    fontSize: 15,
    lineHeight: 18,
  },

  // Top half only: chip at the reader's left, microcopy at their right.
  identityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STATUS_ROW_MIN,
    marginBottom: STATUS_ROW_GAP,
  },
  identityGap: {
    flex: 1,
    minWidth: space.sm,
  },
  // Bottom half: the same microcopy, over the corner of the disc's slot.
  statusBeside: {
    position: 'absolute',
    top: 0,
    right: space.xl,
    minHeight: STATUS_ROW_MIN,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  // The hands-free hint, in the opposite corner of the same slot.
  hintBeside: {
    position: 'absolute',
    top: 0,
    left: space.xl,
    minHeight: STATUS_ROW_MIN,
    justifyContent: 'center',
  },
  morphSlot: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statusRowBeside: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
  },
  microcopy: {
    marginRight: 10,
  },
  microcopyBeside: {
    marginRight: 10,
    flexShrink: 1,
  },

  welcome: {
    paddingTop: space.xs,
  },
  welcomeHeadline: {
    marginBottom: space.md,
  },
  welcomeFlow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  welcomeFlowArrow: {
    marginHorizontal: space.sm,
    letterSpacing: 1,
  },
  welcomeHfHint: {
    marginTop: space.sm,
  },

  // The disc's own box is its slot (see PTTButton) — no negative margins, so
  // it neither overlaps nor takes touches from the rows on either side.
  discBand: {
    alignSelf: 'stretch',
  },
  buttonSlot: {
    alignItems: 'center',
  },

  // Pinned at the half's outer edge. Never shrinks, never scrolls.
  edgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.xl,
  },
  edgeRowCentred: {
    justifyContent: 'center',
  },
  // Chip in one corner, the rest in the other. Its height comes from the
  // touch boxes of what it carries.
  edgeRowSplit: {
    justifyContent: 'space-between',
  },
  edgeChip: {
    minHeight: TOUCH_MIN_PX,
    marginRight: space.sm,
  },
});
