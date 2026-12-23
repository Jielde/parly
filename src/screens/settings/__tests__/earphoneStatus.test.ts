import { uiStrings } from '../../../i18n/ui';
import { earphoneStatusFor } from '../earphoneStatus';

const ui = uiStrings('en');

describe('earphoneStatusFor', () => {
  it('says nothing until the phone has answered', () => {
    expect(earphoneStatusFor(null, ui)).toBeNull();
  });

  it('names a Bluetooth earphone by its own name', () => {
    expect(
      earphoneStatusFor({ earphone: { kind: 'bluetooth', name: 'Pixel Buds' }, speaker: true }, ui),
    ).toEqual({ tone: 'ok', text: 'Earphone detected: Pixel Buds.' });
  });

  it('names an earphone that gives no name by what it is', () => {
    const status = (kind: 'bluetooth' | 'wired' | 'usb') =>
      earphoneStatusFor({ earphone: { kind, name: null }, speaker: true }, ui)?.text;
    expect(status('bluetooth')).toBe('Earphone detected: Bluetooth earphone.');
    expect(status('wired')).toBe('Earphone detected: wired earphones.');
    expect(status('usb')).toBe('Earphone detected: USB earphones.');
  });

  it('says so when no earphone is connected', () => {
    expect(earphoneStatusFor({ earphone: null, speaker: true }, ui)).toEqual({
      tone: 'fgMuted',
      text: ui.settings.earphone.none,
    });
  });

  it('has the sentence in every shipped language', () => {
    for (const code of ['en', 'fr', 'ja', 'es', 'de'] as const) {
      const strings = uiStrings(code);
      expect(strings.settings.earphone.detected('Buds')).toContain('Buds');
      expect(strings.settings.earphone.label).not.toBe('');
      expect(strings.settings.earphone.hint).not.toBe('');
    }
  });
});
