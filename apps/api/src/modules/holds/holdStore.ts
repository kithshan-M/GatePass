import type { Redis } from 'ioredis';

/**
 * Seat holds in Redis. Every operation is one Lua script, so it runs
 * atomically: two shoppers clicking the same seat at the same instant cannot
 * both get it, and a shopper can never exceed the per-order limit.
 *
 * Each script first releases expired holds (lazy expiry), so state is correct
 * even if the background sweeper is late. The sweeper exists only so that
 * expiries are broadcast promptly when nobody is clicking.
 *
 * Keys for one event share the hash tag `{ev:<id>}`, so they live in one
 * Redis Cluster slot:
 *   holder           hash  seatId -> userId          (who holds each seat)
 *   exp              zset  userId -> expiresAt (ms)  (one timer per shopper)
 *   u:<user>:seats   set   seatIds held by the shopper
 *   u:<user>:ga      hash  sectionId -> quantity     (standing tickets)
 *   gaheld           hash  sectionId -> total held
 *   sold / gasold    set / hash, written by checkout (Phase 5)
 */

const COMMON = `
local P = ARGV[1]
local now = tonumber(ARGV[2])
local released = {}
local gaTouched = {}

local function k(name) return P .. name end
local function userSeats(u) return P .. 'u:' .. u .. ':seats' end
local function userGa(u) return P .. 'u:' .. u .. ':ga' end
local function userExtended(u) return P .. 'u:' .. u .. ':extended' end

local function gaCount(u)
  local total = 0
  local vals = redis.call('HVALS', userGa(u))
  for _, v in ipairs(vals) do total = total + tonumber(v) end
  return total
end

local function releaseUser(u)
  for _, s in ipairs(redis.call('SMEMBERS', userSeats(u))) do
    if redis.call('HGET', k('holder'), s) == u then
      redis.call('HDEL', k('holder'), s)
      table.insert(released, s)
    end
  end
  redis.call('DEL', userSeats(u))
  local ga = redis.call('HGETALL', userGa(u))
  for i = 1, #ga, 2 do
    redis.call('HINCRBY', k('gaheld'), ga[i], -tonumber(ga[i + 1]))
    gaTouched[ga[i]] = true
  end
  redis.call('DEL', userGa(u))
  redis.call('DEL', userExtended(u))
  redis.call('ZREM', k('exp'), u)
end

-- Lazy expiry: release every shopper whose timer has run out.
for _, u in ipairs(redis.call('ZRANGEBYSCORE', k('exp'), '-inf', now)) do releaseUser(u) end

-- Starts the shopper's timer if they don't have one. Holding more seats never extends it.
local function ensureTimer(u, ttl)
  local e = redis.call('ZSCORE', k('exp'), u)
  if not e then
    e = now + ttl
    redis.call('ZADD', k('exp'), e, u)
  end
  e = tonumber(e)
  -- Safety net: the shopper's keys vanish on their own shortly after expiry.
  local ms = e - now + 60000
  redis.call('PEXPIRE', userSeats(u), ms)
  redis.call('PEXPIRE', userGa(u), ms)
  return e
end

local function stopTimerIfEmpty(u)
  if redis.call('SCARD', userSeats(u)) == 0 and redis.call('HLEN', userGa(u)) == 0 then
    redis.call('ZREM', k('exp'), u)
    redis.call('DEL', userExtended(u))
  end
end

local function gaState()
  local out = {}
  for sec, _ in pairs(gaTouched) do
    out[sec] = {
      held = tonumber(redis.call('HGET', k('gaheld'), sec) or '0'),
      sold = tonumber(redis.call('HGET', k('gasold'), sec) or '0'),
    }
  end
  return out
end

local function reply(t)
  t.released = released
  t.ga = gaState()
  return cjson.encode(t)
end
`;

