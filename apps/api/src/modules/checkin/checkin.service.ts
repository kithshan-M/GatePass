import { Types } from 'mongoose';
import { AppError, NotFoundError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { Metrics } from '../../lib/metrics.js';
import { EventModel } from '../events/event.model.js';
import { TicketModel, seatLabel, type Ticket } from '../tickets/ticket.model.js';
import { qrFingerprint, type TicketTokens } from '../tickets/ticketToken.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { UserModel } from '../users/user.model.js';
import { ScanModel, type ScanResult } from './scan.model.js';

export interface CheckInStats {
  total: number;
  checkedIn: number;
}

/** One line in the recent-scans list, as staff see it. */
export interface ScanEntry {
  id: string;
  result: ScanResult;
  at: Date;
  by: string;
  ticket: { id: string; code: string; label: string } | null;
}

export interface CheckInBroadcaster {
  /** Tells every staff screen watching the event about a scan that changed the counts. */
  checkInChanged(eventId: string, update: { stats: CheckInStats; scan: ScanEntry }): void;
}

interface Actor {
  orgId: string;
  userId: string;
}

/** What the scanner shows after each scan. A scan outcome is a result, not an error. */
export interface ScanOutcome {
  result: Exclude<ScanResult, 'undone'>;
  message: string;
  ticket: {
    id: string;
    code: string;
    label: string;
    tierName: string | null;
    holderName: string;
    checkedInAt: Date | null;
    checkedInBy: string | null;
  } | null;
  stats: CheckInStats;
}

const MESSAGES: Record<ScanOutcome['result'], string> = {
  admitted: 'Admit',
  already_checked_in: 'Already checked in',
  void: 'This ticket is void',
  wrong_event: 'This ticket is for a different event',
  not_found: 'No ticket with that code',
  invalid: 'Not a GatePass ticket',
};

/** An old code of a ticket that was transferred: the new holder has the current one. */
const REPLACED = 'This code was replaced: the ticket was transferred to someone else';

/** Accepts "t-7kq2 m9xd3p", "7KQ2M9XD3P" or "T-7KQ2M9XD3P". */
export function normalizeCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[\s-]/g, '').replace(/^T/, '');
  return /^[2-9A-HJ-NP-Z]{10}$/.test(compact) ? `T-${compact}` : null;
}

export class CheckInService {
  constructor(
    private readonly deps: {
      tokens: TicketTokens;
      broadcaster: CheckInBroadcaster;
      logger: Logger;
      metrics?: Pick<Metrics, 'checkIns'>;
    },
  ) {}

  /**
   * Checks a ticket in. Admission is a single conditional update ("valid and
   * not checked in yet"), so if two scanners read the same ticket at the same
   * moment, exactly one admits it.
   */
  async scan(
    actor: Actor,
    eventId: string,
    input: { qr?: string; code?: string },
  ): Promise<ScanOutcome> {
    await this.requireOpenEvent(actor.orgId, eventId);
    const method = input.qr !== undefined ? 'qr' : 'code';

    let ticketId: string | null;
    // Only the ticket's current code admits; codes from before a transfer don't.
    let version: number | null = null;
    if (input.qr !== undefined) {
      // Signature first: forgeries and random QR codes never reach the database.
      const token = this.deps.tokens.verify(input.qr);
      if (!token) return this.finish(actor, eventId, 'invalid', null, method, null);
      ticketId = token.ticketId;
      version = token.version;
    } else {
      const code = normalizeCode(input.code ?? '');
      if (!code) return this.finish(actor, eventId, 'not_found', null, method, input.code ?? null);
      const found = await TicketModel.findOne({ orgId: actor.orgId, code })
        .select({ _id: 1 })
        .lean();
      if (!found) return this.finish(actor, eventId, 'not_found', null, method, code);
      ticketId = found._id.toString();
    }

    const admitted = await TicketModel.findOneAndUpdate(
      {
        orgId: actor.orgId,
        _id: ticketId,
        eventId,
        status: 'valid',
        checkedInAt: null,
        ...(version !== null && { qrVersion: version === 0 ? { $in: [0, null] } : version }),
      },
      { $set: { checkedInAt: new Date(), checkedInBy: new Types.ObjectId(actor.userId) } },
      { returnDocument: 'after' },
    ).lean();
    if (admitted) return this.finish(actor, eventId, 'admitted', admitted, method, null);

    // Why not? Tickets from other organizations are simply "not found".
    const ticket = await TicketModel.findOne({ orgId: actor.orgId, _id: ticketId }).lean();
    if (!ticket) return this.finish(actor, eventId, 'not_found', null, method, null);
    if (ticket.eventId.toString() !== eventId) {
      return this.finish(actor, eventId, 'wrong_event', ticket, method, null);
    }
    if (ticket.status === 'void') return this.finish(actor, eventId, 'void', ticket, method, null);
    if (version !== null && version !== (ticket.qrVersion ?? 0)) {
      return this.finish(actor, eventId, 'void', ticket, method, null, REPLACED);
    }
    return this.finish(actor, eventId, 'already_checked_in', ticket, method, null);
  }

