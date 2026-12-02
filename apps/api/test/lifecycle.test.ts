import { emptySeatMap, seatedSectionSchema, type SeatMap } from '@gatepass/seatmap';
import { describe, expect, it } from 'vitest';
import {
  eventPhase,
  priceRange,
  pruneTiers,
  publishIssues,
  tierCapacity,
  tierIssues,
  timingIssues,
  type Tier,
} from '../src/modules/events/lifecycle.js';

const at = (iso: string) => new Date(iso);
const NOW = at('2027-01-10T12:00:00Z');

const map: SeatMap = {
  ...emptySeatMap(),
  sections: [
    seatedSectionSchema.parse({
      kind: 'seated',
      id: 'front',
      name: 'Front',
      x: 100,
      y: 150,
      rows: 2,
      seatsPerRow: 5,
    }),
    seatedSectionSchema.parse({
      kind: 'seated',
      id: 'back',
      name: 'Back',
      x: 100,
      y: 300,
      rows: 4,
      seatsPerRow: 5,
    }),
    { kind: 'ga', id: 'pit', name: 'Pit', x: 600, y: 150, width: 200, height: 100, capacity: 50 },
  ],
};

const tiers: Tier[] = [
  { id: 'vip', name: 'VIP', price: 500000, sectionIds: ['front'] },
  { id: 'standard', name: 'Standard', price: 150000, sectionIds: ['back', 'pit'] },
];

const timing = {
  startsAt: at('2027-02-01T19:00:00Z'),
  endsAt: at('2027-02-01T23:00:00Z'),
  salesStartAt: null,
  salesEndAt: null,
  publishedAt: at('2027-01-05T00:00:00Z'),
};

describe('eventPhase', () => {
  const published = { ...timing, status: 'published' as const };

  it('reports stored statuses directly', () => {
    expect(eventPhase({ ...timing, status: 'draft' }, NOW)).toBe('draft');
    expect(eventPhase({ ...timing, status: 'cancelled' }, NOW)).toBe('cancelled');
  });

  it('derives the selling phase from the clock', () => {
    const scheduled = { ...published, salesStartAt: at('2027-01-15T00:00:00Z') };
    expect(eventPhase(scheduled, NOW)).toBe('published');
    expect(eventPhase(published, NOW)).toBe('on_sale');
    expect(eventPhase(published, at('2027-02-01T20:00:00Z'))).toBe('sales_closed');
    expect(eventPhase(published, at('2027-02-01T23:00:00Z'))).toBe('ended');
  });

  it('can keep sales open during the event', () => {
    const late = { ...published, salesEndAt: at('2027-02-01T21:00:00Z') };
    expect(eventPhase(late, at('2027-02-01T20:00:00Z'))).toBe('on_sale');
  });
});

describe('timingIssues', () => {
  it('accepts a sensible schedule', () => {
    expect(timingIssues({ ...timing, salesStartAt: NOW, salesEndAt: timing.startsAt })).toEqual([]);
  });

  it('rejects inverted or overlong ranges', () => {
    expect(timingIssues({ ...timing, endsAt: timing.startsAt })[0]?.path).toBe('endsAt');
    expect(timingIssues({ ...timing, endsAt: at('2027-04-01T00:00:00Z') })[0]?.message).toBe(
      'must be within 31 days of the start',
    );
    expect(
      timingIssues({
        ...timing,
        salesStartAt: at('2027-01-20T00:00:00Z'),
        salesEndAt: at('2027-01-19T00:00:00Z'),
      }),
    ).toEqual([{ path: 'salesEndAt', message: 'must be after sales open' }]);
    expect(timingIssues({ ...timing, salesEndAt: at('2027-02-02T00:00:00Z') })[0]?.path).toBe(
      'salesEndAt',
    );
  });
});

describe('tierIssues', () => {
  it('accepts valid tiers', () => {
    expect(tierIssues(tiers, map)).toEqual([]);
  });

  it('rejects sections in two tiers, unknown sections and duplicates', () => {
    const issues = tierIssues(
      [
        { id: 'a', name: 'A', price: 0, sectionIds: ['front', 'ghost'] },
        { id: 'a', name: 'a', price: 0, sectionIds: ['front'] },
      ],
      map,
    );
    expect(issues.map((i) => i.message)).toEqual([
      'section "ghost" is not in this event\'s seat map',
      'duplicate tier id "a"',
      'another tier is already named "a"',
      '"Front" is already in the "A" tier',
    ]);
  });
});

describe('publishIssues', () => {
  const draft = { ...timing, status: 'draft' as const, tiers, seatMap: map };

  it('is empty for a complete event', () => {
    expect(publishIssues(draft, NOW)).toEqual([]);
  });

  it('lists everything that is missing', () => {
    const past = { startsAt: at('2027-01-01T19:00:00Z'), endsAt: at('2027-01-01T23:00:00Z') };
    const issues = publishIssues({ ...draft, ...past, tiers: [tiers[0]!] }, NOW);
    expect(issues).toEqual([
      'The start time must be in the future.',
      'Put every section in a tier. Not priced yet: Back, Pit.',
    ]);
    expect(publishIssues({ ...draft, endsAt: at('2027-04-01T00:00:00Z') }, NOW)).toEqual([
      'The end time must be within 31 days of the start.',
    ]);
    expect(publishIssues({ ...draft, tiers: [] }, NOW)).toEqual(['Add at least one ticket tier.']);
    expect(publishIssues({ ...draft, seatMap: emptySeatMap(), tiers: [] }, NOW)[0]).toMatch(
      /no sections/,
    );
  });
});

describe('tier helpers', () => {
  it('computes capacity and price range', () => {
    expect(tierCapacity(tiers[0]!, map)).toBe(10);
    expect(tierCapacity(tiers[1]!, map)).toBe(70);
    expect(priceRange(tiers)).toEqual({ min: 150000, max: 500000 });
    expect(priceRange([])).toBeNull();
  });

  it('prunes sections that left the seat map', () => {
    const smaller = { ...map, sections: map.sections.filter((s) => s.id !== 'pit') };
    const { tiers: pruned, removed } = pruneTiers(tiers, smaller);
    expect(pruned[1]!.sectionIds).toEqual(['back']);
    expect(removed).toEqual(['pit']);
  });
});
