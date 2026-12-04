import type { Types } from 'mongoose';
import { ConflictError, NotFoundError, validationFailed, type Issue } from '../../lib/errors.js';
import { VenueModel } from '../venues/venue.model.js';
import { EventModel, toEventSummary, toOrgEvent, withCapacity, type Event } from './event.model.js';
import type { UpdateEventInput } from './events.schemas.js';
import {
  publishIssues,
  pruneTiers,
  tierIssues,
  timingIssues,
  type Category,
  type EventStatus,
  type Tier,
} from './lifecycle.js';

export interface CreateEventInput {
  venueId: string;
  title: string;
  description: string;
  category: Category;
  startsAt: Date;
  endsAt: Date;
  salesStartAt?: Date | null;
  salesEndAt?: Date | null;
  currency: string;
  maxTicketsPerOrder: number;
  tiers: Tier[];
}

/** Fields that are frozen once tickets can be sold. */
const LOCKED_AFTER_PUBLISH = ['tiers', 'currency', 'bookingFee', 'tax'] as const;

const CHANGED_WHILE_EDITING =
  'This event was changed by someone else while you were editing. Reload and try again.';

export class EventsService {
  constructor(
    private readonly hooks: {
      /** Runs after an event is cancelled; refunds buyers (queued as a job). */
      onCancelled?: (orgId: string, eventId: string) => Promise<void>;
      /** Why the organization can't take payments yet, or null (see PayoutsService). */
      payoutsNotReady?: (orgId: string, currency: string) => Promise<string | null>;
    } = {},
  ) {}

  /** Paid events need somewhere to send the money before they can be published. */
  private async payoutIssues(orgId: string, event: Pick<Event, 'status' | 'tiers' | 'currency'>) {
    if (event.status !== 'draft' || !event.tiers.some((t) => t.price > 0)) return [];
    const reason = await this.hooks.payoutsNotReady?.(orgId, event.currency);
    return reason ? [reason] : [];
  }

  async list(orgId: string, filter: { status?: EventStatus }) {
    const events = await EventModel.find({
      orgId,
      ...(filter.status ? { status: filter.status } : {}),
    })
      .select({ seatMap: 0, description: 0 })
      .sort({ startsAt: 1 })
      .lean();
    const now = new Date();
    return events.map((e) => toEventSummary(e, now));
  }

  async get(orgId: string, eventId: string) {
    const event = await this.load(orgId, eventId);
    const venue = await VenueModel.findOne({ orgId, _id: event.venueId })
      .select({ seatMapVersion: 1 })
      .lean();
    const shown = toOrgEvent(event);
    return {
      ...shown,
      publishIssues: [...shown.publishIssues, ...(await this.payoutIssues(orgId, event))],
      // Drafts can pull in venue seat map changes; show when there are some.
      venueSeatMapChanged:
        event.status === 'draft' &&
        venue !== null &&
        venue.seatMapVersion !== event.venueSeatMapVersion,
    };
  }

  async create(orgId: string, userId: string, input: CreateEventInput) {
    const venue = await VenueModel.findOne({ orgId, _id: input.venueId }).lean();
    if (!venue) {
      throw validationFailed([{ path: 'venueId', message: 'no such venue in this organization' }]);
    }
    const issues = [...timingIssues(input), ...tierIssues(input.tiers, venue.seatMap)];
    if (issues.length > 0) throw validationFailed(issues);

    const event = await EventModel.create({
      ...input,
      orgId,
      venueId: venue._id,
      venue: {
        name: venue.name,
        city: venue.address.city,
        cityKey: venue.address.city.toLowerCase(),
        country: venue.address.country,
        timezone: venue.timezone,
      },
      ...withCapacity(venue.seatMap),
      venueSeatMapVersion: venue.seatMapVersion,
      createdBy: userId,
    });
    return toOrgEvent(event.toObject());
  }

