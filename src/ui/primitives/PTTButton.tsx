// PTTButton — the conversation's only interactive object.
//
// Object metaphor: a polished disc set into the surface of the phone, sitting
// in a watercolour bloom. The bloom — three offset stains in the speaker's
// palette, breathing on independent tempos — lives in `Bloom.tsx`. This
// component lays out the disc, the active outer ring, the inner glossy
// halo, and wires press handling.
//
// Hands-free (HF) mode adds a `mode` prop. In HF the disc is deliberately
// quiet and non-reactive: until audio is transcribed and the language detected
// we don't know who is speaking, so any per-side capture/speak animation would
// imply knowledge that doesn't exist. The only live element in HF is the seam
// voice wave (`SeamControl`); both discs hold their neutral resting look.
// It is also smaller there — nobody holds it, it is only the way out — and the
// height it gives up goes to the text. See `discGeometry.ts`.
//
// Layout: the component's box is the disc's slot — the disc plus a thin clear
// ring — and that box is the touch target. The bloom, shadow and active ring
// are drawn on a larger canvas centred on the slot; they overhang it without
// taking room in the column or touches from the neighbours. A hold that has
// started is kept over a wider area than the target (`pressRetentionOffset`).
//
// Once the speaker has let go, the disc stops claiming capture: the recording
// look belongs to the 'recording' stage alone. While the translation is then
// being produced or spoken (`ptt-stop`), the tick gives way to a small stop
// square and a tap — a tap, not a hold — stops the turn.
//
// Screen readers: a double tap cannot be a hold, so it toggles instead — one
// starts listening, the next one sends (`accessibilityActions`).

import React, { useEffect, useRef } from 'react';
import { Pressable, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
  ReduceMotion,
} from 'react-native-reanimated';
import LinearGradient from 'react-native-linear-gradient';
import Svg, { Circle, Defs, Mask, RadialGradient, Rect, Stop } from 'react-native-svg';
import { color, font, motion, radius } from '../theme';
import { Waveform } from '../animations/Waveform';
import { Bloom } from '../animations/Bloom';
import { haptics } from '../haptics';
import {
  DISC_HIT_SLOP,
  DISC_SIZE,
  discScale,
  discShrink,
  discSlotSize,
  holdRetention,
} from './discGeometry';

// ── Disc mode ────────────────────────────────────────────────────────────────

export type DiscMode =
  | { kind: 'ptt-idle' }
  | { kind: 'ptt-active' }
  /** The speaker has let go and the turn is still in flight: the disc rests,
   *  and a tap on it stops the translation. */
  | { kind: 'ptt-stop' }
  /** Hands-free is on. Both discs hold this neutral resting look at all times
   *  — no per-side capture/speak reaction (the seam wave carries that). */
  | { kind: 'hf-idle' };

// ── Props ─────────────────────────────────────────────────────────────────────

interface PTTButtonProps {
  readonly label: string;        // language code, e.g. "es"
  /** What a screen reader says for the disc, in its reader's language. */
  readonly accessibilityLabel?: string;
  readonly accent: string;       // canonical accent hex; picks the bloom palette
  readonly accentRing: string;   // active outer-ring tint
  readonly active: boolean;      // used when `mode` is not provided (PTT legacy)
  readonly disabled: boolean;
  readonly onPressIn: () => void;
  readonly onPressOut: () => void;
  /** Drives HF visual states. When provided it overrides `active`. */
  readonly mode?: DiscMode;
  /** Single-tap handler — used to exit HF mode (fires instead of pressIn/Out). */
  readonly onTap?: () => void;
  /** Tap handler while `mode` is `ptt-stop` — stops the turn in flight. */
  readonly onStop?: () => void;
  /** Inverted = render upside-down (top half of the conversation surface). */
  readonly inverted?: boolean;
  /** Push-to-talk diameter. Defaults to the full disc; the conversation
   *  screen passes less only on a half too short to hold it. */
  readonly size?: number;
}

