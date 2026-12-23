import type { KeyStatus } from '../../../store/settingsStore';
import { en } from '../../../i18n/ui/en';
import { UI_LANGUAGES } from '../../../i18n/ui/registry';
import type { KeyValidation } from '../../../services/auth/validateApiKey';
import {
  connectionCardFor,
  draftKeyOutcome,
  keyStatusAfter,
  looksLikePaste,
  needsBillingHelp,
  statusOfStoredKey,
  validationLineFor,
} from '../keyStatus';

const EVERY_STATUS: readonly KeyStatus[] = ['none', 'unvalidated', 'valid', 'invalid', 'noApiAccess'];

describe('keyStatusAfter — what a verification does to the stored status', () => {
  it('moves on every verdict about the key or its account, whatever it was', () => {
    for (const current of EVERY_STATUS) {
      expect(keyStatusAfter({ status: 'ok' }, current)).toBe('valid');
      expect(keyStatusAfter({ status: 'invalid' }, current)).toBe('invalid');
      expect(keyStatusAfter({ status: 'malformed' }, current)).toBe('invalid');
      expect(keyStatusAfter({ status: 'noApiAccess' }, current)).toBe('noApiAccess');
    }
  });

  it('a key that verified once does not stay "valid" when its credits run out', () => {
    expect(keyStatusAfter({ status: 'noApiAccess' }, 'valid')).toBe('noApiAccess');
  });

  it('heals when the account can pay again', () => {
    expect(keyStatusAfter({ status: 'ok' }, 'noApiAccess')).toBe('valid');
  });

  it('leaves the status alone when the answer says nothing about the key', () => {
    for (const current of EVERY_STATUS) {
      expect(keyStatusAfter({ status: 'network' }, current)).toBe(current);
      expect(keyStatusAfter({ status: 'unknown', httpStatus: 503 }, current)).toBe(current);
    }
  });
});

describe('connectionCardFor', () => {
  it('is green for a valid key only', () => {
    expect(connectionCardFor('valid', en).tone).toBe('ok');
    for (const status of EVERY_STATUS.filter((s) => s !== 'valid')) {
      expect(connectionCardFor(status, en).tone).not.toBe('ok');
    }
  });

  it('blames the account, not the key, when there is no API access', () => {
    const card = connectionCardFor('noApiAccess', en);
    expect(card.tone).toBe('error');
    expect(card.title).toMatch(/account/i);
    expect(card.title).not.toBe(connectionCardFor('invalid', en).title);
    expect(card.subtitle).toMatch(/billing/i);
  });

  it('keeps the two problems apart in every language', () => {
    for (const { strings } of UI_LANGUAGES) {
      expect(connectionCardFor('noApiAccess', strings).title).not.toBe(
        connectionCardFor('invalid', strings).title,
      );
    }
  });

  it('asks for a check when nothing has verified the key yet', () => {
    expect(connectionCardFor('unvalidated', en).tone).toBe('warn');
  });
});

describe('needsBillingHelp', () => {
  it('is for the no-API-access verdict, once the check has finished', () => {
    expect(needsBillingHelp({ status: 'noApiAccess' }, false)).toBe(true);
    expect(needsBillingHelp({ status: 'noApiAccess' }, true)).toBe(false);
    expect(needsBillingHelp({ status: 'invalid' }, false)).toBe(false);
    expect(needsBillingHelp({ status: 'ok' }, false)).toBe(false);
    expect(needsBillingHelp(null, false)).toBe(false);
  });

  it('is also for a stored no-access status nobody has re-checked yet', () => {
    expect(needsBillingHelp(null, false, 'noApiAccess')).toBe(true);
    expect(needsBillingHelp(null, true, 'noApiAccess')).toBe(false);
    expect(needsBillingHelp(null, false, 'invalid')).toBe(false);
    // A fresh verdict outranks the stored one: the account has just been fixed.
    expect(needsBillingHelp({ status: 'ok' }, false, 'noApiAccess')).toBe(false);
  });
});

