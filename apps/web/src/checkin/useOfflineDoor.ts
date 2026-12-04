import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { CheckInStats } from '../api/types';
import {
  batches,
  decideOffline,
  doorStorage,
  keys,
  type DoorList,
  type OfflineDecision,
  type PendingScan,
  type SyncConflict,
} from './offline';

interface SyncReply {
  results: {
    clientId: string;
    result: string;
    conflict: boolean;
    message: string;
    ticket: { id: string; label: string; holderName: string } | null;
  }[];
  stats: CheckInStats;
}

const REFRESH_MS = 60_000;
const SYNC_MS = 15_000;

/**
 * Keeps an event's door list on this device and queues scans made without a
 * connection, syncing them as soon as the server can be reached.
 */
export function useOfflineDoor(
  orgId: string,
  eventId: string,
  onSynced?: (s: CheckInStats) => void,
) {
  const base = `/orgs/${orgId}/events/${eventId}/check-in`;
  const [door, setDoor] = useState<DoorList | null>(null);
  const [queue, setQueue] = useState<PendingScan[]>([]);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [syncing, setSyncing] = useState(false);
  // The latest values, for async work that outlives a render.
  const state = useRef({
    door: null as DoorList | null,
    queue: [] as PendingScan[],
    local: {} as Record<string, string>,
    conflicts: [] as SyncConflict[],
    syncing: false,
  });
  const syncedRef = useRef(onSynced);
  useEffect(() => {
    syncedRef.current = onSynced;
  }, [onSynced]);

  const save = useCallback(
    async (patch: Partial<Omit<typeof state.current, 'syncing'>>) => {
      Object.assign(state.current, patch);
      if (patch.door !== undefined) setDoor(patch.door);
      if (patch.queue) setQueue(patch.queue);
      if (patch.conflicts) setConflicts(patch.conflicts);
      await Promise.all([
        patch.door !== undefined && doorStorage.set(keys.door(eventId), patch.door),
        patch.queue && doorStorage.set(keys.queue(eventId), patch.queue),
        patch.local && doorStorage.set(keys.local(eventId), patch.local),
        patch.conflicts && doorStorage.set(keys.conflicts(eventId), patch.conflicts),
      ]);
    },
    [eventId],
  );

  const refresh = useCallback(async () => {
    try {
      const list = await api<DoorList>(`${base}/door-list`);
      await save({ door: list });
    } catch {
      // Offline (or not allowed): keep the copy we have.
    }
  }, [base, save]);

  const sync = useCallback(async () => {
    const s = state.current;
    if (s.syncing || s.queue.length === 0) return;
    s.syncing = true;
    setSyncing(true);
    try {
      for (const batch of batches(s.queue)) {
        const reply = await api<SyncReply>(`${base}/sync`, {
          method: 'POST',
          body: { scans: batch },
        });
        const done = new Set(reply.results.map((r) => r.clientId));
        const found = reply.results
          .filter((r) => r.conflict)
          .map((r) => ({
            clientId: r.clientId,
            message: r.message,
            ticket: r.ticket,
            scannedAt: batch.find((p) => p.clientId === r.clientId)!.scannedAt,
          }));
        await save({
          queue: state.current.queue.filter((p) => !done.has(p.clientId)),
          conflicts: [...found, ...state.current.conflicts].slice(0, 100),
        });
        syncedRef.current?.(reply.stats);
      }
      await refresh();
    } catch {
      // Not reachable (or refused): the queue stays on the device for the next try.
    } finally {
      s.syncing = false;
      setSyncing(false);
    }
  }, [base, save, refresh]);

  // What this device already knows, then a fresh list.
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      doorStorage.get<DoorList>(keys.door(eventId)),
      doorStorage.get<PendingScan[]>(keys.queue(eventId)),
      doorStorage.get<Record<string, string>>(keys.local(eventId)),
      doorStorage.get<SyncConflict[]>(keys.conflicts(eventId)),
    ]).then(([d, q, l, c]) => {
      if (cancelled) return;
      Object.assign(state.current, {
        door: d ?? null,
        queue: q ?? [],
        local: l ?? {},
        conflicts: c ?? [],
      });
      setDoor(d ?? null);
      setQueue(q ?? []);
      setConflicts(c ?? []);
      void refresh().then(() => sync());
    });
    return () => {
      cancelled = true;
    };
  }, [eventId, refresh, sync]);

  useEffect(() => {
    const timers = [
      setInterval(() => void refresh(), REFRESH_MS),
      setInterval(() => void sync(), SYNC_MS),
    ];
    const back = () => void sync();
    window.addEventListener('online', back);
    return () => {
      timers.forEach(clearInterval);
      window.removeEventListener('online', back);
    };
  }, [refresh, sync]);

  /** Decides a scan against the stored list and queues it. Null when there's no list yet. */
  const scanOffline = useCallback(
    async (scan: { qr: string } | { code: string }): Promise<OfflineDecision | null> => {
      const s = state.current;
      if (!s.door) return null;
      const decision = await decideOffline(s.door, s.local, scan);
      if (decision.pending) {
        await save({
          queue: [...s.queue, decision.pending],
          ...(decision.pending.admitted && {
            local: { ...s.local, [decision.pending.ticketId]: decision.pending.scannedAt },
          }),
        });
      }
      return decision;
    },
    [save],
  );

  const dismissConflicts = useCallback(() => void save({ conflicts: [] }), [save]);

  return { door, queue, conflicts, syncing, scanOffline, sync, dismissConflicts };
}
