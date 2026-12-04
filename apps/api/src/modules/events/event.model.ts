import { seatMapCapacity, type CapacitySummary, type SeatMap } from '@gatepass/seatmap';
import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';
import type { TaxSettings } from '../orders/pricing.js';
import {
  CATEGORIES,
  EVENT_STATUSES,
  currentPrice,
  eventPhase,
  priceRange,
  publishIssues,
  tierCapacity,
  type Category,
  type EventStatus,
  type Tier,
} from './lifecycle.js';

/** Venue details copied onto the event, so lists and the public catalog need no join. */
export interface VenueInfo {
  name: string;
  city: string;
  /** Lower-cased city for case-insensitive filtering. */
  cityKey: string;
  country: string;
  timezone: string;
}

export interface Event {
  orgId: Types.ObjectId;
  venueId: Types.ObjectId;
  venue: VenueInfo;
  title: string;
  description: string;
  category: Category;
  startsAt: Date;
  endsAt: Date;
  salesStartAt: Date | null;
  salesEndAt: Date | null;
  /** ISO 4217, e.g. "LKR". Tier prices are in its minor unit. */
  currency: string;
  maxTicketsPerOrder: number;
  /** Added to each paid ticket at checkout, in minor units. Goes to the organizer. */
  bookingFee: number;
  /** Sales tax shown at checkout; added to the total unless prices include it. */
  tax: TaxSettings | null;
  /**
   * This event's own copy of the venue seat map. Drafts can re-copy it from the
   * venue; once published it is frozen so venue edits can't change what's sold.
   */
  seatMap: SeatMap;
  /** The venue's seatMapVersion when it was copied, to show "venue changed since". */
  venueSeatMapVersion: number;
  capacity: CapacitySummary;
  tiers: Tier[];
  status: EventStatus;
  publishedAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const tierSchema = new Schema<Tier>(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    description: { type: String },
    price: { type: Number, required: true, min: 0 },
    sectionIds: { type: [String], default: [] },
    earlyBird: {
      type: new Schema(
        { price: { type: Number, required: true, min: 0 }, endsAt: { type: Date, required: true } },
        { _id: false },
      ),
      default: null,
    },
  },
  { _id: false },
);

const eventSchema = new Schema<Event>(
  {
    venueId: { type: Schema.Types.ObjectId, ref: 'Venue', required: true, index: true },
    venue: {
      name: { type: String, required: true },
      city: { type: String, required: true },
      cityKey: { type: String, required: true },
      country: { type: String, required: true },
      timezone: { type: String, required: true },
    },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: '', maxlength: 5000 },
    category: { type: String, enum: CATEGORIES, required: true },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    salesStartAt: { type: Date, default: null },
    salesEndAt: { type: Date, default: null },
    currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
    maxTicketsPerOrder: { type: Number, required: true, default: 10 },
    bookingFee: { type: Number, default: 0, min: 0 },
    tax: {
      type: new Schema(
        {
          name: { type: String, required: true, maxlength: 30 },
          rateBps: { type: Number, required: true, min: 1, max: 5000 },
          inclusive: { type: Boolean, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    seatMap: { type: Schema.Types.Mixed, required: true },
    venueSeatMapVersion: { type: Number, required: true },
    capacity: {
      seated: { type: Number, required: true, default: 0 },
      standing: { type: Number, required: true, default: 0 },
      total: { type: Number, required: true, default: 0 },
    },
    tiers: { type: [tierSchema], default: [] },
    status: { type: String, enum: EVENT_STATUSES, required: true, default: 'draft' },
    publishedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: null, maxlength: 500 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);
eventSchema.plugin(tenantScoped);
// Organizer lists, newest-first by date.
eventSchema.index({ orgId: 1, startsAt: 1 });
// Public catalog: published events that haven't ended, in date order.
eventSchema.index({ status: 1, endsAt: 1, startsAt: 1 });
eventSchema.index({ status: 1, 'venue.cityKey': 1, startsAt: 1 });
eventSchema.index(
  { title: 'text', description: 'text', 'venue.name': 'text', 'venue.city': 'text' },
  {
    name: 'event_search',
    weights: { title: 10, 'venue.name': 3, 'venue.city': 3, description: 1 },
  },
);

export type EventDocument = HydratedDocument<Event>;
export const EventModel = model<Event>('Event', eventSchema);

type StoredEvent = Event & { _id: Types.ObjectId };

export function withCapacity(seatMap: SeatMap) {
  return { seatMap, capacity: seatMapCapacity(seatMap) };
}

function tiersOut(e: StoredEvent, now: Date) {
  return e.tiers.map((t) => ({
    id: t.id,
    name: t.name,
    ...(t.description ? { description: t.description } : {}),
    price: t.price,
    earlyBird: t.earlyBird ?? null,
    /** The early-bird price while it lasts, otherwise `price`. */
    currentPrice: currentPrice(t, now),
    sectionIds: t.sectionIds,
    capacity: tierCapacity(t, e.seatMap),
  }));
}

function common(e: StoredEvent, now: Date) {
  return {
    id: e._id.toString(),
    title: e.title,
    category: e.category,
    status: e.status,
    phase: eventPhase(e, now),
    venue: {
      name: e.venue.name,
      city: e.venue.city,
      country: e.venue.country,
      timezone: e.venue.timezone,
    },
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    currency: e.currency,
    capacity: e.capacity,
    priceRange: priceRange(e.tiers, now),
    bookingFee: e.bookingFee ?? 0,
    tax: e.tax ?? null,
  };
}

/** Lists: no seat map or description. */
export function toEventSummary(e: StoredEvent, now = new Date()) {
  return { ...common(e, now), tierCount: e.tiers.length };
}

/** Full event for organizers. */
export function toOrgEvent(e: StoredEvent, now = new Date()) {
  return {
    ...common(e, now),
    venueId: e.venueId.toString(),
    description: e.description,
    salesStartAt: e.salesStartAt,
    salesEndAt: e.salesEndAt,
    maxTicketsPerOrder: e.maxTicketsPerOrder,
    seatMap: e.seatMap,
    venueSeatMapVersion: e.venueSeatMapVersion,
    tiers: tiersOut(e, now),
    publishedAt: e.publishedAt,
    cancelledAt: e.cancelledAt,
    cancelReason: e.cancelReason,
    publishIssues: e.status === 'draft' ? publishIssues(e, now) : [],
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
  };
}

/** Full event for the public: no internal fields. */
export function toPublicEvent(
  e: StoredEvent,
  org: { name: string; slug: string },
  now = new Date(),
) {
  return {
    ...common(e, now),
    description: e.description,
    salesStartAt: e.salesStartAt ?? e.publishedAt,
    salesEndAt: e.salesEndAt ?? e.startsAt,
    maxTicketsPerOrder: e.maxTicketsPerOrder,
    seatMap: e.seatMap,
    tiers: tiersOut(e, now),
    cancelReason: e.status === 'cancelled' ? e.cancelReason : null,
    organizer: org,
  };
}
