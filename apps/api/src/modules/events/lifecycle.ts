import { sectionCapacity, seatMapCapacity, type SeatMap } from '@gatepass/seatmap';
import type { Issue } from '../../lib/errors.js';

export const EVENT_STATUSES = ['draft', 'published', 'cancelled'] as const;
/** What is stored. Everything time-based is derived; see `eventPhase`. */
export type EventStatus = (typeof EVENT_STATUSES)[number];

/**
 * What people see. Only draft/published/cancelled are stored; the rest follow
 * from the clock, so no background job has to flip statuses on time.
 *
 * draft → published (announced, sales not open yet) → on_sale → sales_closed → ended
 * Any published event can be cancelled.
 */
export type EventPhase = 'draft' | 'published' | 'on_sale' | 'sales_closed' | 'ended' | 'cancelled';

export const CATEGORIES = [
  'music',
  'theatre',
  'comedy',
  'sports',
  'conference',
  'festival',
  'family',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Tier {
  /** Stable id, e.g. "vip". Tickets will reference it. */
  id: string;
  name: string;
  description?: string;
  /** In the currency's minor unit (cents for USD). 0 means free. */
  price: number;
  /** Seat map sections sold at this price. Each section belongs to exactly one tier. */
  sectionIds: string[];
  /** A lower price until a cutoff, after which `price` applies. */
  earlyBird?: { price: number; endsAt: Date } | null;
}

/** What a ticket in this tier costs right now: the early-bird price until its cutoff. */
export function currentPrice(tier: Pick<Tier, 'price' | 'earlyBird'>, now = new Date()): number {
  return tier.earlyBird && now < tier.earlyBird.endsAt ? tier.earlyBird.price : tier.price;
}

export interface EventTiming {
  startsAt: Date;
  endsAt: Date;
  /** When null, sales open as soon as the event is published. */
  salesStartAt?: Date | null;
  /** When null, sales close when the event starts. */
  salesEndAt?: Date | null;
  publishedAt?: Date | null;
}

/** Longest allowed event, to catch typos like the wrong year. */
const MAX_DURATION_MS = 31 * 24 * 60 * 60 * 1000;

export function salesWindow(e: EventTiming): { start: Date; end: Date } {
  return {
    start: e.salesStartAt ?? e.publishedAt ?? e.startsAt,
    end: e.salesEndAt ?? e.startsAt,
  };
}

export function eventPhase(e: EventTiming & { status: EventStatus }, now = new Date()): EventPhase {
  if (e.status === 'draft' || e.status === 'cancelled') return e.status;
  if (now >= e.endsAt) return 'ended';
  const sales = salesWindow(e);
  if (now < sales.start) return 'published';
  if (now < sales.end) return 'on_sale';
  return 'sales_closed';
}

/** Rules for the dates themselves, checked on every save. */
export function timingIssues(e: EventTiming): Issue[] {
  const issues: Issue[] = [];
  if (e.endsAt <= e.startsAt) {
    issues.push({ path: 'endsAt', message: 'must be after the start time' });
  } else if (e.endsAt.getTime() - e.startsAt.getTime() > MAX_DURATION_MS) {
    issues.push({ path: 'endsAt', message: 'must be within 31 days of the start' });
  }
  if (e.salesStartAt && e.salesStartAt >= e.endsAt) {
    issues.push({ path: 'salesStartAt', message: 'must be before the event ends' });
  }
  if (e.salesEndAt && e.salesEndAt > e.endsAt) {
    issues.push({ path: 'salesEndAt', message: 'cannot be after the event ends' });
  }
  if (e.salesStartAt && e.salesEndAt && e.salesStartAt >= e.salesEndAt) {
    issues.push({ path: 'salesEndAt', message: 'must be after sales open' });
  }
  return issues;
}

/** Structural tier rules, checked on every save. */
export function tierIssues(tiers: Tier[], seatMap: SeatMap): Issue[] {
  const issues: Issue[] = [];
  const sectionNames = new Map(seatMap.sections.map((s) => [s.id, s.name]));
  const owner = new Map<string, number>();
  const ids = new Set<string>();
  const names = new Set<string>();

  tiers.forEach((tier, i) => {
    if (ids.has(tier.id))
      issues.push({ path: `tiers.${i}.id`, message: `duplicate tier id "${tier.id}"` });
    ids.add(tier.id);
    const name = tier.name.toLowerCase();
    if (names.has(name)) {
      issues.push({
        path: `tiers.${i}.name`,
        message: `another tier is already named "${tier.name}"`,
      });
    }
    names.add(name);

    for (const sectionId of tier.sectionIds) {
      if (!sectionNames.has(sectionId)) {
        issues.push({
          path: `tiers.${i}.sectionIds`,
          message: `section "${sectionId}" is not in this event's seat map`,
        });
        continue;
      }
      const previous = owner.get(sectionId);
      if (previous !== undefined) {
        issues.push({
          path: `tiers.${i}.sectionIds`,
          message: `"${sectionNames.get(sectionId)}" is already in the "${tiers[previous]!.name}" tier`,
        });
      } else {
        owner.set(sectionId, i);
      }
    }
  });
  return issues;
}

export interface PublishCheck {
  status: EventStatus;
  startsAt: Date;
  endsAt: Date;
  salesStartAt?: Date | null;
  salesEndAt?: Date | null;
  tiers: Tier[];
  seatMap: SeatMap;
}

/**
 * Everything that still blocks publishing, as readable sentences. Empty means
 * the event can be published. The web app shows this list as a checklist.
 */
export function publishIssues(e: PublishCheck, now = new Date()): string[] {
  const issues: string[] = [];
  if (e.startsAt <= now) issues.push('The start time must be in the future.');
  if (e.salesEndAt && e.salesEndAt <= now) issues.push('The sales end time must be in the future.');
  for (const issue of timingIssues(e))
    issues.push(`${labels[issue.path] ?? issue.path} ${issue.message}.`);

  if (e.seatMap.sections.length === 0) {
    issues.push(
      "The seat map has no sections. Add some to the venue, then refresh this event's copy.",
    );
  } else if (seatMapCapacity(e.seatMap).total === 0) {
    issues.push('The seat map has no seats or standing capacity.');
  }
  if (e.tiers.length === 0) issues.push('Add at least one ticket tier.');

  for (const issue of tierIssues(e.tiers, e.seatMap)) issues.push(capitalize(`${issue.message}.`));
  const assigned = new Set(e.tiers.flatMap((t) => t.sectionIds));
  const unpriced = e.seatMap.sections.filter((s) => !assigned.has(s.id)).map((s) => s.name);
  if (unpriced.length > 0 && e.tiers.length > 0) {
    issues.push(`Put every section in a tier. Not priced yet: ${unpriced.join(', ')}.`);
  }
  for (const tier of e.tiers) {
    if (tier.sectionIds.length === 0) issues.push(`The "${tier.name}" tier has no sections.`);
    if (tier.earlyBird && tier.earlyBird.endsAt > e.startsAt) {
      issues.push(`The "${tier.name}" tier's early-bird price must end before the event starts.`);
    }
  }
  return issues;
}

const labels: Record<string, string> = {
  endsAt: 'The end time',
  salesStartAt: 'The sales start time',
  salesEndAt: 'The sales end time',
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function tierCapacity(tier: Tier, seatMap: SeatMap): number {
  const sections = new Map(seatMap.sections.map((s) => [s.id, s]));
  return tier.sectionIds.reduce((sum, id) => {
    const section = sections.get(id);
    return section ? sum + sectionCapacity(section) : sum;
  }, 0);
}

export function priceRange(tiers: Tier[], now = new Date()): { min: number; max: number } | null {
  if (tiers.length === 0) return null;
  const prices = tiers.map((t) => currentPrice(t, now));
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

/** Drops section ids that are no longer in the seat map (after re-syncing from the venue). */
export function pruneTiers(tiers: Tier[], seatMap: SeatMap): { tiers: Tier[]; removed: string[] } {
  const valid = new Set(seatMap.sections.map((s) => s.id));
  const removed: string[] = [];
  const pruned = tiers.map((tier) => {
    const kept = tier.sectionIds.filter((id) => valid.has(id));
    removed.push(...tier.sectionIds.filter((id) => !valid.has(id)));
    return { ...tier, sectionIds: kept };
  });
  return { tiers: pruned, removed };
}
