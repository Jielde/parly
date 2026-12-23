import type { KeyStatus } from '../../../store/settingsStore';
import { STT_MODELS } from '../../../store/settingsStore';
import { en } from '../../../i18n/ui/en';
import { UI_LANGUAGES } from '../../../i18n/ui/registry';
import {
  accountRowOpen,
  accountStartsFirst,
  engineSummary,
  keyboardOverlap,
  samePeople,
  scrollToReveal,
} from '../layout';

const EVERY_STATUS: readonly KeyStatus[] = ['none', 'unvalidated', 'valid', 'invalid', 'noApiAccess'];

describe('accountStartsFirst — where the Mistral account sits', () => {
  it('is a row further down only for a key that works', () => {
    expect(accountStartsFirst('valid')).toBe(false);
  });

  it('takes the top of the page for every key that needs attention', () => {
    for (const status of EVERY_STATUS.filter((s) => s !== 'valid')) {
      expect(accountStartsFirst(status)).toBe(true);
    }
  });
});

describe('accountRowOpen', () => {
  it('stays closed for a healthy key until the owner opens it', () => {
    expect(accountRowOpen(false, 'valid')).toBe(false);
    expect(accountRowOpen(true, 'valid')).toBe(true);
  });

  it('cannot be folded over a key that needs attention', () => {
    for (const status of EVERY_STATUS.filter((s) => s !== 'valid')) {
      expect(accountRowOpen(false, status)).toBe(true);
      expect(accountRowOpen(true, status)).toBe(true);
    }
  });
});

describe('samePeople', () => {
  it('is true for the same names in the same order', () => {
    expect(samePeople([], [])).toBe(true);
    expect(samePeople(['Camille', '健太'], ['Camille', '健太'])).toBe(true);
  });

  it('is false when a name, the order or the count differs', () => {
    expect(samePeople(['Camille'], ['Camile'])).toBe(false);
    expect(samePeople(['Camille', 'Kenta'], ['Kenta', 'Camille'])).toBe(false);
    expect(samePeople(['Camille'], ['Camille', 'Kenta'])).toBe(false);
    expect(samePeople(['Camille', 'Kenta'], ['Camille'])).toBe(false);
    expect(samePeople([], ['Camille'])).toBe(false);
  });
});

describe('engineSummary — what the closed speech-recognition row says', () => {
  it('names the current version for the model that does not retire', () => {
    for (const model of STT_MODELS.filter((m) => m.retires === null)) {
      expect(engineSummary(model.id, STT_MODELS, en)).toBe(en.settings.engineCurrent);
    }
  });

  it('names the previous version for a model with a retirement date', () => {
    const retiring = STT_MODELS.filter((m) => m.retires !== null);
    expect(retiring.length).toBeGreaterThan(0);
    for (const model of retiring) {
      expect(engineSummary(model.id, STT_MODELS, en)).toBe(en.settings.enginePrevious);
    }
  });

  it('reads an unknown model as the current version, like the store does', () => {
    expect(engineSummary('not-a-model', STT_MODELS, en)).toBe(en.settings.engineCurrent);
  });

  it('tells the two apart in every language', () => {
    for (const { strings } of UI_LANGUAGES) {
      const summaries = STT_MODELS.map((m) => engineSummary(m.id, STT_MODELS, strings));
      expect(new Set(summaries).size).toBe(2);
    }
  });
});

describe('scrollToReveal', () => {
  const viewport = { top: 100, bottom: 700 };

  it('does not move when the content already ends inside the page', () => {
    expect(scrollToReveal({ top: 300, bottom: 500 }, viewport)).toBe(0);
    expect(scrollToReveal({ top: 300, bottom: 700 }, viewport)).toBe(0);
  });

  it('scrolls by what sticks out below', () => {
    expect(scrollToReveal({ top: 500, bottom: 820 }, viewport)).toBe(120);
  });

  it('never pushes the top of the content off the page', () => {
    // 900 tall in a 600 page: only the 150 above it can be given back.
    expect(scrollToReveal({ top: 250, bottom: 1150 }, viewport)).toBe(150);
    expect(scrollToReveal({ top: 100, bottom: 1150 }, viewport)).toBe(0);
    expect(scrollToReveal({ top: 40, bottom: 1150 }, viewport)).toBe(0);
  });
});

describe('keyboardOverlap — how much of the page the keyboard hides', () => {
  it('is the whole keyboard when it is drawn over a full-height page', () => {
    expect(keyboardOverlap(800, 800, 300)).toBe(300);
  });

  it('is nothing when the window already shrank to make room', () => {
    expect(keyboardOverlap(500, 800, 300)).toBe(0);
    expect(keyboardOverlap(480, 800, 300)).toBe(0);
  });

  it('is only the part that is covered, and never more than the keyboard', () => {
    expect(keyboardOverlap(560, 800, 300)).toBe(60);
    expect(keyboardOverlap(900, 800, 300)).toBe(300);
  });

  it('is nothing without a keyboard', () => {
    expect(keyboardOverlap(800, 800, 0)).toBe(0);
  });
});
