import { sectionIdSchema } from '@gatepass/seatmap';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { CATEGORIES, EVENT_STATUSES } from './lifecycle.js';

export function isValidCurrency(code: string): boolean {
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: code });
    return /^[A-Z]{3}$/.test(code);
  } catch {
    return false;
  }
}

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));
const optionalInstant = instant.nullable().optional();

export const tierSchema = z.object({
  id: sectionIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z
    .string()
    .trim()
    .max(200)
    .transform((v) => v || undefined)
    .optional(),
  /** Minor units (cents). Up to 100 million keeps sums safely inside a double. */
  price: z.number().int().min(0).max(100_000_000),
  sectionIds: z.array(sectionIdSchema).max(100),
});

const details = {
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(5000),
  category: z.enum(CATEGORIES),
  startsAt: instant,
  endsAt: instant,
  salesStartAt: optionalInstant,
  salesEndAt: optionalInstant,
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isValidCurrency, 'use a three-letter currency code, e.g. LKR'),
  maxTicketsPerOrder: z.number().int().min(1).max(50),
  tiers: z.array(tierSchema).max(20),
};

export const createEventSchema = z.object({
  venueId: objectId,
  title: details.title,
  description: details.description.default(''),
  category: details.category,
  startsAt: details.startsAt,
  endsAt: details.endsAt,
  salesStartAt: details.salesStartAt,
  salesEndAt: details.salesEndAt,
  currency: details.currency,
  maxTicketsPerOrder: details.maxTicketsPerOrder.default(10),
  tiers: details.tiers.default([]),
});

export const updateEventSchema = z
  .object(details)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'provide at least one field');

export type UpdateEventInput = z.infer<typeof updateEventSchema>;

export const cancelEventSchema = z.object({
  reason: z.string().trim().min(1, 'tell attendees why').max(500),
});

export const eventParamsSchema = z.object({ eventId: objectId });

export const orgEventsQuerySchema = z.object({
  status: z.enum(EVENT_STATUSES).optional(),
});

export const catalogQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.enum(CATEGORIES).optional(),
  city: z.string().trim().max(100).optional(),
  from: instant.optional(),
  to: instant.optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});
export type CatalogQuery = z.infer<typeof catalogQuerySchema>;
