import { Schema, Types, model } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

/**
 * A ticket on its way to someone else. The sender names an email address;
 * the recipient gets a one-time link (only its hash is stored) and claims the
 * ticket from an account with that verified address. Claiming re-issues the
 * ticket (new QR code and manual code), so the sender's copy stops working.
 */
export const TRANSFER_STATUSES = ['pending', 'claimed', 'cancelled'] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export interface TicketTransfer {
  orgId: Types.ObjectId;
  ticketId: Types.ObjectId;
  eventId: Types.ObjectId;
  fromUserId: Types.ObjectId;
  /** Lower-cased. Only an account with this verified address can claim. */
  toEmail: string;
  tokenHash: string;
  status: TransferStatus;
  /** A week, or the event's start if sooner. Past it, a pending transfer is expired. */
  expiresAt: Date;
  claimedBy: Types.ObjectId | null;
  claimedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const transferSchema = new Schema<TicketTransfer>(
  {
    ticketId: { type: Schema.Types.ObjectId, ref: 'Ticket', required: true },
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    fromUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    toEmail: { type: String, required: true, lowercase: true, trim: true },
    tokenHash: { type: String, required: true, unique: true },
    status: { type: String, enum: TRANSFER_STATUSES, required: true, default: 'pending' },
    expiresAt: { type: Date, required: true },
    claimedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    claimedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true },
);
transferSchema.plugin(tenantScoped);
// At most one live transfer per ticket.
transferSchema.index(
  { ticketId: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } },
);

export const TransferModel = model<TicketTransfer>('TicketTransfer', transferSchema);