  async update(orgId: string, eventId: string, input: UpdateEventInput) {
    const event = await this.load(orgId, eventId);
    if (event.status === 'cancelled') throw new ConflictError('Cancelled events cannot be edited');

    if (event.status === 'published') {
      const locked = LOCKED_AFTER_PUBLISH.filter((field) => input[field] !== undefined);
      if (locked.length > 0) {
        throw new ConflictError(
          `Prices, fees, tax and currency cannot change after publishing (${locked.join(', ')})`,
          { fields: locked },
        );
      }
    }

    const merged = { ...event, ...input };
    const issues: Issue[] = [...timingIssues(merged)];
    if (input.tiers) issues.push(...tierIssues(input.tiers, event.seatMap));
    if (
      event.status === 'published' &&
      input.startsAt &&
      input.startsAt.getTime() !== event.startsAt.getTime() &&
      input.startsAt <= new Date()
    ) {
      issues.push({ path: 'startsAt', message: 'a published event cannot be moved into the past' });
    }
    if (issues.length > 0) throw validationFailed(issues);

    // Conditional on the status we validated against, so a concurrent publish
    // can't let a tier change slip through.
    const updated = await EventModel.findOneAndUpdate(
      { orgId, _id: eventId, status: event.status },
      { $set: input },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw new ConflictError(CHANGED_WHILE_EDITING);
    return toOrgEvent(updated);
  }

  /**
   * Re-copies the venue's current seat map into a draft. Tier assignments for
   * sections that no longer exist are dropped and reported.
   */
  async syncSeatMap(orgId: string, eventId: string) {
    const event = await this.load(orgId, eventId);
    if (event.status !== 'draft') {
      throw new ConflictError('The seat map is frozen once an event is published');
    }
    const venue = await VenueModel.findOne({ orgId, _id: event.venueId }).lean();
    if (!venue) throw new NotFoundError('Venue not found');

    const { tiers, removed } = pruneTiers(event.tiers, venue.seatMap);
    const updated = await EventModel.findOneAndUpdate(
      { orgId, _id: eventId, status: 'draft' },
      {
        $set: {
          ...withCapacity(venue.seatMap),
          venueSeatMapVersion: venue.seatMapVersion,
          tiers,
          'venue.name': venue.name,
          'venue.city': venue.address.city,
          'venue.cityKey': venue.address.city.toLowerCase(),
          'venue.country': venue.address.country,
          'venue.timezone': venue.timezone,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw new ConflictError(CHANGED_WHILE_EDITING);
    return { event: toOrgEvent(updated), removedSectionIds: [...new Set(removed)] };
  }

  async publish(orgId: string, eventId: string) {
    const event = await this.load(orgId, eventId);
    if (event.status !== 'draft') throw new ConflictError(`This event is already ${event.status}`);

    const now = new Date();
    const issues = [...publishIssues(event, now), ...(await this.payoutIssues(orgId, event))];
    if (issues.length > 0) {
      throw validationFailed(
        issues.map((message) => ({ path: '', message })),
        'This event is not ready to publish',
      );
    }

    const updated = await EventModel.findOneAndUpdate(
      { orgId, _id: eventId, status: 'draft', updatedAt: event.updatedAt },
      { $set: { status: 'published', publishedAt: now } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw new ConflictError(CHANGED_WHILE_EDITING);
    return toOrgEvent(updated);
  }

  /** Refunds for sold tickets arrive with payments (Phase 5). */
  async cancel(orgId: string, eventId: string, reason: string) {
    const event = await this.load(orgId, eventId);
    if (event.status === 'draft') {
      throw new ConflictError('Drafts are not public; delete the draft instead of cancelling it');
    }
    if (event.status === 'cancelled') throw new ConflictError('This event is already cancelled');

    const updated = await EventModel.findOneAndUpdate(
      { orgId, _id: eventId, status: 'published' },
      { $set: { status: 'cancelled', cancelledAt: new Date(), cancelReason: reason } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) throw new ConflictError(CHANGED_WHILE_EDITING);
    // The event is cancelled either way; if queuing fails, the job can be re-queued later.
    await this.hooks.onCancelled?.(orgId, eventId);
    return toOrgEvent(updated);
  }

  async remove(orgId: string, eventId: string) {
    const result = await EventModel.deleteOne({ orgId, _id: eventId, status: 'draft' });
    if (result.deletedCount > 0) return;
    await this.load(orgId, eventId); // 404 if it doesn't exist
    throw new ConflictError('Only drafts can be deleted. Cancel a published event instead.');
  }

  private async load(orgId: string, eventId: string): Promise<Event & { _id: Types.ObjectId }> {
    const event = await EventModel.findOne({ orgId, _id: eventId }).lean();
    if (!event) throw new NotFoundError('Event not found');
    return event;
  }
}