  /** Reverses a mistaken check-in (admins only, enforced by the route). */
  async undo(actor: Actor, eventId: string, ticketId: string) {
    const ticket = await TicketModel.findOneAndUpdate(
      { orgId: actor.orgId, _id: ticketId, eventId, checkedInAt: { $ne: null } },
      { $set: { checkedInAt: null, checkedInBy: null, checkInClientId: null } },
      { returnDocument: 'after' },
    ).lean();
    if (!ticket) throw new NotFoundError('No checked-in ticket with that id for this event');
    const scan = await this.record(actor, eventId, 'undone', ticket, 'undo', null);
    const stats = await this.stats(actor.orgId, eventId);
    this.deps.broadcaster.checkInChanged(eventId, { stats, scan });
    return { stats };
  }

  async stats(orgId: string, eventId: string): Promise<CheckInStats> {
    const [total, checkedIn] = await Promise.all([
      TicketModel.countDocuments({ orgId, eventId, status: 'valid' }),
      TicketModel.countDocuments({ orgId, eventId, status: 'valid', checkedInAt: { $ne: null } }),
    ]);
    return { total, checkedIn };
  }

  /** Counts plus the most recent scans, for a staff screen that just opened. */
  async overview(orgId: string, eventId: string) {
    await this.requireEvent(orgId, eventId);
    const scans = await ScanModel.find({ orgId, eventId }).sort({ createdAt: -1 }).limit(20).lean();
    const [tickets, users] = await Promise.all([
      TicketModel.find({
        orgId,
        _id: { $in: scans.flatMap((s) => (s.ticketId ? [s.ticketId] : [])) },
      }).lean(),
      UserModel.find({ _id: { $in: [...new Set(scans.map((s) => s.by.toString()))] } })
        .select({ name: 1 })
        .lean(),
    ]);
    const ticketById = new Map(tickets.map((t) => [t._id.toString(), t]));
    const nameById = new Map(users.map((u) => [u._id.toString(), u.name]));
    return {
      stats: await this.stats(orgId, eventId),
      recent: scans.map((s) =>
        this.entry(
          s._id.toString(),
          s.result,
          s.createdAt,
          nameById.get(s.by.toString()) ?? 'Unknown',
          s.ticketId ? (ticketById.get(s.ticketId.toString()) ?? null) : null,
        ),
      ),
    };
  }

  /**
   * Everything an offline scanner needs for this event: each valid ticket
   * with a fingerprint of its current QR code (never the code itself, and no
   * signing secret), its manual code, and who holds it.
   */
  async doorList(orgId: string, eventId: string) {
    await this.requireOpenEvent(orgId, eventId);
    const event = await EventModel.findOne({ orgId, _id: eventId })
      .select({ title: 1, startsAt: 1, endsAt: 1, venue: 1 })
      .lean();
    const tickets = await TicketModel.find({ orgId, eventId, status: 'valid' })
      .select({
        code: 1,
        qrVersion: 1,
        kind: 1,
        section: 1,
        row: 1,
        number: 1,
        tierName: 1,
        holderName: 1,
        checkedInAt: 1,
      })
      .lean();
    return {
      event: {
        id: eventId,
        title: event!.title,
        startsAt: event!.startsAt,
        endsAt: event!.endsAt,
        timezone: event!.venue.timezone,
        venue: event!.venue.name,
      },
      generatedAt: new Date(),
      tickets: tickets.map((t) => ({
        id: t._id.toString(),
        code: t.code,
        fingerprint: qrFingerprint(this.deps.tokens.sign(t._id.toString(), t.qrVersion ?? 0)),
        label: seatLabel(t),
        tierName: t.tierName,
        holderName: t.holderName,
        checkedInAt: t.checkedInAt,
      })),
    };
  }

