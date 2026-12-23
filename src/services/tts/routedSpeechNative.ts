// The JS face of the app's own Android speech module (RoutedSpeechModule.kt):
// text-to-speech that plays on an output of the caller's choosing — the
// earphone, or the phone's loudspeaker while an earphone is connected.
//
// This file is the I/O boundary. Everything the native side hands over is
// decoded here into the types below, and a refusal becomes a value rather
// than a rejection: RoutedTTSService answers all of them the same way, by
// saying the sentence through react-native-tts instead.

import { DeviceEventEmitter, NativeModules } from 'react-native';
import { asText, isJsonObject, type JsonValue } from '../../app/json';
import type { InstalledVoice } from './NativeTTSService';

/** Where a routed sentence is played. */
export type SpeechOutput = 'earphone' | 'speaker';

/** What kind of earphone is connected — all the app can honestly say about a
 *  wired one, which has no name of its own. */
export type EarphoneKind = 'bluetooth' | 'wired' | 'usb';

export interface ConnectedEarphone {
  readonly kind: EarphoneKind;
  /** The device's own name. Only Bluetooth devices have one, and not always. */
  readonly name: string | null;
}

/** The outputs routing can choose between, as of now. */
export interface AudioOutputs {
  readonly earphone: ConnectedEarphone | null;
  /** Whether the phone has a loudspeaker of its own to send the guest's
   *  translation to. */
  readonly speaker: boolean;
}

export interface RoutedSpeechRequest {
  /** Chosen by the caller; the events about this sentence carry it back. */
  readonly utteranceId: string;
  readonly text: string;
  /** An id from `voices()`, or null to let the engine choose for `locale`. */
  readonly voiceId: string | null;
  readonly locale: string;
  /** In the engine's own scale: 1.0 is normal speed. */
  readonly rate: number;
  readonly output: SpeechOutput;
}

/**
 * Whether the engine took a sentence.
 *  - 'accepted' — queued; events follow.
 *  - 'no-voice' — the engine has neither the voice nor the locale.
 *  - 'refused'  — anything else: no engine, a stop() that overtook it.
 */
export type SpeechAcceptance = 'accepted' | 'no-voice' | 'refused';

/** What became of an accepted sentence. */
export type RoutedSpeechEvent =
  | { readonly type: 'start'; readonly utteranceId: string }
  | {
      readonly type: 'finish';
      readonly utteranceId: string;
      /** The system played it somewhere other than the output asked for. */
      readonly misrouted: boolean;
    }
  | {
      readonly type: 'error';
      readonly utteranceId: string;
      readonly message: string;
      /** Whether part of the sentence had been played before it failed. */
      readonly audible: boolean;
    };

/** The native module as RoutedTTSService sees it. Tests inject a fake. */
export interface RoutedSpeechNative {
  outputs(): Promise<AudioOutputs>;
  /** Fires whenever an audio device connects or disconnects. */
  onOutputsChanged(listener: (outputs: AudioOutputs) => void): () => void;
  voices(): Promise<readonly InstalledVoice[]>;
  /** Never rejects. */
  speak(request: RoutedSpeechRequest): Promise<SpeechAcceptance>;
  /** Silences the sentence playing and drops the ones queued. No events
   *  follow for any of them. */
  stop(): void;
  onUtterance(listener: (event: RoutedSpeechEvent) => void): () => void;
}

/** The methods RoutedSpeechModule.kt exports. */
interface RoutedSpeechModule {
  getOutputs(): Promise<JsonValue>;
  voices(): Promise<JsonValue>;
  speak(request: RoutedSpeechRequest): Promise<null>;
  stop(): void;
}

const OUTPUTS_EVENT = 'ParlyRoutedSpeechOutputs';
const UTTERANCE_EVENT = 'ParlyRoutedSpeechUtterance';

const NO_OUTPUTS: AudioOutputs = { earphone: null, speaker: false };

const EARPHONE_KINDS: readonly EarphoneKind[] = ['bluetooth', 'wired', 'usb'];

export function decodeAudioOutputs(raw: JsonValue | undefined): AudioOutputs {
  if (!isJsonObject(raw)) return NO_OUTPUTS;
  const { earphone } = raw;
  const kind = isJsonObject(earphone)
    ? EARPHONE_KINDS.find(k => k === earphone.kind)
    : undefined;
  return {
    earphone:
      isJsonObject(earphone) && kind !== undefined
        ? { kind, name: asText(earphone.name) ?? null }
        : null,
    speaker: raw.speaker === true,
  };
}

export function decodeVoices(raw: JsonValue | undefined): readonly InstalledVoice[] {
  if (!Array.isArray(raw)) return [];
  const voices: InstalledVoice[] = [];
  for (const entry of raw) {
    if (!isJsonObject(entry)) continue;
    const id = asText(entry.id);
    const language = asText(entry.language);
    if (id === undefined || language === undefined) continue;
    voices.push({
      id,
      language,
      quality: typeof entry.quality === 'number' ? entry.quality : Number.NaN,
      networkConnectionRequired: entry.networkConnectionRequired === true,
      notInstalled: entry.notInstalled === true,
    });
  }
  return voices;
}

export function decodeRoutedSpeechEvent(raw: JsonValue | undefined): RoutedSpeechEvent | null {
  if (!isJsonObject(raw)) return null;
  const utteranceId = asText(raw.utteranceId);
  if (utteranceId === undefined) return null;
  switch (raw.type) {
    case 'start':
      return { type: 'start', utteranceId };
    case 'finish':
      return { type: 'finish', utteranceId, misrouted: raw.misrouted === true };
    case 'error':
      return {
        type: 'error',
        utteranceId,
        message: asText(raw.message) ?? 'unknown',
        audible: raw.audible === true,
      };
    default:
      return null;
  }
}

/** The `code` a native promise was rejected with, when it carried one. */
function rejectionCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) return undefined;
  return typeof cause.code === 'string' ? cause.code : undefined;
}

function bridgeTo(module: RoutedSpeechModule): RoutedSpeechNative {
  return {
    outputs: async () => decodeAudioOutputs(await module.getOutputs()),
    onOutputsChanged: (listener) => {
      const subscription = DeviceEventEmitter.addListener(
        OUTPUTS_EVENT,
        (raw: JsonValue | undefined) => listener(decodeAudioOutputs(raw)),
      );
      return () => subscription.remove();
    },
    voices: async () => decodeVoices(await module.voices()),
    speak: async (request) => {
      try {
        await module.speak(request);
        return 'accepted';
      } catch (cause) {
        return rejectionCode(cause) === 'no_voice' ? 'no-voice' : 'refused';
      }
    },
    stop: () => module.stop(),
    onUtterance: (listener) => {
      const subscription = DeviceEventEmitter.addListener(
        UTTERANCE_EVENT,
        (raw: JsonValue | undefined) => {
          const event = decodeRoutedSpeechEvent(raw);
          if (event !== null) listener(event);
        },
      );
      return () => subscription.remove();
    },
  };
}

/**
 * The module, or null where there is none: iOS, and Jest. Null is not an
 * error — it is the app without the feature, speaking as it always has.
 */
function findRoutedSpeech(): RoutedSpeechNative | null {
  const module: RoutedSpeechModule | null | undefined = NativeModules.ParlyRoutedSpeech;
  return module === null || module === undefined ? null : bridgeTo(module);
}

export const routedSpeechNative: RoutedSpeechNative | null = findRoutedSpeech();
