import {
  READER_AWAY,
  READER_END,
  READER_LIVE,
  liveOffset,
  readerPosition,
  reattachIn,
} from '../threadScroll';

const CLEAR = 32;
const SLACK = 56;

describe('liveOffset', () => {
  it('rests on the end when nothing is anchored', () => {
    expect(liveOffset(500, 200, null, CLEAR)).toBe(300);
    expect(liveOffset(120, 200, null, CLEAR)).toBe(0);
  });

  it('follows the end while the anchored line is still below the top', () => {
    // The translation starts at 400; its window still shows 300..500.
    expect(liveOffset(500, 200, 400, CLEAR)).toBe(300);
  });

  it('holds once the first line has reached the top, however long the text grows', () => {
    expect(liveOffset(600, 200, 400, CLEAR)).toBe(368);
    expect(liveOffset(900, 200, 400, CLEAR)).toBe(368);
    expect(liveOffset(4000, 200, 400, CLEAR)).toBe(368);
  });

  it('never scrolls above the start', () => {
    expect(liveOffset(900, 200, 18, CLEAR)).toBe(0);
  });
});

describe('readerPosition', () => {
  it('is live within the slack of where the thread rests', () => {
    expect(readerPosition(368, 900, 200, 368, SLACK)).toBe(READER_LIVE);
    expect(readerPosition(330, 900, 200, 368, SLACK)).toBe(READER_LIVE);
  });

  it('is away anywhere else in the thread', () => {
    expect(readerPosition(100, 900, 200, 368, SLACK)).toBe(READER_AWAY);
    expect(readerPosition(500, 900, 200, 368, SLACK)).toBe(READER_AWAY);
  });

  it('reports the end apart when the thread rests higher up', () => {
    expect(readerPosition(700, 900, 200, 368, SLACK)).toBe(READER_END);
    expect(readerPosition(660, 900, 200, 368, SLACK)).toBe(READER_END);
  });

  it('is simply live at the end when the thread rests there', () => {
    expect(readerPosition(700, 900, 200, 700, SLACK)).toBe(READER_LIVE);
  });
});

describe('reattachIn', () => {
  it('waits out what is left of the idle time', () => {
    expect(reattachIn(10_000, 9_400, 1_500)).toBe(900);
  });

  it('does not wait for a reader who has been still long enough', () => {
    expect(reattachIn(10_000, 2_000, 1_500)).toBe(0);
  });
});