  /**
   * Applies scans a device made while offline, in order. Each one is
   * recorded once (by its client id), so a re-sent batch changes nothing.
   * Tickets are admitted as of when they were scanned at the door. A scan
   * the device admitted but the server wouldn't have (already used, refunded
   * meanwhile) comes back as a conflict for staff to look into.
   */
  async sync(
    actor: Actor,
    eventId: string,
    scans: {
      clientId: string;
      ticketId: string;
      scannedAt: Date;
      admitted: boolean;
      /** The QR fingerprint the device matched; absent for typed codes. */
      fingerprint?: string;
    }[],
  ) {
    await this.requireEvent(actor.orgId, eventId);
    const results = [];
    let admittedAny = false;
    for (const scan of scans) {
      const outcome = await this.syncOne(actor, eventId, scan);
      if (outcome.result === 'admitted' && !outcome.replayed) admittedAny = true;
      results.push(outcome);
    }
    const stats = await this.stats(actor.orgId, eventId);
    if (admittedAny) {
      // One update for the whole batch; other screens refresh their lists.
      this.deps.broadcaster.checkInChanged(eventId, {
        stats,
        scan: results.find((r) => r.result === 'admitted' && r.scan)!.scan!,
      });
    }
    return { results: results.map(({ scan: _scan, replayed: _r, ...rest }) => rest), stats };
  }

  private async syncOne(
    actor: Actor,
    eventId: string,
    input: {
      clientId: string;
      ticketId: string;
      scannedAt: Date;
      admitted: boolean;
      fingerprint?: string;
    },
  ) {
    const reply = (stored: {
      result: ScanResult;
      conflict?: boolean;
      ticket: (Ticket & { _id: Types.ObjectId }) | null;
    }) => ({
      clientId: input.clientId,
      result: stored.result,
      conflict: stored.conflict ?? false,
      message: offlineMessage(stored.result, stored.conflict ?? false),
      ticket: stored.ticket
        ? {
            id: stored.ticket._id.toString(),
            label: seatLabel(stored.ticket),
            holderName: stored.ticket.holderName,
          }
        : null,
    });

    const seen = await ScanModel.findOne({ orgId: actor.orgId, clientId: input.clientId }).lean();
    if (seen) {
      const ticket = seen.ticketId
        ? await TicketModel.findOne({ orgId: actor.orgId, _id: seen.ticketId }).lean()
        : null;
      return {
        ...reply({ result: seen.result, conflict: seen.conflict, ticket }),
        scan: null,
        replayed: true,
      };
    }

    // Never in the future; the device's clock may be off.
    const at = new Date(Math.min(input.scannedAt.getTime(), Date.now()));
    // A code from before a transfer (the device's list was older) doesn't admit.
    let staleCode = false;
    if (input.fingerprint) {
      const current = await TicketModel.findOne({ orgId: actor.orgId, _id: input.ticketId })
        .select({ qrVersion: 1 })
        .lean();
      staleCode =
        current !== null &&
        qrFingerprint(this.deps.tokens.sign(input.ticketId, current.qrVersion ?? 0)) !==
          input.fingerprint;
    }
    let ticket = staleCode
      ? null
      : await TicketModel.findOneAndUpdate(
          { orgId: actor.orgId, _id: input.ticketId, eventId, status: 'valid', checkedInAt: null },
          {
            $set: {
              checkedInAt: at,
              checkedInBy: new Types.ObjectId(actor.userId),
              checkInClientId: input.clientId,
            },
          },
          { returnDocument: 'after' },
        ).lean();
    let result: ScanResult;
    if (ticket) {
      result = 'admitted';
    } else {
      ticket = await TicketModel.findOne({ orgId: actor.orgId, _id: input.ticketId }).lean();
      if (!ticket) result = 'not_found';
      else if (ticket.eventId.toString() !== eventId) result = 'wrong_event';
      else if (ticket.status === 'void' || staleCode) result = 'void';
      // This very scan, retried: it admitted the ticket but its record wasn't saved.
      else if (ticket.checkInClientId === input.clientId) result = 'admitted';
      else result = 'already_checked_in';
    }
    const conflict = input.admitted && result !== 'admitted';

    let scan: ScanEntry;
    try {
      const saved = await ScanModel.create({
        orgId: actor.orgId,
        eventId,
        ticketId: ticket?._id ?? null,
        result,
        method: 'offline',
        input: null,
        by: actor.userId,
        clientId: input.clientId,
        scannedAt: at,
        deviceAdmitted: input.admitted,
        conflict,
      });
      const by =
        (await UserModel.findById(actor.userId).select({ name: 1 }).lean())?.name ?? 'Unknown';
      scan = this.entry(saved._id.toString(), result, saved.createdAt, by, ticket);
      this.deps.metrics?.checkIns.inc({ result });
    } catch (err) {
      // The same batch arriving twice at once: the other request recorded it.
      if (!isDuplicateKeyError(err)) throw err;
      return { ...reply({ result, conflict, ticket }), scan: null, replayed: true };
    }
    return { ...reply({ result, conflict, ticket }), scan, replayed: false };
  }

