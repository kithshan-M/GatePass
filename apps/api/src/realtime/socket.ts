import type { Server as HttpServer } from 'node:http';
import type { Emitter } from '@socket.io/redis-emitter';
import { Server, type ServerOptions } from 'socket.io';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { objectId } from '../lib/validation.js';
import { ACCESS_COOKIE } from '../modules/auth/cookies.js';
import type {
  CheckInBroadcaster,
  CheckInService,
  CheckInStats,
  ScanEntry,
} from '../modules/checkin/checkin.service.js';
import type { HoldsService, SeatBroadcaster, SeatChange } from '../modules/holds/holds.service.js';
import { MembershipModel } from '../modules/orgs/membership.model.js';

/** Most rooms one connection may join at once (a page normally watches one). */
const MAX_WATCHED = 5;
const seatsRoom = (eventId: string) => `event:${eventId}`;
const checkInRoom = (eventId: string) => `checkin:${eventId}`;

type CheckInUpdate = { stats: CheckInStats; scan: ScanEntry };

/**
 * For processes without a Socket.IO server (the standalone job worker):
 * publishes through Redis, and the API instances' Redis adapter delivers to
 * the connected clients.
 */
export class RedisEmitterBroadcaster implements SeatBroadcaster, CheckInBroadcaster {
  constructor(private readonly emitter: Emitter) {}

  seatsChanged(eventId: string, change: SeatChange) {
    this.emitter.to(seatsRoom(eventId)).emit('seats:changed', { eventId, ...change });
  }

  checkInChanged(eventId: string, update: CheckInUpdate) {
    this.emitter.to(checkInRoom(eventId)).emit('checkin:changed', { eventId, ...update });
  }
}

/**
 * Pushes changes to connected clients. Created before Socket.IO exists so
 * services can depend on it; `attach` connects it once the server is up.
 */
export class SocketBroadcaster implements SeatBroadcaster, CheckInBroadcaster {
  private io: Server | null = null;

  attach(io: Server) {
    this.io = io;
  }

  seatsChanged(eventId: string, change: SeatChange) {
    this.io?.to(seatsRoom(eventId)).emit('seats:changed', { eventId, ...change });
  }

  checkInChanged(eventId: string, update: CheckInUpdate) {
    this.io?.to(checkInRoom(eventId)).emit('checkin:changed', { eventId, ...update });
  }
}

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

const checkInWatch = z.object({ orgId: objectId, eventId: objectId });

/**
 * Socket.IO only pushes; it never changes state. Every change goes through
 * the REST API, which owns authentication and validation.
 *
 * Public:
 *   'event:watch'   (eventId, ack) → ack({ ok, state }) with the current seat state
 *   'event:unwatch' (eventId)
 *   ← 'seats:changed' { eventId, held, released, sold?, ga }
 *
 * Staff only (signed in, member of the organization):
 *   'checkin:watch'   ({ orgId, eventId }, ack) → ack({ ok, stats, recent })
 *   'checkin:unwatch' (eventId)
 *   ← 'checkin:changed' { eventId, stats, scan }
 */
export function attachRealtime(
  server: HttpServer,
  opts: {
    holds: HoldsService;
    checkIn: CheckInService;
    /** Returns the user id for a valid access token, else null. */
    verifyAccessToken: (token: string) => Promise<string | null>;
    corsOrigins: string[];
    logger: Logger;
    adapter?: ServerOptions['adapter'];
  },
): Server {
  const io = new Server(server, {
    cors: { origin: opts.corsOrigins, credentials: true },
    serveClient: false,
    ...(opts.adapter ? { adapter: opts.adapter } : {}),
  });

  const replier = (ack: unknown) =>
    typeof ack === 'function' ? (ack as (r: unknown) => void) : () => {};

  io.on('connection', (socket) => {
    socket.on('event:watch', async (eventId: unknown, ack?: unknown) => {
      const reply = replier(ack);
      const parsed = objectId.safeParse(eventId);
      if (!parsed.success) return reply({ ok: false, error: 'Invalid event id' });
      // socket.rooms includes the socket's own room.
      if (socket.rooms.size > MAX_WATCHED) {
        return reply({ ok: false, error: 'Watching too many events' });
      }
      try {
        // Join before reading state, so no change can fall between the two.
        await socket.join(seatsRoom(parsed.data));
        reply({ ok: true, state: await opts.holds.seatState(parsed.data) });
      } catch (err) {
        await socket.leave(seatsRoom(parsed.data));
        if (!(err instanceof AppError)) opts.logger.error({ err }, 'event:watch failed');
        reply({ ok: false, error: err instanceof AppError ? err.message : 'Something went wrong' });
      }
    });

    socket.on('event:unwatch', (eventId: unknown) => {
      if (typeof eventId === 'string') void socket.leave(seatsRoom(eventId));
    });

    socket.on('checkin:watch', async (input: unknown, ack?: unknown) => {
      const reply = replier(ack);
      const parsed = checkInWatch.safeParse(input);
      if (!parsed.success) return reply({ ok: false, error: 'Invalid organization or event id' });
      if (socket.rooms.size > MAX_WATCHED) {
        return reply({ ok: false, error: 'Watching too many events' });
      }
      const { orgId, eventId } = parsed.data;

      // Checked on every watch, not once per connection: tokens expire and roles change.
      const token = readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
      const userId = token ? await opts.verifyAccessToken(token) : null;
      if (!userId) return reply({ ok: false, error: 'Sign in to see check-in updates' });
      const member = await MembershipModel.findOne({ orgId, userId }).select({ _id: 1 }).lean();
      if (!member) return reply({ ok: false, error: 'Event not found' });

      try {
        await socket.join(checkInRoom(eventId));
        // Also verifies the event belongs to this organization.
        reply({ ok: true, ...(await opts.checkIn.overview(orgId, eventId)) });
      } catch (err) {
        await socket.leave(checkInRoom(eventId));
        if (!(err instanceof AppError)) opts.logger.error({ err }, 'checkin:watch failed');
        reply({ ok: false, error: err instanceof AppError ? err.message : 'Something went wrong' });
      }
    });

    socket.on('checkin:unwatch', (eventId: unknown) => {
      if (typeof eventId === 'string') void socket.leave(checkInRoom(eventId));
    });
  });

  return io;
}
