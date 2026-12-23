/**
 * What crosses over from the native speech module is decoded before anything
 * reads it. These are the decoders, on what the module sends and on what it
 * must never be trusted not to send.
 */

import {
  decodeAudioOutputs,
  decodeRoutedSpeechEvent,
  decodeVoices,
  routedSpeechNative,
} from '../routedSpeechNative';

describe('decodeAudioOutputs', () => {
  it('reads a named Bluetooth earphone beside the loudspeaker', () => {
    expect(
      decodeAudioOutputs({ earphone: { kind: 'bluetooth', name: 'Buds' }, speaker: true }),
    ).toEqual({ earphone: { kind: 'bluetooth', name: 'Buds' }, speaker: true });
  });

  it('reads an earphone with no name of its own', () => {
    expect(decodeAudioOutputs({ earphone: { kind: 'wired', name: null }, speaker: true })).toEqual({
      earphone: { kind: 'wired', name: null },
      speaker: true,
    });
    expect(decodeAudioOutputs({ earphone: { kind: 'usb', name: '' }, speaker: true }).earphone).toEqual({
      kind: 'usb',
      name: null,
    });
  });

  it('reads no earphone as none', () => {
    expect(decodeAudioOutputs({ earphone: null, speaker: true })).toEqual({
      earphone: null,
      speaker: true,
    });
  });

  it('answers "nothing to route to" for anything it cannot read', () => {
    const nothing = { earphone: null, speaker: false };
    expect(decodeAudioOutputs(undefined)).toEqual(nothing);
    expect(decodeAudioOutputs('earphone')).toEqual(nothing);
    expect(decodeAudioOutputs({ earphone: { kind: 'hdmi', name: 'TV' }, speaker: 'yes' })).toEqual(nothing);
  });
});

describe('decodeVoices', () => {
  it('keeps what choosing a voice reads, and drops entries without an id or a language', () => {
    expect(
      decodeVoices([
        { id: 'ja-jp-x-local', language: 'ja-JP', quality: 400, networkConnectionRequired: false, notInstalled: false },
        { id: 'fr-fr-x-network', language: 'fr-FR', quality: 300, networkConnectionRequired: true, notInstalled: true },
        { language: 'en-US' },
        { id: 'xx' },
        'voice',
      ]),
    ).toEqual([
      { id: 'ja-jp-x-local', language: 'ja-JP', quality: 400, networkConnectionRequired: false, notInstalled: false },
      { id: 'fr-fr-x-network', language: 'fr-FR', quality: 300, networkConnectionRequired: true, notInstalled: true },
    ]);
    expect(decodeVoices(null)).toEqual([]);
  });
});

describe('decodeRoutedSpeechEvent', () => {
  it('reads the three things that can happen to a sentence', () => {
    expect(decodeRoutedSpeechEvent({ type: 'start', utteranceId: 'routed-1' })).toEqual({
      type: 'start',
      utteranceId: 'routed-1',
    });
    expect(
      decodeRoutedSpeechEvent({ type: 'finish', utteranceId: 'routed-1', misrouted: true }),
    ).toEqual({ type: 'finish', utteranceId: 'routed-1', misrouted: true });
    expect(
      decodeRoutedSpeechEvent({ type: 'error', utteranceId: 'routed-1', message: 'refused', audible: false }),
    ).toEqual({ type: 'error', utteranceId: 'routed-1', message: 'refused', audible: false });
  });

  it('drops an event it cannot attribute to a sentence', () => {
    expect(decodeRoutedSpeechEvent({ type: 'start' })).toBeNull();
    expect(decodeRoutedSpeechEvent({ type: 'progress', utteranceId: 'routed-1' })).toBeNull();
    expect(decodeRoutedSpeechEvent(undefined)).toBeNull();
  });
});

describe('routedSpeechNative', () => {
  it('is absent where the native module is, which leaves the app as it was', () => {
    // Jest has no ParlyRoutedSpeech module, like iOS.
    expect(routedSpeechNative).toBeNull();
  });
});
