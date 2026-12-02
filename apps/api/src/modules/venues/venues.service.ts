import { emptySeatMap, seatMapCapacity, type SeatMap } from '@gatepass/seatmap';
import { ConflictError, NotFoundError } from '../../lib/errors.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { EventModel } from '../events/event.model.js';
import { VenueModel, toVenue, toVenueSummary, type Address } from './venue.model.js';

const DUPLICATE_NAME = 'Another venue in this organization already has that name';

export class VenuesService {
  async list(orgId: string) {
    const venues = await VenueModel.find({ orgId })
      // Only the section count is needed from the seat map.
      .select({
        'seatMap.sections.id': 1,
        name: 1,
        address: 1,
        timezone: 1,
        capacity: 1,
        updatedAt: 1,
      })
      .sort({ name: 1 })
      .collation({ locale: 'en', strength: 2 })
      .lean();
    return venues.map(toVenueSummary);
  }

  async get(orgId: string, venueId: string) {
    const venue = await VenueModel.findOne({ orgId, _id: venueId }).lean();
    if (!venue) throw new NotFoundError('Venue not found');
    return toVenue(venue);
  }

  async create(
    orgId: string,
    userId: string,
    input: { name: string; address: Address; timezone: string; seatMap?: SeatMap },
  ) {
    const seatMap = input.seatMap ?? emptySeatMap();
    try {
      const venue = await VenueModel.create({
        orgId,
        name: input.name,
        address: input.address,
        timezone: input.timezone,
        seatMap,
        capacity: seatMapCapacity(seatMap),
        createdBy: userId,
      });
      return toVenue(venue.toObject());
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new ConflictError(DUPLICATE_NAME);
      throw err;
    }
  }

  async update(
    orgId: string,
    venueId: string,
    input: { name?: string; address?: Address; timezone?: string },
  ) {
    try {
      const venue = await VenueModel.findOneAndUpdate(
        { orgId, _id: venueId },
        { $set: input },
        { returnDocument: 'after' },
      ).lean();
      if (!venue) throw new NotFoundError('Venue not found');
      return toVenue(venue);
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new ConflictError(DUPLICATE_NAME);
      throw err;
    }
  }

  /**
   * Replaces the seat map only if nobody else saved since the client loaded
   * it, so two people editing at once cannot silently overwrite each other.
   */
  async saveSeatMap(orgId: string, venueId: string, seatMap: SeatMap, expectedVersion: number) {
    const venue = await VenueModel.findOneAndUpdate(
      { orgId, _id: venueId, seatMapVersion: expectedVersion },
      { $set: { seatMap, capacity: seatMapCapacity(seatMap) }, $inc: { seatMapVersion: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (venue) return toVenue(venue);

    const current = await VenueModel.findOne({ orgId, _id: venueId })
      .select({ seatMapVersion: 1 })
      .lean();
    if (!current) throw new NotFoundError('Venue not found');
    throw new ConflictError(
      'This seat map was changed by someone else. Reload to see their changes.',
      {
        currentVersion: current.seatMapVersion,
      },
    );
  }

  async remove(orgId: string, venueId: string) {
    if (await EventModel.exists({ orgId, venueId })) {
      throw new ConflictError(
        'This venue has events. Delete or move them before deleting the venue.',
      );
    }
    const result = await VenueModel.deleteOne({ orgId, _id: venueId });
    if (result.deletedCount === 0) throw new NotFoundError('Venue not found');
  }
}
