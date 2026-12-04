import { Schema, Types, model } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

export const SCAN_RESULTS = [
  'admitted',
  'already_checked_in',
  'void',
  'wrong_event',
  'not_found',
  'invalid',
  'undone',
] as const;
export type ScanResult = (typeof SCAN_RESULTS)[number];

/**
 * Every scan at the door, successful or not. Settles disputes ("I was let in
 * an hour ago!") and feeds the organizer's attendance reports.
 */
export interface Scan {
  orgId: Types.ObjectId;
  eventId: Types.ObjectId;
  ticketId: Types.ObjectId | null;
  result: ScanResult;
  method: 'qr' | 'code' | 'undo' | 'offline';
  /** What a person typed, for manual entries. Never the full QR payload. */
  input: string | null;
  by: Types.ObjectId;
  /** Offline scans: the scanning device's id for this scan, so a re-sent batch counts once. */
  clientId?: string | null;
  /** Offline scans: when it happened at the door (createdAt is when it synced). */
  scannedAt?: Date | null;
  /** Offline scans: whether the device let the person in. */
  deviceAdmitted?: boolean | null;
  /** Offline scans: the device admitted someone the server wouldn't have (already used, void). */
  conflict?: boolean;
  createdAt: Date;
}

const scanSchema = new Schema<Scan>(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    ticketId: { type: Schema.Types.ObjectId, ref: 'Ticket', default: null },
    result: { type: String, enum: SCAN_RESULTS, required: true },
    method: { type: String, enum: ['qr', 'code', 'undo', 'offline'], required: true },
    input: { type: String, default: null, maxlength: 40 },
    by: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    clientId: { type: String, default: null, maxlength: 64 },
    scannedAt: { type: Date, default: null },
    deviceAdmitted: { type: Boolean, default: null },
    conflict: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
scanSchema.plugin(tenantScoped);
scanSchema.index({ orgId: 1, eventId: 1, createdAt: -1 });
scanSchema.index(
  { orgId: 1, clientId: 1 },
  { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } },
);

export const ScanModel = model<Scan>('Scan', scanSchema);
