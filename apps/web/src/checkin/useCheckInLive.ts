import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import type { CheckInStats, ScanEntry } from '../api/types';
import { getSocket } from '../realtime/socket';

interface Overview {
  stats: CheckInStats;
  recent: ScanEntry[];
}

export interface CheckInLive {
  stats: CheckInStats | null;
  recent: ScanEntry[];
  /** 'live' when updates from other doors are arriving. */
  status: 'connecting' | 'live' | 'offline';
  /** Applies this device's own scan immediately, without waiting for the push. */
  applyLocal: (update: { stats: CheckInStats; scan?: ScanEntry }) => void;
}

const RECENT_LIMIT = 20;

function merge(recent: ScanEntry[], scan: ScanEntry): ScanEntry[] {
  if (recent.some((s) => s.id === scan.id)) return recent;
  return [scan, ...recent].slice(0, RECENT_LIMIT);
}

/**
 * Check-in counts and recent scans for one event, kept live across every
 * scanning device. If the socket can't connect, the counts still come from the
 * API and this device's own scans.
 */
export function useCheckInLive(orgId: string, eventId: string): CheckInLive {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [status, setStatus] = useState<CheckInLive['status']>('connecting');

  useEffect(() => {
    const socket = getSocket();
    let cancelled = false;

    const onChanged = (msg: { eventId: string; stats: CheckInStats; scan: ScanEntry }) => {
      if (msg.eventId !== eventId) return;
      setOverview((o) => ({ stats: msg.stats, recent: merge(o?.recent ?? [], msg.scan) }));
    };
    const watch = () => {
      socket.emit(
        'checkin:watch',
        { orgId, eventId },
        (res: { ok: boolean } & Partial<Overview>) => {
          if (cancelled) return;
          if (res?.ok && res.stats) {
            setOverview({ stats: res.stats, recent: res.recent ?? [] });
            setStatus('live');
          } else {
            setStatus('offline');
          }
        },
      );
    };
    const onDisconnect = () => setStatus('connecting');

    // Counts even if live updates are unavailable.
    api<Overview>(`/orgs/${orgId}/events/${eventId}/check-in`).then(
      (o) => !cancelled && setOverview((current) => current ?? o),
      () => {},
    );

    socket.on('checkin:changed', onChanged);
    socket.on('connect', watch);
    socket.on('disconnect', onDisconnect);
    if (socket.connected) watch();

    return () => {
      cancelled = true;
      socket.off('checkin:changed', onChanged);
      socket.off('connect', watch);
      socket.off('disconnect', onDisconnect);
      socket.emit('checkin:unwatch', eventId);
    };
  }, [orgId, eventId]);

  const applyLocal = useCallback((update: { stats: CheckInStats; scan?: ScanEntry }) => {
    setOverview((o) => ({
      stats: update.stats,
      recent: update.scan ? merge(o?.recent ?? [], update.scan) : (o?.recent ?? []),
    }));
  }, []);

  return { stats: overview?.stats ?? null, recent: overview?.recent ?? [], status, applyLocal };
}