// ── Layout constants ─────────────────────────────────────────────────────────

const SIZE = DISC_SIZE;
const BLOOM_SIZE = 460;
const FOOTPRINT = 200;
const HALO_INSET = 6;
const HALO_SIZE = SIZE - HALO_INSET * 2;
const HALO_RADIUS = HALO_SIZE / 2;
const HALO_CX = 0.35;
const HALO_CY = 0.30;
const SHADOW_CANVAS = 192;
const SHADOW_DISC_CX = SHADOW_CANVAS / 2;
const SHADOW_DISC_CY = SHADOW_CANVAS / 2;
const SHADOW_OFFSET_Y = 8;
const SHADOW_CIRCLE_CY = SHADOW_DISC_CY + SHADOW_OFFSET_Y;
const SHADOW_REACH = SIZE / 2 + 32;
/** Hands-free: tick and code each move this far toward the other. */
const IDLE_GAP_TUCK = 4;
/** React Native's own retention is 10 pt deeper below than on the other
 *  three sides; kept. */
const HOLD_EXTRA_BELOW = 10;
/** Longest press that still counts as a tap on the stop square. Anything
 *  longer is somebody trying to hold-to-talk early, and must not cancel. */
const STOP_TAP_MAX_MS = 600;
/** Longest a recording started by a screen reader's double tap may run. A
 *  held disc ends when the finger lifts; a toggled one has only the second
 *  double tap, and a microphone nobody remembers is open must close itself. */
const TOGGLE_MAX_MS = 60_000;
/** Side of the stop square. */
const STOP_SIZE = 12;
/** The language code is a label, not reading matter: it follows the system
 *  font size only this far, so it stays inside the small hands-free rim. */
const LABEL_MAX_FONT_SCALE = 1.3;

