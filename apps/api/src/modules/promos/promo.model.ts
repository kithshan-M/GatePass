import { Schema, Types, model } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

/**
 * A discount code an organization hands out ("EARLY10"). Buyers enter it
 * before checkout; it applies to ticket prices only (not fees or tax).
 *
 * `usedCount` counts orders holding a use: taken atomically at checkout
 * (never past `maxUses`) and given back when an order expires, is cancelled
 * or fails. Paid orders keep their use, even if refunded later.
 */
export interface PromoCode {
  orgId: Types.ObjectId;
  /** Upper-case, unique within the organization. */
  code: string;
  description: string;
  kind: 'percent' | 'amount';
  /** For percent codes: basis points, 1000 = 10%. */
  percentBps: number | null;
  /** For amount codes: minor units, in `currency`. */
  amount: number | null;
  currency: string | null;
  /** Events it works for; empty means every event of the organization. */
  eventIds: Types.ObjectId[];
  maxUses: number | null;
  usedCount: number;
  startsAt: Date | null;
  endsAt: Date | null;
  active: boolean;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const promoSchema = new Schema<PromoCode>(
  {
    code: { type: String, required: true, uppercase: true, trim: true, maxlength: 30 },
    description: { type: String, default: '', maxlength: 200 },
    kind: { type: String, enum: ['percent', 'amount'], required: true },
    percentBps: { type: Number, default: null, min: 1, max: 10_000 },
    amount: { type: Number, default: null, min: 1 },
    currency: { type: String, default: null, uppercase: true },
    eventIds: { type: [Schema.Types.ObjectId], default: [] },
    maxUses: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    active: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true },
);
promoSchema.plugin(tenantScoped);
promoSchema.index({ orgId: 1, code: 1 }, { unique: true });

export const PromoCodeModel = model<PromoCode>('PromoCode', promoSchema);

type StoredPromo = PromoCode & { _id: Types.ObjectId };

export function toPromo(p: StoredPromo) {
  return {
    id: p._id.toString(),
    code: p.code,
    description: p.description,
    kind: p.kind,
    percentBps: p.percentBps,
    amount: p.amount,
    currency: p.currency,
    eventIds: p.eventIds.map(String),
    maxUses: p.maxUses,
    usedCount: p.usedCount,
    startsAt: p.startsAt,
    endsAt: p.endsAt,
    active: p.active,
    createdAt: p.createdAt,
  };
}