describe('statusOfStoredKey — a status with no key behind it', () => {
  it('believes the status while there is a key', () => {
    for (const status of EVERY_STATUS) {
      expect(statusOfStoredKey('sk-live', status)).toBe(status);
    }
  });

  it('reads as "none" when the keychain came back empty', () => {
    for (const status of EVERY_STATUS) {
      expect(statusOfStoredKey('', status)).toBe('none');
      expect(statusOfStoredKey('  ', status)).toBe('none');
    }
  });

  it('so an unchecked paste is kept instead of deferring to a key that is gone', () => {
    expect(draftKeyOutcome({ status: 'network' }, statusOfStoredKey('', 'valid'))).toBe('unvalidated');
    expect(draftKeyOutcome({ status: 'noApiAccess' }, statusOfStoredKey('', 'valid'))).toBe(
      'noApiAccess',
    );
  });
});

describe('draftKeyOutcome — whether a typed key replaces the stored one', () => {
  it('always stores a key that works', () => {
    for (const current of EVERY_STATUS) {
      expect(draftKeyOutcome({ status: 'ok' }, current)).toBe('valid');
    }
  });

  it('never stores a key Mistral refused or that is not a key', () => {
    for (const current of EVERY_STATUS) {
      expect(draftKeyOutcome({ status: 'invalid' }, current)).toBeNull();
      expect(draftKeyOutcome({ status: 'malformed' }, current)).toBeNull();
    }
  });

  it('stores a real key without billing, unless the current key works', () => {
    expect(draftKeyOutcome({ status: 'noApiAccess' }, 'none')).toBe('noApiAccess');
    expect(draftKeyOutcome({ status: 'noApiAccess' }, 'invalid')).toBe('noApiAccess');
    expect(draftKeyOutcome({ status: 'noApiAccess' }, 'valid')).toBeNull();
  });

  it('keeps an unchecked paste only when there is no key to lose', () => {
    expect(draftKeyOutcome({ status: 'network' }, 'none')).toBe('unvalidated');
    expect(draftKeyOutcome({ status: 'unknown', httpStatus: 500 }, 'none')).toBe('unvalidated');
    for (const current of EVERY_STATUS.filter((s) => s !== 'none')) {
      expect(draftKeyOutcome({ status: 'network' }, current)).toBeNull();
      expect(draftKeyOutcome({ status: 'unknown', httpStatus: 500 }, current)).toBeNull();
    }
  });
});

describe('validationLineFor', () => {
  const EVERY_RESULT: readonly KeyValidation[] = [
    { status: 'ok' },
    { status: 'malformed' },
    { status: 'invalid' },
    { status: 'noApiAccess' },
    { status: 'network' },
    { status: 'unknown', httpStatus: 500 },
  ];

  it('says nothing before a check, and "checking" during one', () => {
    expect(validationLineFor(null, false, en)).toBeNull();
    expect(validationLineFor(null, true, en)?.text).toBe(en.key.lines.checking);
    expect(validationLineFor({ status: 'invalid' }, true, en)?.text).toBe(en.key.lines.checking);
  });

  it('is green only for a key that works', () => {
    expect(validationLineFor({ status: 'ok' }, false, en)?.tone).toBe('ok');
    for (const result of EVERY_RESULT.filter((r) => r.status !== 'ok')) {
      expect(validationLineFor(result, false, en)?.tone).not.toBe('ok');
    }
  });

  it('gives every verdict its own sentence, in every language', () => {
    for (const { strings } of UI_LANGUAGES) {
      const texts = EVERY_RESULT.map((r) => validationLineFor(r, false, strings)?.text);
      expect(new Set(texts).size).toBe(EVERY_RESULT.length);
    }
  });

  it('never shows the reader an HTTP number or shouting capitals', () => {
    for (const { strings } of UI_LANGUAGES) {
      for (const result of EVERY_RESULT) {
        const text = validationLineFor(result, false, strings)?.text ?? '';
        expect(text).not.toMatch(/HTTP|\d{3}/);
        expect(text).not.toMatch(/[A-Z]{4,}/);
      }
    }
  });
});

describe('looksLikePaste', () => {
  const KEY = 'abcdefghijklmnopqrstuvwxyz012345';

  it('is a whole key arriving at once', () => {
    expect(looksLikePaste('', KEY)).toBe(true);
    expect(looksLikePaste('old', KEY)).toBe(true);
  });

  it('is not typing, deleting, or a short paste', () => {
    expect(looksLikePaste(KEY.slice(0, -1), KEY)).toBe(false);
    expect(looksLikePaste(KEY, KEY.slice(0, -1))).toBe(false);
    expect(looksLikePaste('', 'hello world')).toBe(false);
    expect(looksLikePaste('', ' '.repeat(40))).toBe(false);
  });
});