export function PTTButton({
  label,
  accessibilityLabel,
  accent,
  accentRing,
  active,
  disabled,
  onPressIn,
  onPressOut,
  mode,
  onTap,
  onStop,
  inverted = false,
  size = DISC_SIZE,
}: PTTButtonProps): React.JSX.Element {
  // Derive effective mode from either the `mode` prop or the legacy `active` flag.
  const effectiveMode: DiscMode = mode ?? (active ? { kind: 'ptt-active' } : { kind: 'ptt-idle' });
  const isHf = effectiveMode.kind.startsWith('hf-');
  const isActive = effectiveMode.kind === 'ptt-active';
  const isStop = effectiveMode.kind === 'ptt-stop';
  // True between a press that started a turn and its release.
  const holdingRef = useRef(false);
  const pressedAtRef = useRef(0);
  // True while the turn in flight was started by a screen reader's double
  // tap rather than a hold — see TOGGLE_MAX_MS.
  const toggledRef = useRef(false);
  const onPressOutRef = useRef(onPressOut);
  useEffect(() => {
    onPressOutRef.current = onPressOut;
  }, [onPressOut]);
  useEffect(() => {
    if (!isActive || !toggledRef.current) return;
    const timer = setTimeout(() => {
      toggledRef.current = false;
      onPressOutRef.current();
    }, TOGGLE_MAX_MS);
    return () => clearTimeout(timer);
  }, [isActive]);

  const press = useSharedValue(0);
  const ring = useSharedValue(0);
  const inhale = useSharedValue(1);
  // 0 = push-to-talk size, 1 = hands-free size. Starts where the mode already
  // is, so a screen that mounts in hands-free does not animate into it.
  const compact = useSharedValue(isHf ? 1 : 0);
  // Push-to-talk diameter, eased like the mode change when the half is
  // re-measured (rotation, split-screen).
  const base = useSharedValue(size);
  useEffect(() => {
    base.value = withTiming(size, {
      duration: motion.slow,
      easing: Easing.inOut(Easing.ease),
    });
  }, [size, base]);

  // Bloom palette key.
  const side: 'A' | 'B' = accent === color.accentB ? 'B' : 'A';

  // Track HF entry for the inhale animation.
  const wasHfRef = useRef(false);
  useEffect(() => {
    const wasHf = wasHfRef.current;
    wasHfRef.current = isHf;
    if (!wasHf && isHf) {
      inhale.value = withSequence(
        withTiming(1.08, { duration: 350, easing: Easing.inOut(Easing.ease) }),
        withTiming(1.0, { duration: 350, easing: Easing.inOut(Easing.ease) }),
      );
    }
    if (wasHf && !isHf) {
      cancelAnimation(inhale);
      inhale.value = 1;
    }
    compact.value = withTiming(isHf ? 1 : 0, {
      duration: motion.slow,
      easing: Easing.inOut(Easing.ease),
    });
  }, [isHf, inhale, compact]);

  // Active outer-ring breath (PTT capture only).
  useEffect(() => {
    if (isActive) {
      ring.value = 0;
      // The ring is the "recording" signal, not decoration: it keeps going
      // when the system asks for reduced motion.
      ring.value = withRepeat(
        withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }),
        -1,
        false,
        undefined,
        ReduceMotion.Never,
      );
    } else {
      cancelAnimation(ring);
      ring.value = withTiming(0, { duration: motion.fast });
    }
    return () => cancelAnimation(ring);
  }, [isActive, ring]);

  const handlePressIn = () => {
    pressedAtRef.current = Date.now();
    if (disabled || isHf || isStop) return;
    toggledRef.current = false;
    haptics.tap();
    press.value = withSpring(1, motion.springSnappy);
    holdingRef.current = true;
    onPressIn();
  };

  // Only a press that started a turn ends one: a finger lifted off the stop
  // square, or off a disc that changed mode under it, releases nothing.
  const handlePressOut = () => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    press.value = withSpring(0, motion.springSnappy);
    onPressOut();
  };

  const handleTap = () => {
    if (disabled) return;
    if (isHf) {
      haptics.tap();
      onTap?.();
    } else if (isStop && Date.now() - pressedAtRef.current <= STOP_TAP_MAX_MS) {
      onStop?.();
    }
  };

  // A screen reader's double tap. Push-to-talk becomes a toggle; the other
  // two modes do what a tap does.
  const handleActivate = () => {
    if (disabled) return;
    if (isHf) onTap?.();
    else if (isStop) onStop?.();
    else if (isActive) {
      toggledRef.current = false;
      onPressOut();
    } else {
      toggledRef.current = true;
      onPressIn();
    }
  };

  // Disc scale: press scale in PTT, inhale in HF transition, plus mode breathing.
  // The hands-free size is the same drawing scaled down — halo, gradient and
  // shadow keep their proportions. The rim is thickened by the inverse so it
  // still lands on one point of line.
  const diskStyle = useAnimatedStyle(() => {
    const drawn = discScale(compact.value, base.value);
    return {
      borderWidth: 1 / drawn,
      transform: [{ scale: (1 + 0.05 * press.value) * inhale.value * drawn }],
    };
  });

  const shadowStyle = useAnimatedStyle(() => ({
    transform: [
      { scale: (1 + 0.05 * press.value) * inhale.value * discScale(compact.value, base.value) },
    ],
  }));

  const slotStyle = useAnimatedStyle(() => {
    const edge = discSlotSize(compact.value, base.value);
    return { width: edge, height: edge };
  });

  // The tick and the language code are NOT shrunk with the disc: they are
  // scaled back up by the inverse so the code stays at its reading size, and
  // drawn a little closer together so both sit inside the smaller rim.
  const idleContentStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 / discScale(compact.value, base.value) }],
  }));
  const tickStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: IDLE_GAP_TUCK * discShrink(compact.value, base.value) }],
  }));
  const langStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -IDLE_GAP_TUCK * discShrink(compact.value, base.value) }],
  }));

  const ringStyle = useAnimatedStyle(() => ({
    transform: [{ scale: (1 + ring.value * 0.55) * discScale(compact.value, base.value) }],
    opacity: 0.6 * (1 - ring.value),
  }));

  // HF idle and stop: lang label at 45% opacity; normal: 62%.
  const langOpacity = effectiveMode.kind === 'hf-idle' || isStop ? 0.45 : 0.62;

  // Bloom intensity by mode — recessive in HF, full in PTT.
  const bloomIntensity = effectiveMode.kind === 'hf-idle' ? 0.30 : 1.0;

  // Holding the disc through a sentence, a thumb rolls. The touch target is
  // only the slot (so it takes nothing from the rows around it), but a hold
  // that has already started keeps going over a much wider area — the same
  // one the disc had when its touch box was the whole 200 pt canvas.
  // Hands-free has no hold — the disc is a tap — so it keeps the default.
  const retention = holdRetention(discSlotSize(0, size));
  const pressRetentionOffset = isHf
    ? undefined
    : {
        top: retention,
        left: retention,
        right: retention,
        bottom: retention + HOLD_EXTRA_BELOW,
      };

  const disk: ViewStyle = {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: isActive ? accentRing : color.discBorder,
    backgroundColor: isActive ? `${accent}26` : 'transparent',
    overflow: 'hidden',
  };

  return (
    <Animated.View style={slotStyle}>
      <View pointerEvents="none" style={[styles.wrap, inverted && styles.inverted]}>
        {/* Watercolour bloom. */}
        <View style={styles.bloomLayer}>
          <Bloom
            side={side}
            size={BLOOM_SIZE}
            active={isActive}
            // The glow says "press me to talk"; it recedes while the only
            // thing a press does is stop.
            disabled={disabled || isStop}
            intensity={bloomIntensity}
          />
        </View>

        {/* Active outward-breathing ring. */}
        {isActive && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.ring,
              { width: SIZE, height: SIZE, borderRadius: SIZE / 2, borderColor: accentRing },
              ringStyle,
            ]}
          />
        )}

        {/* Drop shadow. */}
        <Animated.View
          pointerEvents="none"
          style={[styles.shadowLayer, shadowStyle, disabled && styles.disabled]}>
          <Svg width={SHADOW_CANVAS} height={SHADOW_CANVAS}>
            <Defs>
              <RadialGradient
                id="ptt-shadow-fall"
                cx={SHADOW_DISC_CX}
                cy={SHADOW_CIRCLE_CY}
                r={SHADOW_REACH}
                fx={SHADOW_DISC_CX}
                fy={SHADOW_CIRCLE_CY}
                gradientUnits="userSpaceOnUse">
                <Stop offset="0"   stopColor="#000" stopOpacity="0.55" />
                <Stop offset="0.5" stopColor="#000" stopOpacity="0.32" />
                <Stop offset="0.8" stopColor="#000" stopOpacity="0.10" />
                <Stop offset="1"   stopColor="#000" stopOpacity="0" />
              </RadialGradient>
              <Mask id="ptt-shadow-mask">
                <Rect width={SHADOW_CANVAS} height={SHADOW_CANVAS} fill="white" />
                <Circle cx={SHADOW_DISC_CX} cy={SHADOW_DISC_CY} r={SIZE / 2} fill="black" />
              </Mask>
            </Defs>
            <Circle
              cx={SHADOW_DISC_CX}
              cy={SHADOW_CIRCLE_CY}
              r={SHADOW_REACH}
              fill="url(#ptt-shadow-fall)"
              mask="url(#ptt-shadow-mask)"
            />
          </Svg>
        </Animated.View>

        {/* The disc. */}
        <Animated.View style={[disk, diskStyle, disabled && styles.disabled]}>
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(255,255,255,0.06)', 'rgba(255,255,255,0.00)']}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          {/* Inner halo. */}
          <View style={styles.haloLayer} pointerEvents="none">
            <Svg width={HALO_SIZE} height={HALO_SIZE}>
              <Defs>
                <RadialGradient
                  id={`disc-halo-${side}`}
                  cx={`${HALO_CX * 100}%`}
                  cy={`${HALO_CY * 100}%`}
                  rx="65%" ry="65%"
                  fx={`${HALO_CX * 100}%`}
                  fy={`${HALO_CY * 100}%`}>
                  <Stop offset="0"    stopColor="#FFFFFF" stopOpacity="0.10" />
                  <Stop offset="0.45" stopColor="#FFFFFF" stopOpacity="0.02" />
                  <Stop offset="0.7"  stopColor="#FFFFFF" stopOpacity="0" />
                </RadialGradient>
              </Defs>
              <Circle
                cx={HALO_RADIUS}
                cy={HALO_RADIUS}
                r={HALO_RADIUS}
                fill={`url(#disc-halo-${side})`}
              />
            </Svg>
          </View>

          {/* Disc content by mode. PTT-active shows the live waveform; every
              resting state (incl. HF) shows the neutral tick + language code,
              and the tick becomes a stop square while a tap stops the turn. */}
          {isActive ? (
            <Waveform active color={accent} bars={5} height={30} />
          ) : (
            <Animated.View style={[styles.discIdleContent, idleContentStyle]} pointerEvents="none">
              <Animated.View style={[isStop ? styles.stop : styles.tick, tickStyle]} />
              <Animated.Text
                maxFontSizeMultiplier={LABEL_MAX_FONT_SCALE}
                style={[styles.lang, { color: `rgba(255,255,255,${langOpacity})` }, langStyle]}>
                {label}
              </Animated.Text>
            </Animated.View>
          )}
        </Animated.View>
      </View>
      {/* The touch target: exactly the slot, drawn over the canvas above. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPressIn={handlePressIn}
        onPressOut={handlePressOut}
        onPress={handleTap}
        disabled={disabled}
        hitSlop={DISC_HIT_SLOP}
        pressRetentionOffset={pressRetentionOffset}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled, busy: isActive }}
        accessibilityActions={ACTIVATE}
        onAccessibilityAction={event => {
          if (event.nativeEvent.actionName === 'activate') handleActivate();
        }}
      />
    </Animated.View>
  );
}

const ACTIVATE = [{ name: 'activate' }] as const;

const styles = StyleSheet.create({
  // The drawing canvas, centred on the slot by offsets rather than by flex
  // alignment: it is larger than the slot in both modes.
  wrap: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: FOOTPRINT,
    height: FOOTPRINT,
    marginLeft: -FOOTPRINT / 2,
    marginTop: -FOOTPRINT / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inverted: {
    transform: [{ rotate: '180deg' }],
  },
  bloomLayer: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    borderWidth: 1.5,
  },
  shadowLayer: {
    position: 'absolute',
    width: SHADOW_CANVAS,
    height: SHADOW_CANVAS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  haloLayer: {
    position: 'absolute',
    top: HALO_INSET,
    left: HALO_INSET,
    width: HALO_SIZE,
    height: HALO_SIZE,
  },
  discIdleContent: {
    position: 'absolute',
    top: 36,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  tick: {
    width: 16,
    height: 1.5,
    borderRadius: 1,
    backgroundColor: color.discTick,
  },
  // Same place and same footprint in the column as the tick it replaces: the
  // negative margins give back the height it has over the tick's 1.5.
  stop: {
    width: STOP_SIZE,
    height: STOP_SIZE,
    borderRadius: 2,
    marginVertical: -(STOP_SIZE - 1.5) / 2,
    backgroundColor: color.fgMuted,
  },
  lang: {
    marginTop: 16,
    fontFamily: font.serifFamily,
    fontStyle: 'italic',
    fontSize: 16,
    letterSpacing: 1.2,
  },
  disabled: {
    opacity: 0.32,
  },
});

PTTButton.SIZE = SIZE;
PTTButton.FOOTPRINT = FOOTPRINT;

export const PTT_DEFAULT_ACCENT = color.fgMuted;
export const PTT_RADIUS = radius.pill;
