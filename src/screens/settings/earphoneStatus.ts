import type { UiStrings } from '../../i18n/ui';
import type { AudioOutputs } from '../../services/tts/routedSpeechNative';

export interface EarphoneStatus {
  readonly tone: 'ok' | 'fgMuted';
  readonly text: string;
}

/**
 * The line under the "translation in the earphone" switch: which earphone the
 * phone sees right now, or that it sees none. Null until the phone has
 * answered, so the line never starts on a guess.
 *
 * A Bluetooth earphone that gives its name is called by it. A wired one has
 * no name of its own (the phone reports its own model for it), and is named
 * by what it is.
 */
export function earphoneStatusFor(
  outputs: AudioOutputs | null,
  ui: UiStrings,
): EarphoneStatus | null {
  if (outputs === null) return null;
  const { earphone } = outputs;
  if (earphone === null) return { tone: 'fgMuted', text: ui.settings.earphone.none };
  return {
    tone: 'ok',
    text: ui.settings.earphone.detected(earphone.name ?? ui.settings.earphone.kinds[earphone.kind]),
  };
}
