import { expandSeatMap, type Seat, type Section } from '@gatepass/seatmap';
import type { Types } from 'mongoose';
import { AppError, NotFoundError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { EventModel, type Event } from '../events/event.model.js';
import { eventPhase, type EventPhase, type Tier, currentPrice } from '../events/lifecycle.js';
import type { HoldChanges, HoldResult, HoldStore, Snapshot } from './holdStore.js';

/** Pushed to everyone watching an event. `ga` is seats still available per standing section. */
export interface SeatChange {
  held: string[];
  released: string[];
  /** Seats bought at checkout. Present only when some were. */
  sold?: string[];
  ga: Record<string, number>;
}

export interface SeatBroadcaster {
  seatsChanged(eventId: string, change: SeatChange): void;
}

/** A published event, prepared for fast seat lookups. Seat maps are frozen once published. */
interface LoadedEvent {
  doc: Event & { _id: Types.ObjectId };
  seats: Map<string, Seat>;
  sections: Map<string, Section>;
  tierBySection: Map<string, Tier>;
}

export class HoldsService {
  private readonly cache = new Map<string, { event: LoadedEvent; loadedAt: number }>();

  constructor(
    private readonly store: HoldStore,
    private readonly broadcaster: SeatBroadcaster,
    private readonly options: { ttlSeconds: number; logger?: Logger; cacheMs?: number },
  ) {}

  /** Public seat state for an event: who holds what is never revealed, only that it's taken. */
  async seatState(eventId: string) {
    const event = await this.load(eventId);
    const snap = await this.store.snapshot(eventId);
    this.publish(eventId, event, snap.changes);
    return {
      held: snap.held,
      sold: snap.sold,
      ga: this.gaAvailability(event, snap),
    };
  }

  async myHold(eventId: string, userId: string) {
    const event = await this.load(eventId);
    const snap = await this.store.snapshot(eventId, userId);
    this.publish(eventId, event, snap.changes);
    return this.describe(event, snap.mine);
  }

  async holdSeats(eventId: string, userId: string, seatIds: string[]) {
    const event = await this.load(eventId);
    this.requireOnSale(event);
    const ids = [...new Set(seatIds)];
    const unknown = ids.filter((id) => !event.seats.has(id));
    if (unknown.length > 0) {
      throw validationFailed([
        { path: 'seatIds', message: `not seats in this event: ${unknown.join(', ')}` },
      ]);
    }
    const result = await this.store.holdSeats(
      eventId,
      userId,
      ids,
      this.ttlMs,
      event.doc.maxTicketsPerOrder,
    );
    this.publish(eventId, event, result);
    this.raiseIfFailed(event, result);
    return this.myHold(eventId, userId);
  }

  async releaseSeats(eventId: string, userId: string, seatIds: string[]) {
    const event = await this.load(eventId);
    this.publish(
      eventId,
      event,
      await this.store.releaseSeats(eventId, userId, [...new Set(seatIds)]),
    );
    return this.myHold(eventId, userId);
  }

  async setStanding(eventId: string, userId: string, sectionId: string, quantity: number) {
    const event = await this.load(eventId);
    const section = event.sections.get(sectionId);
    if (!section || section.kind !== 'ga') {
      throw new NotFoundError('No standing area with that id in this event');
    }
    if (quantity > 0) this.requireOnSale(event);
    const result = await this.store.setGa(
      eventId,
      userId,
      sectionId,
      quantity,
      section.capacity,
      this.ttlMs,
      event.doc.maxTicketsPerOrder,
    );
    this.publish(eventId, event, result);
    this.raiseIfFailed(event, result, section.name);
    return this.myHold(eventId, userId);
  }

  async releaseAll(eventId: string, userId: string) {
    const event = await this.load(eventId);
    this.publish(eventId, event, await this.store.releaseAll(eventId, userId));
    return this.myHold(eventId, userId);
  }

  /** Throws NOT_ON_SALE unless tickets for the event can be bought right now. */
  async assertOnSale(eventId: string) {
    this.requireOnSale(await this.load(eventId));
  }

  /**
   * Turns a paid order's items into sold seats, atomically, and tells viewers.
   * Fails (changing nothing) if any seat was taken by someone else meanwhile.
   */
  async commitOrder(
    eventId: string,
    userId: string,
    orderId: string,
    items: { seatIds: string[]; standing: { sectionId: string; quantity: number }[] },
  ) {
    const event = await this.load(eventId);
    const standing = items.standing.map((s) => {
      const section = event.sections.get(s.sectionId);
      return {
        sectionId: s.sectionId,
        quantity: s.quantity,
        capacity: section?.kind === 'ga' ? section.capacity : 0,
      };
    });
    const result = await this.store.commit(eventId, userId, orderId, items.seatIds, standing);
    this.publish(eventId, event, result);
    return result;
  }

  /** A refunded order's seats go back on sale; viewers see them free up. */
  async unsellOrder(
    eventId: string,
    orderId: string,
    items: { seatIds: string[]; standing: { sectionId: string; quantity: number }[] },
  ) {
    const changes = await this.store.unsell(eventId, orderId, items.seatIds, items.standing);
    await this.announce(eventId, changes);
  }

  /** Called by the sweeper after it releases expired holds. */
  async announce(eventId: string, changes: HoldChanges) {
    if (changes.released.length === 0 && Object.keys(changes.ga).length === 0) return;
    try {
      this.publish(eventId, await this.load(eventId), changes);
    } catch (err) {
      // The event may have been deleted or unpublished; seat releases still go out.
      this.options.logger?.debug({ err, eventId }, 'Announcing expiry without event details');
      this.broadcaster.seatsChanged(eventId, { held: [], released: changes.released, ga: {} });
    }
  }

  private get ttlMs() {
    return this.options.ttlSeconds * 1000;
  }

  private async load(eventId: string): Promise<LoadedEvent> {
    const cached = this.cache.get(eventId);
    // Short cache: seat maps and tiers are frozen once published; only the
    // status (cancellation) and clock-derived phase can change.
    if (cached && Date.now() - cached.loadedAt < (this.options.cacheMs ?? 5000))
      return cached.event;

    const doc = await EventModel.findOne({
      _id: eventId,
      status: { $in: ['published', 'cancelled'] },
    })
      .setOptions({ crossTenant: true })
      .lean();
    if (!doc) throw new NotFoundError('Event not found');

    const tierBySection = new Map<string, Tier>();
    for (const tier of doc.tiers) for (const id of tier.sectionIds) tierBySection.set(id, tier);
    const event: LoadedEvent = {
      doc,
      seats: new Map(expandSeatMap(doc.seatMap).map((s) => [s.id, s])),
      sections: new Map(doc.seatMap.sections.map((s) => [s.id, s])),
      tierBySection,
    };
    this.cache.set(eventId, { event, loadedAt: Date.now() });
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
    return event;
  }

  private requireOnSale(event: LoadedEvent) {
    const phase = eventPhase(event.doc);
    if (phase !== 'on_sale') throw new AppError(409, 'NOT_ON_SALE', NOT_ON_SALE[phase]);
  }

  private raiseIfFailed(event: LoadedEvent, result: HoldResult, sectionName?: string) {
    if (result.ok) return;
    if (result.reason === 'limit') {
      const max = event.doc.maxTicketsPerOrder;
      throw new AppError(409, 'HOLD_LIMIT', `You can hold up to ${max} tickets per order`, { max });
    }
    if (sectionName !== undefined) {
      const available = result.available ?? 0;
      throw new AppError(
        409,
        'SEATS_UNAVAILABLE',
        available === 0 ? `${sectionName} is sold out` : `Only ${available} left in ${sectionName}`,
        { available },
      );
    }
    throw new AppError(
      409,
      'SEATS_UNAVAILABLE',
      result.unavailable.length === 1
        ? 'That seat was just taken by someone else'
        : 'Some of those seats were just taken by someone else',
      { unavailable: result.unavailable },
    );
  }

  private gaAvailability(event: LoadedEvent, counts: Pick<Snapshot, 'gaHeld' | 'gaSold'>) {
    const out: Record<string, number> = {};
    for (const section of event.sections.values()) {
      if (section.kind !== 'ga') continue;
      const taken = (counts.gaHeld[section.id] ?? 0) + (counts.gaSold[section.id] ?? 0);
      out[section.id] = Math.max(section.capacity - taken, 0);
    }
    return out;
  }

  private publish(eventId: string, event: LoadedEvent, changes: HoldChanges) {
    const gaIds = Object.keys(changes.ga);
    const sold = changes.sold ?? [];
    if (
      changes.held.length === 0 &&
      changes.released.length === 0 &&
      sold.length === 0 &&
      gaIds.length === 0
    ) {
      return;
    }
    const ga: Record<string, number> = {};
    for (const id of gaIds) {
      const section = event.sections.get(id);
      const counts = changes.ga[id]!;
      if (section?.kind === 'ga')
        ga[id] = Math.max(section.capacity - counts.held - counts.sold, 0);
    }
    this.broadcaster.seatsChanged(eventId, {
      held: changes.held,
      released: changes.released,
      ...(sold.length > 0 ? { sold } : {}),
      ga,
    });
  }

  /** The shopper's hold, priced from the event's tiers. */
  private describe(event: LoadedEvent, mine: Snapshot['mine']) {
    const now = new Date();
    const tierOf = (sectionId: string) => {
      const tier = event.tierBySection.get(sectionId);
      if (!tier) return null;
      const price = currentPrice(tier, now);
      return {
        id: tier.id,
        name: tier.name,
        price,
        // Shown as "early bird, until …; then {regularPrice}".
        ...(price < tier.price && {
          regularPrice: tier.price,
          earlyBirdEndsAt: tier.earlyBird!.endsAt.toISOString(),
        }),
      };
    };

    const seats = mine.seats
      .map((id) => event.seats.get(id))
      .filter((s): s is Seat => s !== undefined)
      .sort((a, b) =>
        a.sectionId === b.sectionId
          ? a.row === b.row
            ? a.number - b.number
            : a.row.localeCompare(b.row, 'en', { numeric: true })
          : a.sectionId.localeCompare(b.sectionId),
      )
      .map((s) => {
        const tier = tierOf(s.sectionId);
        return {
          id: s.id,
          section: event.sections.get(s.sectionId)?.name ?? s.sectionId,
          row: s.row,
          number: s.number,
          accessible: s.accessible,
          tier,
          price: tier?.price ?? 0,
        };
      });

    const standing = Object.entries(mine.ga)
      .filter(([, quantity]) => quantity > 0)
      .map(([sectionId, quantity]) => {
        const tier = tierOf(sectionId);
        return {
          sectionId,
          section: event.sections.get(sectionId)?.name ?? sectionId,
          quantity,
          tier,
          unitPrice: tier?.price ?? 0,
          price: (tier?.price ?? 0) * quantity,
        };
      });

    return {
      eventId: event.doc._id.toString(),
      seats,
      standing,
      ticketCount: seats.length + standing.reduce((n, s) => n + s.quantity, 0),
      subtotal: seats.reduce((n, s) => n + s.price, 0) + standing.reduce((n, s) => n + s.price, 0),
      currency: event.doc.currency,
      maxTicketsPerOrder: event.doc.maxTicketsPerOrder,
      expiresAt: mine.expiresAt ? new Date(mine.expiresAt).toISOString() : null,
    };
  }
}

const NOT_ON_SALE: Record<EventPhase, string> = {
  draft: 'This event is not on sale',
  published: 'Tickets for this event are not on sale yet',
  on_sale: '',
  sales_closed: 'Ticket sales for this event have closed',
  ended: 'This event has ended',
  cancelled: 'This event has been cancelled',
};
