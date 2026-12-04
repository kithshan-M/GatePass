import { Schema, Types, model } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

/**
 * A bank transfer from GatePass to an organizer, recorded by a platform
 * admin after making it (when GatePass collects payments, as with PayHere).
 * Each one lowers the organizer's balance. Never edited or deleted: a
 * mistake is corrected by recording the difference.
 */
export interface OrgPayout {
  orgId: Types.ObjectId;
  currency: string;
  /** Minor units. */
  amount: number;
  /** The bank's reference for the transfer, so both sides can match it. */
  reference: string;
  paidAt: Date;
  note: string | null;
  recordedBy: Types.ObjectId;
  createdAt: Date;
}

const orgPayoutSchema = new Schema<OrgPayout>(
  {
    currency: { type: String, required: true },
    amount: { type: Number, required: true, min: 1 },
    reference: { type: String, required: true, maxlength: 100 },
    paidAt: { type: Date, required: true },
    note: { type: String, default: null, maxlength: 500 },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
orgPayoutSchema.plugin(tenantScoped);
orgPayoutSchema.index({ orgId: 1, paidAt: -1 });

export const OrgPayoutModel = model<OrgPayout>('OrgPayout', orgPayoutSchema);
