import { Schema, Types, model } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

/**
 * Who did what in an organization, for the things that move money or
 * change who can act: refunds, event cancellations, membership and role
 * changes, and security settings.
 *
 * Append-only: nothing in the API updates or deletes an entry. People are
 * stored by id only, and names are looked up when the log is read, so
 * deleting an account removes the name from every entry too.
 */
export const AUDIT_ACTIONS = [
  'order.refunded',
  'event.cancelled',
  'member.added',
  'member.role_changed',
  'member.removed',
  'member.left',
  'org.renamed',
  'org.two_factor_required',
  'org.two_factor_optional',
  'payout.bank_account_changed',
  'payout.recorded',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_TARGETS = ['order', 'event', 'user', 'org'] as const;
export type AuditTargetType = (typeof AUDIT_TARGETS)[number];

export interface AuditEntry {
  orgId: Types.ObjectId;
  action: AuditAction;
  actorId: Types.ObjectId;
  target: { type: AuditTargetType; id: string; label: string | null };
  /** What changed: amounts, roles before and after, reasons. Never personal data. */
  details: Record<string, unknown>;
  /** The client address the request came from. */
  ip: string | null;
  createdAt: Date;
}

const auditSchema = new Schema<AuditEntry>(
  {
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    target: {
      type: { type: String, enum: AUDIT_TARGETS, required: true },
      id: { type: String, required: true },
      label: { type: String, default: null },
    },
    details: { type: Schema.Types.Mixed, default: {} },
    ip: { type: String, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, minimize: false },
);
auditSchema.plugin(tenantScoped);
// Newest first, optionally one kind of action.
auditSchema.index({ orgId: 1, _id: -1 });
auditSchema.index({ orgId: 1, action: 1, _id: -1 });

export const AuditModel = model<AuditEntry>('AuditEntry', auditSchema);
