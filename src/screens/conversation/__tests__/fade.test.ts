import { fadeBand, hiddenAbove, hiddenBelow } from '../fade';

const REST = 18;
const FULL = 42;

describe('hiddenAbove / hiddenBelow', () => {
  it('is zero at both ends while the content fits', () => {
    expect(hiddenAbove(0, 120, 200)).toBe(0);
    expect(hiddenBelow(0, 120, 200)).toBe(0);
  });

  it('splits the overflow between the two ends by scroll offset', () => {
    // 500 of content in a 200 viewport: 300 to scroll.
    expect(hiddenAbove(0, 500, 200)).toBe(0);
    expect(hiddenBelow(0, 500, 200)).toBe(300);
    expect(hiddenAbove(120, 500, 200)).toBe(120);
    expect(hiddenBelow(120, 500, 200)).toBe(180);
    expect(hiddenAbove(300, 500, 200)).toBe(300);
    expect(hiddenBelow(300, 500, 200)).toBe(0);
  });

  it('ignores a stale offset once the viewport has grown past the content', () => {
    // Hands-free came on: the text area grew and everything fits again, but the
    // last scroll event still said 80.
    expect(hiddenAbove(80, 240, 260)).toBe(0);
    expect(hiddenBelow(80, 240, 260)).toBe(0);
  });

  it('clamps an overscrolled offset', () => {
    expect(hiddenAbove(-12, 500, 200)).toBe(0);
    expect(hiddenAbove(340, 500, 200)).toBe(300);
    expect(hiddenBelow(340, 500, 200)).toBe(0);
  });
});

describe('fadeBand', () => {
  it('rests at the content padding, so resting text is never dimmed', () => {
    expect(fadeBand(REST, 0, FULL, 300)).toBe(REST);
    expect(fadeBand(REST, -56, FULL, 300)).toBe(REST);
  });

  it('deepens with what is hidden, up to a full line and no further', () => {
    expect(fadeBand(REST, 10, FULL, 300)).toBe(28);
    expect(fadeBand(REST, 24, FULL, 300)).toBe(FULL);
    expect(fadeBand(REST, 4000, FULL, 300)).toBe(FULL);
  });

  it('never takes more than a third of a short text area', () => {
    expect(fadeBand(REST, 4000, FULL, 90)).toBe(30);
  });

  it('never drops below the resting band, however short the area', () => {
    expect(fadeBand(REST, 4000, FULL, 30)).toBe(REST);
    expect(fadeBand(REST, 0, FULL, 0)).toBe(REST);
  });
});
