import { feedFloor, feedHeight, planHalf, statusRowHeight } from '../halfLayout';
import { DISC_SIZE, DISC_SIZE_HF, DISC_SIZE_MIN } from '../../../ui/primitives/discGeometry';

// Edge row height as SpeakerHalf lays it out at font scale 1: a 48 pt touch
// row plus the safe-area inset + 4. Both halves carry their chip there.
const edge = (inset: number): number => 48 + inset + 4;

function feedFor(halfHeight: number, fixed: number, fontScale: number, handsFree: boolean): number {
  const plan = planHalf(halfHeight, fixed, fontScale);
  return feedHeight(halfHeight, fixed, handsFree ? DISC_SIZE_HF : plan.pttDiscSize);
}

describe('heights', () => {
  it('match the styles they stand for at font scale 1', () => {
    expect(feedFloor(1)).toBe(68); // one 32 pt hero line + 18 + 18
    expect(statusRowHeight(1)).toBe(29); // 25 pt chip + 4
  });

  it('grow with the system font scale', () => {
    expect(feedFloor(1.3)).toBeGreaterThan(feedFloor(1));
    expect(statusRowHeight(1.3)).toBeGreaterThan(statusRowHeight(1));
  });
});

describe('planHalf on a 360x800 phone (400 pt halves, 38 / 20 pt insets)', () => {
  it('keeps the push-to-talk disc at its full size on both halves', () => {
    expect(planHalf(400, edge(20), 1).pttDiscSize).toBe(DISC_SIZE);
    expect(planHalf(400, edge(38), 1).pttDiscSize).toBe(DISC_SIZE);
  });

  it('gives the feed more than it had with the source zone above it', () => {
    // 122 pt was the feed before the rows were pinned and the zone removed.
    expect(feedFor(400, edge(20), 1, false)).toBeGreaterThanOrEqual(160);
    expect(feedFor(400, edge(38), 1, false)).toBeGreaterThanOrEqual(150);
  });

  it('hands the smaller disc to the feed in hands-free', () => {
    expect(feedFor(400, edge(38), 1, true)).toBeGreaterThanOrEqual(200);
    expect(feedFor(400, edge(20), 1, true)).toBeGreaterThanOrEqual(210);
  });

  it('still shows a whole hero line at font scale 1.3 without touching the disc', () => {
    const fixed = 48 * 1.3 + 38 + 4;
    expect(planHalf(400, fixed, 1.3).pttDiscSize).toBe(DISC_SIZE);
    expect(feedFor(400, fixed, 1.3, false)).toBeGreaterThanOrEqual(feedFloor(1.3));
  });
});

describe('planHalf in general', () => {
  it('holds the floor for every half from 320 pt (a 640 pt screen) up', () => {
    for (let half = 320; half <= 480; half += 4) {
      for (const handsFree of [false, true]) {
        expect(feedFor(half, edge(32), 1, handsFree)).toBeGreaterThanOrEqual(feedFloor(1));
        expect(feedFor(half, edge(24), 1, handsFree)).toBeGreaterThanOrEqual(feedFloor(1));
      }
    }
  });

  it('steps the disc down on a half too short for one hero line', () => {
    const { pttDiscSize } = planHalf(260, edge(24), 1);
    expect(pttDiscSize).toBeLessThan(DISC_SIZE);
    expect(feedFor(260, edge(24), 1, false)).toBeGreaterThanOrEqual(feedFloor(1));
  });

  it('never grows the disc past its full size or shrinks it past the minimum', () => {
    for (let half = 120; half <= 900; half += 20) {
      const { pttDiscSize } = planHalf(half, edge(24), 1);
      expect(pttDiscSize).toBeLessThanOrEqual(DISC_SIZE);
      expect(pttDiscSize).toBeGreaterThanOrEqual(DISC_SIZE_MIN);
    }
  });

  it('only ever shrinks the disc as the half gets shorter', () => {
    let previous = DISC_SIZE_MIN;
    for (let half = 200; half <= 500; half += 2) {
      const { pttDiscSize } = planHalf(half, edge(24), 1);
      expect(pttDiscSize).toBeGreaterThanOrEqual(previous);
      previous = pttDiscSize;
    }
  });

  it('uses the defaults until the half has been measured', () => {
    expect(planHalf(0, 0, 1)).toEqual({ pttDiscSize: DISC_SIZE });
  });
});
