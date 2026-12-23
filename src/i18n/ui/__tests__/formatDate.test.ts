import { formatLongDate } from '../formatDate';
import { UI_LANGUAGES } from '../registry';

describe('formatLongDate', () => {
  it('writes the date the way each shipped language does', () => {
    expect(formatLongDate('2027-04-30', 'en')).toBe('April 30, 2027');
    expect(formatLongDate('2027-04-30', 'fr')).toBe('30 avril 2027');
    expect(formatLongDate('2027-04-30', 'de')).toBe('30. April 2027');
    expect(formatLongDate('2027-04-30', 'es')).toBe('30 de abril de 2027');
    expect(formatLongDate('2027-04-30', 'ja')).toBe('2027年4月30日');
  });

  it('never shows a machine date in a shipped language', () => {
    for (const { code } of UI_LANGUAGES) {
      expect(formatLongDate('2027-04-30', code)).not.toContain('2027-04-30');
    }
  });

  it('is a calendar day, whatever zone the phone is in', () => {
    expect(formatLongDate('2027-01-01', 'en')).toBe('January 1, 2027');
    expect(formatLongDate('2027-12-31', 'en')).toBe('December 31, 2027');
  });

  it('hands back what it cannot read', () => {
    expect(formatLongDate('soon', 'fr')).toBe('soon');
    expect(formatLongDate('', 'fr')).toBe('');
  });
});