/** ARGV: prefix, now, user, ttlMs, maxPerOrder, seatId... */
const HOLD_SEATS = `${COMMON}
local u, ttl, max = ARGV[3], tonumber(ARGV[4]), tonumber(ARGV[5])
local unavailable, fresh = {}, {}
for i = 6, #ARGV do
  local s = ARGV[i]
  local holder = redis.call('HGET', k('holder'), s)
  if redis.call('SISMEMBER', k('sold'), s) == 1 or (holder and holder ~= u) then
    table.insert(unavailable, s)
  elseif not holder then
    table.insert(fresh, s)
  end
end
if #unavailable > 0 then return reply({ ok = false, reason = 'unavailable', unavailable = unavailable }) end
if redis.call('SCARD', userSeats(u)) + gaCount(u) + #fresh > max then
  return reply({ ok = false, reason = 'limit' })
end
for _, s in ipairs(fresh) do
  redis.call('HSET', k('holder'), s, u)
  redis.call('SADD', userSeats(u), s)
end
local expiresAt = nil
if redis.call('SCARD', userSeats(u)) + gaCount(u) > 0 then expiresAt = ensureTimer(u, ttl) end
return reply({ ok = true, held = fresh, expiresAt = expiresAt })
`;

/** ARGV: prefix, now, user, seatId... */
const RELEASE_SEATS = `${COMMON}
local u = ARGV[3]
local mine = {}
for i = 4, #ARGV do
  local s = ARGV[i]
  if redis.call('HGET', k('holder'), s) == u then
    redis.call('HDEL', k('holder'), s)
    redis.call('SREM', userSeats(u), s)
    table.insert(released, s)
  end
end
stopTimerIfEmpty(u)
return reply({ ok = true })
`;

/** ARGV: prefix, now, user, ttlMs, maxPerOrder, sectionId, quantity, capacity */
const SET_GA = `${COMMON}
local u, ttl, max = ARGV[3], tonumber(ARGV[4]), tonumber(ARGV[5])
local sec, qty, cap = ARGV[6], tonumber(ARGV[7]), tonumber(ARGV[8])
local current = tonumber(redis.call('HGET', userGa(u), sec) or '0')
if qty == current then
  -- Nothing to change, so nothing to broadcast.
  local e = redis.call('ZSCORE', k('exp'), u)
  return reply({ ok = true, expiresAt = e and tonumber(e) or nil })
end
local held = tonumber(redis.call('HGET', k('gaheld'), sec) or '0')
local sold = tonumber(redis.call('HGET', k('gasold'), sec) or '0')
local available = cap - sold - (held - current)
gaTouched[sec] = true
if qty > available then
  return reply({ ok = false, reason = 'unavailable', available = math.max(available, 0) })
end
if redis.call('SCARD', userSeats(u)) + gaCount(u) - current + qty > max then
  return reply({ ok = false, reason = 'limit' })
end
if qty == 0 then redis.call('HDEL', userGa(u), sec) else redis.call('HSET', userGa(u), sec, qty) end
redis.call('HINCRBY', k('gaheld'), sec, qty - current)
local expiresAt = nil
if qty > 0 then expiresAt = ensureTimer(u, ttl) else stopTimerIfEmpty(u) end
return reply({ ok = true, expiresAt = expiresAt })
`;

/** ARGV: prefix, now, user */
const RELEASE_ALL = `${COMMON}
releaseUser(ARGV[3])
return reply({ ok = true })
`;

/**
 * ARGV: prefix, now, user, graceMs. When checkout starts, makes sure the hold
 * lasts at least `grace` longer. Only once per hold, so repeated checkouts
 * can't keep seats forever.
 */
const EXTEND_ONCE = `${COMMON}
local u, grace = ARGV[3], tonumber(ARGV[4])
local e = redis.call('ZSCORE', k('exp'), u)
if not e then return reply({ ok = false, reason = 'empty' }) end
e = tonumber(e)
if redis.call('EXISTS', userExtended(u)) == 0 then
  if now + grace > e then
    e = now + grace
    redis.call('ZADD', k('exp'), e, u)
  end
  redis.call('SET', userExtended(u), '1')
end
local ms = e - now + 60000
for _, key in ipairs({ userSeats(u), userGa(u), userExtended(u) }) do redis.call('PEXPIRE', key, ms) end
return reply({ ok = true, expiresAt = e })
`;

/**
 * ARGV: prefix, now, user, orderId, seatCount, seatId..., then (sectionId, quantity, capacity)...
 *
 * Turns a paid order into sold seats. A seat can be sold if the buyer still
 * holds it, or if nobody does (their hold expired but the seat is still free).
 * All or nothing. Idempotent per order, so a repeated webhook can't sell twice.
 * Whatever else the buyer was holding is released.
 */
