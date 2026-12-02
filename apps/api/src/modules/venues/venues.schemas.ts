import { seatMapSchema } from '@gatepass/seatmap';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || undefined)
    .optional();

export const addressSchema = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: optionalText(200),
  city: z.string().trim().min(1).max(100),
  region: optionalText(100),
  postalCode: optionalText(20),
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'use a two-letter country code, e.g. LK'),
});

const timezone = z.string().refine(isValidTimeZone, 'unknown time zone');

export const createVenueSchema = z.object({
  name: z.string().trim().min(1).max(100),
  address: addressSchema,
  timezone,
  seatMap: seatMapSchema.optional(),
});

export const updateVenueSchema = z
  .object({ name: z.string().trim().min(1).max(100), address: addressSchema, timezone })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'provide at least one field');

export const saveSeatMapSchema = z.object({
  seatMap: seatMapSchema,
  /** The seatMapVersion the client loaded. A mismatch means someone else saved first. */
  expectedVersion: z.number().int().min(1),
});

export const venueParamsSchema = z.object({ venueId: objectId });
