import { z } from 'zod';

/** Canvas coordinates are abstract units; the web app scales them to fit. */
export const LIMITS = {
  canvas: { min: 200, max: 5000 },
  sections: 100,
  rows: 100,
  seatsPerRow: 100,
  /** Total seated seats in one venue. */
  seats: 50_000,
  gaCapacity: 100_000,
} as const;

/** Names and labels: one line, no control characters. */
const singleLine = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    // Matching control characters is the point of this pattern.
    // eslint-disable-next-line no-control-regex
    .refine((s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s), 'must be a single line of text');

const coord = z.number().int().min(0).max(LIMITS.canvas.max);
const size = z.number().int().min(20).max(LIMITS.canvas.max);

/** Lowercase, url-safe, stable. Becomes part of every seat id in the section. */
export const sectionIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'use 1-32 lowercase letters, numbers or hyphens');

/** A seat inside a section, e.g. "B-12" (row B, seat 12). */
export const seatKeySchema = z.string().regex(/^[A-Z0-9]{1,4}-\d{1,4}$/, 'invalid seat key');

const sectionBase = {
  id: sectionIdSchema,
  name: singleLine(1, 40),
  x: coord,
  y: coord,
};

/**
 * A rectangular block of numbered seats. Seats are derived from these
 * parameters (see `expandSection`), so a 30x40 block is stored as a few
 * numbers plus the exceptions: removed seats (aisles, pillars) and
 * accessible seats.
 */
export const seatedSectionSchema = z.object({
  ...sectionBase,
  kind: z.literal('seated'),
  rows: z.number().int().min(1).max(LIMITS.rows),
  seatsPerRow: z.number().int().min(1).max(LIMITS.seatsPerRow),
  /** 'alpha' labels rows A, B, ... Z, AA, AB; 'numeric' labels them 1, 2, 3. */
  rowLabels: z.enum(['alpha', 'numeric']).default('alpha'),
  /** 1-based index of the first row label (2 with 'alpha' starts at row B). */
  firstRow: z.number().int().min(1).max(999).default(1),
  firstSeat: z.number().int().min(0).max(9000).default(1),
  /** Direction seat numbers increase in, as seen from the stage-facing view. */
  seatOrder: z.enum(['ltr', 'rtl']).default('ltr'),
  removedSeats: z.array(seatKeySchema).max(LIMITS.seats).default([]),
  accessibleSeats: z.array(seatKeySchema).max(LIMITS.seats).default([]),
});

/** General admission: a standing area with a capacity and no assigned seats. */
export const gaSectionSchema = z.object({
  ...sectionBase,
  kind: z.literal('ga'),
  width: size,
  height: size,
  capacity: z.number().int().min(1).max(LIMITS.gaCapacity),
});

export const sectionSchema = z.discriminatedUnion('kind', [seatedSectionSchema, gaSectionSchema]);

export const stageSchema = z.object({
  x: coord,
  y: coord,
  width: size,
  height: size,
  label: singleLine(1, 30).default('Stage'),
});

/** Structural schema only. `seatMapSchema` adds the layout rules. */
export const seatMapShape = z.object({
  schemaVersion: z.literal(1).default(1),
  width: z.number().int().min(LIMITS.canvas.min).max(LIMITS.canvas.max),
  height: z.number().int().min(LIMITS.canvas.min).max(LIMITS.canvas.max),
  stage: stageSchema.nullable().default(null),
  sections: z.array(sectionSchema).max(LIMITS.sections),
});

export type SeatedSection = z.infer<typeof seatedSectionSchema>;
export type GaSection = z.infer<typeof gaSectionSchema>;
export type Section = z.infer<typeof sectionSchema>;
export type Stage = z.infer<typeof stageSchema>;
export type SeatMap = z.infer<typeof seatMapShape>;
/** Input form: defaults not yet applied. */
export type SeatMapInput = z.input<typeof seatMapShape>;

export function emptySeatMap(): SeatMap {
  return {
    schemaVersion: 1,
    width: 1000,
    height: 700,
    stage: { x: 350, y: 20, width: 300, height: 60, label: 'Stage' },
    sections: [],
  };
}