const COMMIT = `${COMMON}
local u, order, n = ARGV[3], ARGV[4], tonumber(ARGV[5])
local done = k('order:' .. order)
if redis.call('EXISTS', done) == 1 then return reply({ ok = true, already = true }) end

local unavailable = {}
for i = 6, 5 + n do
  local s = ARGV[i]
  local holder = redis.call('HGET', k('holder'), s)
  if redis.call('SISMEMBER', k('sold'), s) == 1 or (holder and holder ~= u) then
    table.insert(unavailable, s)
  end
end
local standing = {}
local i = 6 + n
while i + 2 <= #ARGV do
  local sec, qty, cap = ARGV[i], tonumber(ARGV[i + 1]), tonumber(ARGV[i + 2])
  local mine = tonumber(redis.call('HGET', userGa(u), sec) or '0')
  local held = tonumber(redis.call('HGET', k('gaheld'), sec) or '0')
  local soldCount = tonumber(redis.call('HGET', k('gasold'), sec) or '0')
  if qty > cap - soldCount - (held - mine) then table.insert(unavailable, 'standing:' .. sec) end
  table.insert(standing, { sec, qty, mine })
  i = i + 3
end
if #unavailable > 0 then return reply({ ok = false, reason = 'unavailable', unavailable = unavailable }) end

local sold = {}
for j = 6, 5 + n do
  local s = ARGV[j]
  if redis.call('HGET', k('holder'), s) == u then redis.call('HDEL', k('holder'), s) end
  redis.call('SREM', userSeats(u), s)
  redis.call('SADD', k('sold'), s)
  table.insert(sold, s)
end
for _, g in ipairs(standing) do
  redis.call('HINCRBY', k('gasold'), g[1], g[2])
  if g[3] > 0 then
    redis.call('HINCRBY', k('gaheld'), g[1], -g[3])
    redis.call('HDEL', userGa(u), g[1])
  end
  gaTouched[g[1]] = true
end
releaseUser(u)
-- Remember the commit (for idempotency) well past any webhook retry window.
redis.call('SET', done, '1', 'PX', 2592000000)
return reply({ ok = true, sold = sold })
`;

/**
 * ARGV: prefix, now, orderId, seatCount, seatId..., then (sectionId, quantity)...
 *
 * A refunded order's seats go back on sale. Idempotent per order, so a
 * retried refund can't release standing places twice.
 */
const UNSELL = `${COMMON}
local order, n = ARGV[3], tonumber(ARGV[4])
local done = k('unsold:' .. order)
if redis.call('EXISTS', done) == 1 then return reply({ ok = true, already = true }) end
for i = 5, 4 + n do
  if redis.call('SREM', k('sold'), ARGV[i]) == 1 then table.insert(released, ARGV[i]) end
end
local i = 5 + n
while i + 1 <= #ARGV do
  local sec, qty = ARGV[i], tonumber(ARGV[i + 1])
  local left = redis.call('HINCRBY', k('gasold'), sec, -qty)
  if left < 0 then redis.call('HSET', k('gasold'), sec, 0) end
  gaTouched[sec] = true
  i = i + 2
end
redis.call('SET', done, '1', 'PX', 2592000000)
return reply({ ok = true })
`;

/** ARGV: prefix, now, user ('' for anonymous). Returns the full state of one event. */
const SNAPSHOT = `${COMMON}
local u = ARGV[3]
local holders = redis.call('HGETALL', k('holder'))
local held, mine = {}, {}
for i = 1, #holders, 2 do
  table.insert(held, holders[i])
  if holders[i + 1] == u then table.insert(mine, holders[i]) end
end
local function pairsToTable(list)
  local t = {}
  for i = 1, #list, 2 do t[list[i]] = tonumber(list[i + 1]) end
  return t
end
local myGa = {}
local expiresAt = nil
if u ~= '' then
  myGa = pairsToTable(redis.call('HGETALL', userGa(u)))
  local e = redis.call('ZSCORE', k('exp'), u)
  if e then expiresAt = tonumber(e) end
end
return reply({
  ok = true,
  held = held,
  sold = redis.call('SMEMBERS', k('sold')),
  gaHeld = pairsToTable(redis.call('HGETALL', k('gaheld'))),
  gaSold = pairsToTable(redis.call('HGETALL', k('gasold'))),
  mine = { seats = mine, ga = myGa, expiresAt = expiresAt },
})
`;

