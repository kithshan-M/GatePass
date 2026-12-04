/**
 * Offline check-in: the door list lives on the device (IndexedDB), scans are
 * decided locally against it, and admissions queue up until the server can
 * be reached again.
 *
 * The door list holds a fingerprint (SHA-256) of each ticket's QR code, never
 * the code itself or any signing secret: a scanned code can be recognised,
 * but a lost phone can't be used to make tickets.
 */

export interface DoorTicket {
  id: string;
  code: string;
  fingerprint: string;
  label: string;
  tierName: string | null;
  holderName: string;
  checkedInAt: string | null;
}

export interface DoorList {
  event: {
    id: string;
    title: string;
    startsAt: string;
    endsAt: string;
    timezone: string;
    venue?: string;
  };
  generatedAt: string;
  tickets: DoorTicket[];
}

/** A scan made offline, waiting to be sent to the server. */
export interface PendingScan {
  clientId: string;
  ticketId: string;
  scannedAt: string;
  admitted: boolean;
  fingerprint?: string;
}

/** What the server said about a synced scan that needs a person's attention. */
export interface SyncConflict {
  clientId: string;
  message: string;
  ticket: { id: string; label: string; holderName: string } | null;
  scannedAt: string;
}

export type OfflineResult = 'admitted' | 'already_checked_in' | 'not_found';

export interface OfflineDecision {
  result: OfflineResult;
  ticket: DoorTicket | null;
  /** When the ticket was first let in, for "already checked in". */
  checkedInAt: string | null;
  /** The scan to queue (admissions and refusals of known tickets, for the record). */
  pending: PendingScan | null;
}

/** The server's fingerprint: SHA-256 of the QR contents, base64url. */
export async function fingerprint(qr: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(qr.trim()));
  let binary = '';
  for (const b of new Uint8Array(bytes)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Same rules as the server: "t-7kq2 m9xd3p" → "T-7KQ2M9XD3P". */
export function normalizeCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[\s-]/g, '').replace(/^T/, '');
  return /^[2-9A-HJ-NP-Z]{10}$/.test(compact) ? `T-${compact}` : null;
}

/**
 * Decides a scan with no server: admitted unless the ticket isn't on the
 * list or was already let in (on the list, or earlier on this device).
 */
export async function decideOffline(
  door: DoorList,
  localCheckIns: Record<string, string>,
  scan: { qr: string } | { code: string },
  now = new Date(),
): Promise<OfflineDecision> {
  let ticket: DoorTicket | undefined;
  let print: string | undefined;
  if ('qr' in scan) {
    print = await fingerprint(scan.qr);
    ticket = door.tickets.find((t) => t.fingerprint === print);
  } else {
    const code = normalizeCode(scan.code);
    ticket = code ? door.tickets.find((t) => t.code === code) : undefined;
  }
  if (!ticket) return { result: 'not_found', ticket: null, checkedInAt: null, pending: null };

  const already = ticket.checkedInAt ?? localCheckIns[ticket.id] ?? null;
  const admitted = already === null;
  return {
    result: admitted ? 'admitted' : 'already_checked_in',
    ticket,
    checkedInAt: already,
    pending: {
      clientId: crypto.randomUUID(),
      ticketId: ticket.id,
      scannedAt: now.toISOString(),
      admitted,
      ...(print && { fingerprint: print }),
    },
  };
}

/** Splits the queue into batches the server accepts. */
export function batches<T>(items: T[], size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// --- Storage: one IndexedDB object store of key → value -------------------------------

const DB_NAME = 'gatepass-door';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = act(tx.objectStore(STORE));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result as T);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

export const doorStorage = {
  async get<T>(key: string): Promise<T | undefined> {
    try {
      return await run<T | undefined>('readonly', (s) => s.get(key));
    } catch {
      return undefined; // private mode or storage blocked: work online only
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    try {
      await run('readwrite', (s) => s.put(value, key));
    } catch {
      // As above: offline scanning is unavailable, online scanning still works.
    }
  },
};

export const keys = {
  door: (eventId: string) => `door:${eventId}`,
  queue: (eventId: string) => `queue:${eventId}`,
  local: (eventId: string) => `local:${eventId}`,
  conflicts: (eventId: string) => `conflicts:${eventId}`,
};
