import { describe, expect, it } from 'vitest';
import {
  alphaLabel,
  emptySeatMap,
  expandSection,
  expandSeatMap,
  gridSeats,
  seatMapCapacity,
  seatMapSchema,
  sectionBounds,
  seatedSectionSchema,
  validateSeatMap,
  type SeatMap,
  type SeatedSection,
} from '../src/index.js';

const seated = (overrides: Partial<SeatedSection> = {}): SeatedSection =>
  seatedSectionSchema.parse({
    kind: 'seated',
    id: 'stalls',
    name: 'Stalls',
    x: 100,
    y: 200,
    rows: 3,
    seatsPerRow: 4,
    ...overrides,
  });

const mapWith = (...sections: SeatMap['sections']): SeatMap => ({
  ...emptySeatMap(),
  sections,
});

describe('row labels', () => {
  it('uses spreadsheet-style letters', () => {
    expect([1, 2, 26, 27, 28, 52, 53, 702, 703].map(alphaLabel)).toEqual([
      'A',
      'B',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ]);
  });
});

describe('expanding a seated section', () => {
  it('numbers seats row by row with stable ids', () => {
    const seats = expandSection(seated());
    expect(seats).toHaveLength(12);
    expect(seats.slice(0, 5).map((s) => s.id)).toEqual([
      'stalls/A-1',
      'stalls/A-2',
      'stalls/A-3',
      'stalls/A-4',
      'stalls/B-1',
    ]);
  });

  it('supports numeric rows, offsets and right-to-left numbering', () => {
    const seats = gridSeats(
      seated({
        rows: 1,
        seatsPerRow: 3,
        rowLabels: 'numeric',
        firstRow: 5,
        firstSeat: 101,
        seatOrder: 'rtl',
      }),
    );
    expect(seats.map((s) => s.key)).toEqual(['5-103', '5-102', '5-101']);
    // Seat 101 is rightmost.
    expect(seats[2]!.x).toBeGreaterThan(seats[0]!.x);
  });

  it('drops removed seats and flags accessible ones', () => {
    const seats = expandSection(seated({ removedSeats: ['A-1', 'A-2'], accessibleSeats: ['C-4'] }));
    expect(seats).toHaveLength(10);
    expect(seats.find((s) => s.key === 'A-1')).toBeUndefined();
    expect(seats.find((s) => s.key === 'C-4')?.accessible).toBe(true);
  });

  it('keeps seats inside the section bounds', () => {
    const section = seated({ rows: 10, seatsPerRow: 20 });
    const box = sectionBounds(section);
    for (const seat of expandSection(section)) {
      expect(seat.x).toBeGreaterThan(box.x);
      expect(seat.x).toBeLessThan(box.x + box.width);
      expect(seat.y).toBeGreaterThan(box.y);
      expect(seat.y).toBeLessThan(box.y + box.height);
    }
  });
});

describe('capacity', () => {
  it('adds seated and standing capacity', () => {
    const map = mapWith(seated({ removedSeats: ['A-1'] }), {
      kind: 'ga',
      id: 'pit',
      name: 'Pit',
      x: 500,
      y: 200,
      width: 200,
      height: 100,
      capacity: 300,
    });
    expect(seatMapCapacity(map)).toEqual({ seated: 11, standing: 300, total: 311 });
    expect(expandSeatMap(map)).toHaveLength(11);
  });
});

describe('seat map validation', () => {
  it('accepts a valid map and fills defaults', () => {
    const result = seatMapSchema.safeParse({
      width: 1000,
      height: 700,
      sections: [{ kind: 'seated', id: 'a', name: 'A', x: 100, y: 200, rows: 2, seatsPerRow: 2 }],
    });
    expect(result.success).toBe(true);
    expect(result.data?.stage).toBeNull();
    expect(result.data?.sections[0]).toMatchObject({
      rowLabels: 'alpha',
      firstSeat: 1,
      removedSeats: [],
    });
  });

  it('rejects overlapping sections', () => {
    const result = validateSeatMap(
      mapWith(seated({ id: 'a', name: 'A' }), seated({ id: 'b', name: 'B', x: 120 })),
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.issues[0]!.message).toBe('"B" overlaps "A"');
  });

  it('rejects sections on the stage or off the canvas', () => {
    const onStage = validateSeatMap(mapWith(seated({ x: 360, y: 30 })));
    const offCanvas = validateSeatMap(mapWith(seated({ x: 950 })));
    expect(!onStage.success && onStage.issues.map((i) => i.message)).toContain(
      '"Stalls" overlaps the stage',
    );
    expect(!offCanvas.success && offCanvas.issues[0]!.message).toMatch(/past the edge/);
  });

  it('rejects duplicate ids and names', () => {
    const result = validateSeatMap(
      mapWith(seated({ id: 'a', name: 'Same' }), seated({ id: 'a', name: 'same', y: 400 })),
    );
    expect(!result.success && result.issues.map((i) => i.message)).toEqual([
      'Duplicate section id "a"',
      'Another section is already named "same"',
    ]);
  });

  it('rejects seat exceptions outside the grid', () => {
    const result = validateSeatMap(mapWith(seated({ removedSeats: ['Z-99'] })));
    expect(!result.success && result.issues[0]).toMatchObject({
      path: ['sections', 0, 'removedSeats'],
      message: expect.stringContaining('Z-99'),
    });
  });

  it('reports structural errors with paths', () => {
    const result = validateSeatMap({
      width: 1000,
      height: 700,
      sections: [{ kind: 'seated', id: 'Bad Id!' }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues.some((i) => i.path.join('.') === 'sections.0.id')).toBe(true);
    }
  });

  it('caps the total number of seats', () => {
    // 6 sections of 100x100 = 60,000 seats on a big canvas, laid out without overlaps.
    const sections = Array.from({ length: 6 }, (_, i) =>
      seated({
        id: `s${i}`,
        name: `S${i}`,
        x: (i % 2) * 2450,
        y: Math.floor(i / 2) * 2430 + 100,
        rows: 100,
        seatsPerRow: 100,
      }),
    );
    const result = validateSeatMap({
      ...emptySeatMap(),
      stage: null,
      width: 5000,
      height: 5000,
      sections,
    });
    expect(!result.success && result.issues.map((i) => i.message)).toContain(
      'A venue can have at most 50,000 seats',
    );
  });
});

describe('section names', () => {
  it('must be a single line', () => {
    expect(
      seatedSectionSchema.safeParse({
        kind: 'seated',
        id: 'a',
        name: 'A\nB',
        x: 0,
        y: 0,
        rows: 1,
        seatsPerRow: 1,
      }).success,
    ).toBe(false);
  });
});