/** ARGV: prefix, now. Releases expired holds; reports the next expiry. */
const SWEEP = `${COMMON}
local nextExp = redis.call('ZRANGE', k('exp'), 0, 0, 'WITHSCORES')
return reply({ ok = true, nextExpiry = nextExp[2] and tonumber(nextExp[2]) or nil })
`;

export interface GaCounts {
  held: number;
  sold: number;
}

/** What changed for everyone watching the event. */
export interface HoldChanges {
  held: string[];
  released: string[];
  /** Seats that became sold (checkout). */
  sold?: string[];
  ga: Record<string, GaCounts>;
}

export type HoldResult =
  | ({ ok: true; expiresAt: number | null } & HoldChanges)
  | ({ ok: false; reason: 'unavailable'; unavailable: string[]; available?: number } & HoldChanges)
  | ({ ok: false; reason: 'limit' } & HoldChanges);

export interface Snapshot {
  held: string[];
  sold: string[];
  gaHeld: Record<string, number>;
  gaSold: Record<string, number>;
  mine: { seats: string[]; ga: Record<string, number>; expiresAt: number | null };
  /** Seats released by lazy expiry while taking the snapshot. */
  changes: HoldChanges;
}

interface Raw {
  ok: boolean;
  reason?: 'unavailable' | 'limit';
  unavailable?: unknown;
  available?: number;
  held?: unknown;
  released?: unknown;
  ga?: unknown;
  expiresAt?: number;
  nextExpiry?: number;
  sold?: unknown;
  gaHeld?: unknown;
  gaSold?: unknown;
  mine?: { seats?: unknown; ga?: unknown; expiresAt?: number };
}

/** cjson encodes an empty Lua table as {}; treat that as an empty list or map. */
const list = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
const record = <T>(v: unknown): Record<string, T> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, T>) : {};

