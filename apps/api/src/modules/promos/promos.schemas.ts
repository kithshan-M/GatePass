import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { isValidCurrency } from '../events/events.schemas.js';

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

const editable = {
  description: z.string().trim().max(200),
  /** Empty: every event of the organization. */
  eventIds: z.array(objectId).max(100),
  maxUses: z.number().int().min(1).max(1_000_000).nullable(),
  startsAt: instant.nullable(),
  endsAt: instant.nullable(),
  active: z.boolean(),
};

const window = (v: { startsAt?: Date | null; endsAt?: Date | null }) =>
  !v.startsAt || !v.endsAt || v.startsAt < v.endsAt;

export const createPromoSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,30}$/, 'use 3-30 letters, digits, - or _')
      .transform((c) => c.toUpperCase()),
    description: editable.description.default(''),
    kind: z.enum(['percent', 'amount']),
    /** Basis points: 1000 = 10%. */
    percentBps: z.number().int().min(1).max(10_000).nullable().default(null),
    /** Minor units of `currency`. */
    amount: z.number().int().min(1).max(100_000_000).nullable().default(null),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .refine(isValidCurrency, 'use a three-letter currency code, e.g. LKR')
      .nullable()
      .default(null),
    eventIds: editable.eventIds.default([]),
    maxUses: editable.maxUses.default(null),
    startsAt: editable.startsAt.default(null),
    endsAt: editable.endsAt.default(null),
    active: editable.active.default(true),
  })
  .superRefine((v, ctx) => {
    if (v.kind === 'percent') {
      if (v.percentBps === null)
        ctx.addIssue({ code: 'custom', path: ['percentBps'], message: 'is required' });
      if (v.amount !== null || v.currency !== null)
        ctx.addIssue({ code: 'custom', path: ['amount'], message: 'is only for amount codes' });
    } else {
      if (v.amount === null)
        ctx.addIssue({ code: 'custom', path: ['amount'], message: 'is required' });
      if (v.currency === null)
        ctx.addIssue({ code: 'custom', path: ['currency'], message: 'is required' });
      if (v.percentBps !== null)
        ctx.addIssue({
          code: 'custom',
          path: ['percentBps'],
          message: 'is only for percent codes',
        });
    }
    if (!window(v))
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'must be after the start' });
  });

/** The code, kind and value are fixed once created; everything else can change. */
export const updatePromoSchema = z
  .object(editable)
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'provide at least one field')
  .refine(window, { path: ['endsAt'], message: 'must be after the start' });

export type CreatePromoInput = z.infer<typeof createPromoSchema>;
export type UpdatePromoInput = z.infer<typeof updatePromoSchema>;

export const promoParams = z.object({ orgId: objectId, promoId: objectId });
