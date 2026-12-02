import type { Server as HttpServer } from 'node:http';
import type { Emitter } from '@socket.io/redis-emitter';
import { Server, type ServerOptions } from 'socket.io';
import { AppError } from '../lib/errors.js';
import type { Logger } from '../lib/logger.js';
import { objectId } from '../lib/validation.js';
import type { HoldsService, SeatBroadcaster, SeatChange } from '../modules/holds/holds.service.js';

/** Most events one connection may watch at once (a page normally watches one). */
const MAX_WATCHED = 5;
const room = (eventId: string) => `event:${eventId}`;

/**
 * For processes without a Socket.IO server (the standalone job worker):
 * publishes through Redis, and the API instances' Redis adapter delivers to
 * the connected viewers.
 */
export class RedisEmitterBroadcaster implements SeatBroadcaster {
  constructor(private readonly emitter: Emitter) {}

  seatsChanged(eventId: string, change: SeatChange) {
    this.emitter.to(room(eventId)).emit('seats:changed', { eventId, ...change });
  }
}

/**
 * Pushes seat changes to viewers. Created before Socket.IO exists so services
 * can depend on it; `attach` connects it once the server is up.
 */
export class SocketBroadcaster implements SeatBroadcaster {
  private io: Server | null = null;

  attach(io: Server) {
    this.io = io;
  }

  seatsChanged(eventId: string, change: SeatChange) {
    this.io?.to(room(eventId)).emit('seats:changed', { eventId, ...change });
  }
}

/**
 * Socket.IO only pushes; it never changes state. Holding and releasing seats
 * go through the REST API, which owns authentication and validation.
 *
 * Client → server:
 *   'event:watch'   (eventId, ack) → ack({ ok: true, state }) with the current seat state
 *   'event:unwatch' (eventId)
 * Server → client:
 *   'seats:changed' { eventId, held, released, ga }
 */
export function attachRealtime(
  server: HttpServer,
  opts: {
    holds: HoldsService;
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

  io.on('connection', (socket) => {
    socket.on('event:watch', async (eventId: unknown, ack?: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (r: unknown) => void) : () => {};
      const parsed = objectId.safeParse(eventId);
      if (!parsed.success) return reply({ ok: false, error: 'Invalid event id' });
      // socket.rooms includes the socket's own room.
      if (socket.rooms.size > MAX_WATCHED)
        return reply({ ok: false, error: 'Watching too many events' });

      try {
        // Join before reading state, so no change can fall between the two.
        await socket.join(room(parsed.data));
        reply({ ok: true, state: await opts.holds.seatState(parsed.data) });
      } catch (err) {
        await socket.leave(room(parsed.data));
        if (!(err instanceof AppError)) opts.logger.error({ err }, 'event:watch failed');
        reply({ ok: false, error: err instanceof AppError ? err.message : 'Something went wrong' });
      }
    });

    socket.on('event:unwatch', (eventId: unknown) => {
      if (typeof eventId === 'string') void socket.leave(room(eventId));
    });
  });

  return io;
}