  private async finish(
    actor: Actor,
    eventId: string,
    result: ScanOutcome['result'],
    ticket: (Ticket & { _id: Types.ObjectId }) | null,
    method: 'qr' | 'code',
    input: string | null,
    override?: string,
  ): Promise<ScanOutcome> {
    const scan = await this.record(actor, eventId, result, ticket, method, input);
    const stats = await this.stats(actor.orgId, eventId);
    this.deps.metrics?.checkIns.inc({ result });
    if (result === 'admitted') this.deps.broadcaster.checkInChanged(eventId, { stats, scan });

    let checkedInBy: string | null = null;
    if (ticket?.checkedInBy) {
      checkedInBy =
        (await UserModel.findById(ticket.checkedInBy).select({ name: 1 }).lean())?.name ?? null;
    }
    let message = MESSAGES[result];
    if (result === 'admitted' && ticket) message = `Admit · ${seatLabel(ticket)}`;
    if (result === 'wrong_event' && ticket) message = `This ticket is for ${ticket.event.title}`;
    if (override) message = override;

    return {
      result,
      message,
      ticket: ticket
        ? {
            id: ticket._id.toString(),
            code: ticket.code,
            label: seatLabel(ticket),
            tierName: ticket.tierName,
            holderName: ticket.holderName,
            checkedInAt: ticket.checkedInAt,
            checkedInBy,
          }
        : null,
      stats,
    };
  }

  private async record(
    actor: Actor,
    eventId: string,
    result: ScanResult,
    ticket: (Ticket & { _id: Types.ObjectId }) | null,
    method: 'qr' | 'code' | 'undo',
    input: string | null,
  ): Promise<ScanEntry> {
    const scan = await ScanModel.create({
      orgId: actor.orgId,
      eventId,
      // A ticket from another event is still worth recording against this door.
      ticketId: ticket?._id ?? null,
      result,
      method,
      input: input?.slice(0, 40) ?? null,
      by: actor.userId,
    });
    const by =
      (await UserModel.findById(actor.userId).select({ name: 1 }).lean())?.name ?? 'Unknown';
    return this.entry(scan._id.toString(), result, scan.createdAt, by, ticket);
  }

  private entry(
    id: string,
    result: ScanResult,
    at: Date,
    by: string,
    ticket: (Ticket & { _id: Types.ObjectId }) | null,
  ): ScanEntry {
    return {
      id,
      result,
      at,
      by,
      ticket: ticket
        ? { id: ticket._id.toString(), code: ticket.code, label: seatLabel(ticket) }
        : null,
    };
  }

  private async requireEvent(orgId: string, eventId: string) {
    const event = await EventModel.findOne({ orgId, _id: eventId }).select({ status: 1 }).lean();
    if (!event) throw new NotFoundError('Event not found');
    return event;
  }

  private async requireOpenEvent(orgId: string, eventId: string) {
    const event = await this.requireEvent(orgId, eventId);
    if (event.status === 'cancelled')
      throw new AppError(409, 'EVENT_CANCELLED', 'This event is cancelled');
    if (event.status !== 'published')
      throw new AppError(409, 'EVENT_NOT_PUBLISHED', 'This event is not published');
  }
}

/** What staff see for each synced offline scan. */
function offlineMessage(result: ScanResult, conflict: boolean): string {
  if (!conflict)
    return result === 'admitted'
      ? 'Checked in'
      : (MESSAGES[result as ScanOutcome['result']] ?? result);
  switch (result) {
    case 'already_checked_in':
      return 'Let in, but the ticket was already used: it may have been copied';
    case 'void':
      return 'Let in, but the ticket had been refunded or transferred';
    default:
      return `Let in, but the server says: ${MESSAGES[result as ScanOutcome['result']] ?? result}`;
  }
}