export class HoldStore {
  /**
   * @param prefix Namespace for every key, e.g. "gp:". Tests use their own.
   */
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'gp:',
  ) {
    const scripts = {
      HOLD_SEATS,
      RELEASE_SEATS,
      SET_GA,
      RELEASE_ALL,
      SNAPSHOT,
      SWEEP,
      EXTEND_ONCE,
      COMMIT,
      UNSELL,
    };
    // ioredis sends each script once, then calls it by SHA (EVALSHA).
    for (const [name, lua] of Object.entries(scripts)) {
      if (!(name in this.redis)) this.redis.defineCommand(name, { numberOfKeys: 0, lua });
    }
  }

  /** Key of the index of events that have holds, ordered by next expiry. */
  get indexKey(): string {
    return `${this.prefix}holds:index`;
  }

  private eventPrefix(eventId: string): string {
    return `${this.prefix}{ev:${eventId}}:`;
  }

  private async run(name: string, eventId: string, args: (string | number)[]): Promise<Raw> {
    const fn = (
      this.redis as unknown as Record<string, (...a: (string | number)[]) => Promise<string>>
    )[name]!;
    const raw = await fn.call(this.redis, this.eventPrefix(eventId), Date.now(), ...args);
    return JSON.parse(raw) as Raw;
  }

  private changes(r: Raw): HoldChanges {
    return { held: list(r.held), released: list(r.released), ga: record<GaCounts>(r.ga) };
  }

  private result(r: Raw): HoldResult {
    const changes = this.changes(r);
    if (r.ok) return { ok: true, expiresAt: r.expiresAt ?? null, ...changes };
    if (r.reason === 'limit') return { ok: false, reason: 'limit', ...changes };
    return {
      ok: false,
      reason: 'unavailable',
      unavailable: list(r.unavailable),
      ...(r.available !== undefined ? { available: r.available } : {}),
      ...changes,
    };
  }

  private async track(eventId: string, expiresAt: number | null) {
    // LT: keeps the earliest expiry if the event is already indexed.
    if (expiresAt) await this.redis.zadd(this.indexKey, 'LT', expiresAt, eventId);
  }

  async holdSeats(
    eventId: string,
    userId: string,
    seatIds: string[],
    ttlMs: number,
    maxPerOrder: number,
  ) {
    const r = this.result(
      await this.run('HOLD_SEATS', eventId, [userId, ttlMs, maxPerOrder, ...seatIds]),
    );
    if (r.ok) await this.track(eventId, r.expiresAt);
    return r;
  }

  async releaseSeats(eventId: string, userId: string, seatIds: string[]) {
    return this.changes(await this.run('RELEASE_SEATS', eventId, [userId, ...seatIds]));
  }

  async setGa(
    eventId: string,
    userId: string,
    sectionId: string,
    quantity: number,
    capacity: number,
    ttlMs: number,
    maxPerOrder: number,
  ) {
    const r = this.result(
      await this.run('SET_GA', eventId, [
        userId,
        ttlMs,
        maxPerOrder,
        sectionId,
        quantity,
        capacity,
      ]),
    );
    if (r.ok) await this.track(eventId, r.expiresAt);
    return r;
  }

  async releaseAll(eventId: string, userId: string) {
    return this.changes(await this.run('RELEASE_ALL', eventId, [userId]));
  }

  /** Returns the hold's (possibly extended) expiry, or null if the shopper holds nothing. */
  async extendOnce(eventId: string, userId: string, graceMs: number): Promise<number | null> {
    const r = await this.run('EXTEND_ONCE', eventId, [userId, graceMs]);
    if (!r.ok || !r.expiresAt) return null;
    // If the index still has the old, earlier expiry, the sweeper wakes early,
    // finds nothing due and re-indexes the event. Harmless.
    await this.track(eventId, r.expiresAt);
    return r.expiresAt;
  }

  /** Puts a refunded order's seats and standing places back on sale. */
  async unsell(
    eventId: string,
    orderId: string,
    seatIds: string[],
    standing: { sectionId: string; quantity: number }[],
  ): Promise<HoldChanges> {
    const args = [
      orderId,
      seatIds.length,
      ...seatIds,
      ...standing.flatMap((s) => [s.sectionId, s.quantity]),
    ];
    return this.changes(await this.run('UNSELL', eventId, args));
  }

  async commit(
    eventId: string,
    userId: string,
    orderId: string,
    seatIds: string[],
    standing: { sectionId: string; quantity: number; capacity: number }[],
  ): Promise<({ ok: true } | { ok: false; unavailable: string[] }) & HoldChanges> {
    const args = [
      userId,
      orderId,
      seatIds.length,
      ...seatIds,
      ...standing.flatMap((s) => [s.sectionId, s.quantity, s.capacity]),
    ];
    const r = await this.run('COMMIT', eventId, args);
    const changes = { ...this.changes(r), sold: list(r.sold) };
    return r.ok
      ? { ok: true, ...changes }
      : { ok: false, unavailable: list(r.unavailable), ...changes };
  }

  async snapshot(eventId: string, userId?: string): Promise<Snapshot> {
    const r = await this.run('SNAPSHOT', eventId, [userId ?? '']);
    return {
      held: list(r.held),
      sold: list(r.sold),
      gaHeld: record<number>(r.gaHeld),
      gaSold: record<number>(r.gaSold),
      mine: {
        seats: list(r.mine?.seats),
        ga: record<number>(r.mine?.ga),
        expiresAt: r.mine?.expiresAt ?? null,
      },
      // A snapshot holds nothing new: its `held` is the full list, not a change.
      // Only releases from lazy expiry count as changes.
      changes: { held: [], released: list(r.released), ga: record<GaCounts>(r.ga) },
    };
  }

  /** Events whose earliest hold has expired by `now`. */
  async dueEvents(now: number, limit = 100): Promise<string[]> {
    return this.redis.zrangebyscore(this.indexKey, '-inf', now, 'LIMIT', 0, limit);
  }

  /**
   * Releases an event's expired holds and re-indexes it by its next expiry.
   * The remove-then-recheck order means a hold placed concurrently is never
   * dropped from the index.
   */
  async sweep(eventId: string): Promise<HoldChanges> {
    const r = await this.run('SWEEP', eventId, []);
    if (r.nextExpiry) {
      await this.redis.zadd(this.indexKey, r.nextExpiry, eventId);
    } else {
      await this.redis.zrem(this.indexKey, eventId);
      const next = await this.redis.zrange(`${this.eventPrefix(eventId)}exp`, 0, 0, 'WITHSCORES');
      if (next[1]) await this.redis.zadd(this.indexKey, 'LT', Number(next[1]), eventId);
    }
    return this.changes(r);
  }
}
