import {
  DISC_HIT_SLOP,
  DISC_SIZE,
  DISC_SIZE_HF,
  DISC_SIZE_MIN,
  discDiameter,
  discScale,
  discShrink,
  discSlotSize,
  holdRetention,
  roomBesideDisc,
} from '../discGeometry';

describe('disc geometry', () => {
  it('leaves the push-to-talk disc at its full size', () => {
    expect(discScale(0, DISC_SIZE)).toBe(1);
    expect(discDiameter(0, DISC_SIZE)).toBe(108);
    expect(discShrink(0, DISC_SIZE)).toBe(0);
  });

  it('keeps the hands-free disc a comfortable tap', () => {
    const visual = discDiameter(1, DISC_SIZE);
    expect(visual).toBeCloseTo(DISC_SIZE_HF);
    expect(visual).toBeGreaterThanOrEqual(56);
    expect(discSlotSize(1, DISC_SIZE)).toBeGreaterThanOrEqual(48);
    expect(discShrink(1, DISC_SIZE)).toBeCloseTo(1);
  });

  it('gives a substantial share of the disc height back to the text in hands-free', () => {
    expect(discSlotSize(0, DISC_SIZE) - discSlotSize(1, DISC_SIZE)).toBeGreaterThanOrEqual(40);
  });

  it('always reserves at least the disc itself, all the way through the transition', () => {
    for (let step = 0; step <= 10; step++) {
      const compact = step / 10;
      expect(discSlotSize(compact, DISC_SIZE)).toBeGreaterThan(discDiameter(compact, DISC_SIZE));
    }
  });

  it('lands on the same hands-free disc whatever the push-to-talk size was', () => {
    expect(discDiameter(1, DISC_SIZE_MIN)).toBeCloseTo(DISC_SIZE_HF);
    expect(discDiameter(0, DISC_SIZE_MIN)).toBe(DISC_SIZE_MIN);
    expect(DISC_SIZE_MIN).toBeGreaterThanOrEqual(56);
    // A stepped-down push-to-talk disc is still bigger than the hands-free one.
    expect(DISC_SIZE_MIN).toBeGreaterThan(DISC_SIZE_HF);
  });
});

describe('holdRetention', () => {
  it('lets a holding thumb drift as far as the old 200 pt touch box did', () => {
    // Before the slot became the touch target: 100 pt half-box + the default
    // 20 pt retention = 120 pt from the centre.
    const slot = discSlotSize(0, DISC_SIZE);
    expect(slot / 2 + DISC_HIT_SLOP + holdRetention(slot)).toBe(120);
  });

  it('keeps that reach when the disc is smaller', () => {
    for (const size of [DISC_SIZE_MIN, 90, DISC_SIZE]) {
      const slot = discSlotSize(0, size);
      expect(slot / 2 + DISC_HIT_SLOP + holdRetention(slot)).toBe(120);
    }
  });

  it('never goes negative', () => {
    expect(holdRetention(400)).toBe(0);
  });
});

describe('roomBesideDisc', () => {
  it('is the room beside the full diameter for a row as deep as the radius', () => {
    // 360 wide, 108 disc, 24 margin: 180 - 54 - 24.
    expect(roomBesideDisc(360, 108, 200, 24)).toBe(102);
  });

  it('is wider for a short row along the top of the slot, where the rim curves away', () => {
    const room = roomBesideDisc(360, 108, 22, 24);
    expect(room).toBeGreaterThan(110);
    expect(room).toBeLessThan(180 - 24);
  });

  it('gives the whole side to a row that stays above the rim', () => {
    expect(roomBesideDisc(360, 108, 6, 24)).toBe(156);
  });

  it('has more room beside the hands-free disc', () => {
    expect(roomBesideDisc(360, DISC_SIZE_HF, 22, 24)).toBeGreaterThan(
      roomBesideDisc(360, DISC_SIZE, 22, 24),
    );
  });

  it('is never negative on a very narrow half', () => {
    expect(roomBesideDisc(120, 108, 60, 24)).toBe(0);
  });
});
