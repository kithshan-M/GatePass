import { randomInt } from 'node:crypto';
import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

/**
 * One admission. A seat is one ticket; each standing place is its own ticket.
 *   valid  can be used at the door
 *   void   no longer admits (refunds and cancellations, Phase 8)
 * `checkedInAt`/`checkedInBy` are set by the door scanner (check-in module).
 */
export const TICKET_STATUSES = ['valid', 'void'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface Ticket {
  orgId: Types.ObjectId;
  eventId: Types.ObjectId;
  orderId: Types.ObjectId;
  /** Who holds the ticket: the buyer, or whoever it was transferred to. */
  userId: Types.ObjectId;
  /** Which part of the order this is, e.g. "seat:front/A-1" or "standing:pit:2". Unique per order. */
  lineKey: string;
  /** Short code for typing in at the door, e.g. "T-7KQ2M9XD3P". */
  code: string;
  kind: 'seat' | 'standing';
  seatId: string | null;
  sectionId: string;
  section: string;
  row: string | null;
  number: number | null;
  tierName: string | null;
  price: number;
  currency: string;
  holderName: string;
  orderReference: string;
  event: { title: string; startsAt: Date; endsAt: Date; venue: string; timezone: string };
  status: TicketStatus;
  checkedInAt: Date | null;
  /** The staff member who admitted the ticket. */
  checkedInBy: Types.ObjectId | null;
  /**
   * Bumped whenever the ticket is re-issued (a transfer), so earlier QR codes
   * stop working. Missing on tickets from before it existed: that means 0.
   */
  qrVersion?: number;
  /** For offline check-ins: the device's id for the scan that admitted it (exact retry detection). */
  checkInClientId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const ticketSchema = new Schema<Ticket>(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    orderId: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    lineKey: { type: String, required: true },
    code: { type: String, required: true, unique: true },
    kind: { type: String, enum: ['seat', 'standing'], required: true },
    seatId: { type: String, default: null },
    sectionId: { type: String, required: true },
    section: { type: String, required: true },
    row: { type: String, default: null },
    number: { type: Number, default: null },
    tierName: { type: String, default: null },
    price: { type: Number, required: true },
    currency: { type: String, required: true },
    holderName: { type: String, required: true },
    orderReference: { type: String, required: true },
    event: {
      title: { type: String, required: true },
      startsAt: { type: Date, required: true },
      endsAt: { type: Date, required: true },
      venue: { type: String, required: true },
      timezone: { type: String, required: true },
    },
    status: { type: String, enum: TICKET_STATUSES, required: true, default: 'valid' },
    checkedInAt: { type: Date, default: null },
    checkedInBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    qrVersion: { type: Number, default: 0, min: 0 },
    checkInClientId: { type: String, default: null },
  },
  { timestamps: true },
);
ticketSchema.plugin(tenantScoped);
// Issuing is idempotent: a retried job can't create a second ticket for the same line.
ticketSchema.index({ orderId: 1, lineKey: 1 }, { unique: true });
ticketSchema.index({ userId: 1, 'event.startsAt': 1 });
// Door counts: valid tickets for an event, and how many are checked in.
ticketSchema.index({ orgId: 1, eventId: 1, status: 1, checkedInAt: 1 });
// Manual entry at the door looks tickets up by code within the organization.
ticketSchema.index({ orgId: 1, code: 1 });

export type TicketDocument = HydratedDocument<Ticket>;
export const TicketModel = model<Ticket>('Ticket', ticketSchema);

// No 0/O or 1/I, so codes can be read out and typed reliably.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function newTicketCode(): string {
  let code = '';
  for (let i = 0; i < 10; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `T-${code}`;
}

export function seatLabel(t: Pick<Ticket, 'kind' | 'section' | 'row' | 'number'>): string {
  return t.kind === 'seat'
    ? `${t.section} · Row ${t.row}, Seat ${t.number}`
    : `${t.section} · Standing`;
}

export function toTicket(t: Ticket & { _id: Types.ObjectId }, qr: string) {
  return {
    id: t._id.toString(),
    code: t.code,
    qr,
    status: t.status,
    checkedInAt: t.checkedInAt,
    kind: t.kind,
    seatId: t.seatId,
    section: t.section,
    row: t.row,
    number: t.number,
    label: seatLabel(t),
    tierName: t.tierName,
    price: t.price,
    currency: t.currency,
    holderName: t.holderName,
    orderId: t.orderId.toString(),
    orderReference: t.orderReference,
    eventId: t.eventId.toString(),
    event: t.event,
    /** Re-issued to its holder by a transfer: the order belongs to someone else. */
    transferred: (t.qrVersion ?? 0) > 0,
  };
}
