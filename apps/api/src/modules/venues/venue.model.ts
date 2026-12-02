import type { CapacitySummary, SeatMap } from '@gatepass/seatmap';
import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode?: string;
  /** ISO 3166-1 alpha-2, e.g. "LK". */
  country: string;
}

export interface Venue {
  orgId: Types.ObjectId;
  name: string;
  address: Address;
  /** IANA time zone, e.g. "Asia/Colombo". Event times are shown in it. */
  timezone: string;
  /** Validated with `seatMapSchema` from @gatepass/seatmap before every write. */
  seatMap: SeatMap;
  /** Incremented on every seat map save; used for optimistic concurrency. */
  seatMapVersion: number;
  /** Derived from the seat map so lists don't need to load it. */
  capacity: CapacitySummary;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const addressSchema = new Schema<Address>(
  {
    line1: { type: String, required: true, trim: true },
    line2: { type: String, trim: true },
    city: { type: String, required: true, trim: true },
    region: { type: String, trim: true },
    postalCode: { type: String, trim: true },
    country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
  },
  { _id: false },
);

const venueSchema = new Schema<Venue>(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    address: { type: addressSchema, required: true },
    timezone: { type: String, required: true },
    seatMap: { type: Schema.Types.Mixed, required: true },
    seatMapVersion: { type: Number, required: true, default: 1 },
    capacity: {
      seated: { type: Number, required: true, default: 0 },
      standing: { type: Number, required: true, default: 0 },
      total: { type: Number, required: true, default: 0 },
    },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);
venueSchema.plugin(tenantScoped);
// Venue names are unique within an org, ignoring case.
venueSchema.index(
  { orgId: 1, name: 1 },
  { unique: true, collation: { locale: 'en', strength: 2 } },
);

export type VenueDocument = HydratedDocument<Venue>;
export const VenueModel = model<Venue>('Venue', venueSchema);

export function toVenueSummary(venue: Venue & { _id: Types.ObjectId }) {
  return {
    id: venue._id.toString(),
    name: venue.name,
    city: venue.address.city,
    country: venue.address.country,
    timezone: venue.timezone,
    capacity: venue.capacity,
    sectionCount: venue.seatMap?.sections?.length ?? 0,
    updatedAt: venue.updatedAt,
  };
}

export function toVenue(venue: Venue & { _id: Types.ObjectId }) {
  return {
    id: venue._id.toString(),
    name: venue.name,
    address: venue.address,
    timezone: venue.timezone,
    seatMap: venue.seatMap,
    seatMapVersion: venue.seatMapVersion,
    capacity: venue.capacity,
    createdAt: venue.createdAt,
    updatedAt: venue.updatedAt,
  };
}
