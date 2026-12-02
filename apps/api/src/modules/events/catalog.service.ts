import type { QueryFilter } from 'mongoose';
import { NotFoundError } from '../../lib/errors.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import { EventModel, toEventSummary, toPublicEvent, type Event } from './event.model.js';
import type { CatalogQuery } from './events.schemas.js';

/** Makes user input match literally inside a regular expression. */
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The public, cross-tenant view of events. Every query here opts out of the
 * tenant guard explicitly and filters to published events only.
 */
export class CatalogService {
  async list(query: CatalogQuery, now = new Date()) {
    const filter: QueryFilter<Event> = { status: 'published', endsAt: { $gt: now } };
    if (query.category) filter.category = query.category;
    if (query.city) filter['venue.cityKey'] = query.city.toLowerCase();
    if (query.from || query.to) {
      filter.startsAt = {
        ...(query.from ? { $gte: query.from } : {}),
        ...(query.to ? { $lte: query.to } : {}),
      };
    }

    let page = await this.page(
      query.q ? { ...filter, $text: { $search: query.q } } : filter,
      query,
    );
    if (query.q && page.total === 0) {
      // The text index matches whole words ("jazz", "jazzy" via stemming) but
      // not word beginnings ("jaz"). Fall back to words starting with the query.
      // A word start: beginning of text, or right after a non-letter/digit.
      const startsWord = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegex(query.q)}`, 'iu');
      page = await this.page(
        {
          ...filter,
          $or: [{ title: startsWord }, { 'venue.name': startsWord }, { 'venue.city': startsWord }],
        },
        query,
      );
    }
    const { events, total } = page;

    const orgs = await this.organizers(events.map((e) => e.orgId.toString()));
    return {
      events: events.map((e) => ({
        ...toEventSummary(e, now),
        organizer: orgs.get(e.orgId.toString()) ?? null,
      })),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  private async page(filter: QueryFilter<Event>, query: Pick<CatalogQuery, 'page' | 'limit'>) {
    const skip = (query.page - 1) * query.limit;
    const [events, total] = await Promise.all([
      EventModel.find(filter)
        .setOptions({ crossTenant: true })
        .select({ seatMap: 0, description: 0 })
        .sort({ startsAt: 1, _id: 1 })
        .skip(skip)
        .limit(query.limit)
        .lean(),
      EventModel.countDocuments(filter).setOptions({ crossTenant: true }),
    ]);
    return { events, total };
  }

  /** Published and cancelled events are public (cancelled ones show a notice). Drafts are not. */
  async get(eventId: string, now = new Date()) {
    const event = await EventModel.findOne({
      _id: eventId,
      status: { $in: ['published', 'cancelled'] },
    })
      .setOptions({ crossTenant: true })
      .lean();
    if (!event) throw new NotFoundError('Event not found');
    const orgs = await this.organizers([event.orgId.toString()]);
    return toPublicEvent(event, orgs.get(event.orgId.toString()) ?? { name: '', slug: '' }, now);
  }

  private async organizers(ids: string[]) {
    const orgs = await OrganizationModel.find({ _id: { $in: [...new Set(ids)] } })
      .select({ name: 1, slug: 1 })
      .lean();
    return new Map(orgs.map((o) => [o._id.toString(), { name: o.name, slug: o.slug }]));
  }
}
