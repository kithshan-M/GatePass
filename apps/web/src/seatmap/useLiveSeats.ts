import { useEffect, useState } from 'react';
import { getSocket } from '../realtime/socket';

export interface SeatState {
  held: string[];
  sold: string[];
  /** Standing tickets still available, per standing section. */
  ga: Record<string, number>;
}

interface SeatChange {
  eventId: string;
  held: string[];
  released: string[];
  /** Seats bought at checkout; present only when some were. */
  sold?: string[];
  ga: Record<string, number>;
}

export interface LiveSeats {
  held: Set<string>;
  sold: Set<string>;
  ga: Record<string, number>;
  /** 'connecting' until the first snapshot, and again while reconnecting. */
  status: 'connecting' | 'live' | 'unavailable';
  /** Bumps on every change, for memoised rendering. */
  version: number;
}

type Data = Omit<LiveSeats, 'status' | 'version'>;

export function applyChange(state: Data, change: Omit<SeatChange, 'eventId'>): Data {
  const held = new Set(state.held);
  change.held.forEach((id) => held.add(id));
  change.released.forEach((id) => held.delete(id));
  let sold = state.sold;
  if (change.sold?.length) {
    sold = new Set(state.sold);
    for (const id of change.sold) {
      sold.add(id);
      held.delete(id);
    }
  }
  return { held, sold, ga: { ...state.ga, ...change.ga } };
}

/**
 * Live seat state for one event. Subscribes over Socket.IO, takes a snapshot,
 * then applies pushed changes. Changes that arrive before the snapshot are
 * buffered and replayed on top of it, so none are lost; re-subscribes (with a
 * fresh snapshot) after every reconnect.
 */
export function useLiveSeats(eventId: string): LiveSeats {
  const [state, setState] = useState<LiveSeats>({
    held: new Set(),
    sold: new Set(),
    ga: {},
    status: 'connecting',
    version: 0,
  });

  useEffect(() => {
    const socket = getSocket();
    let cancelled = false;
    let ready = false;
    let buffer: SeatChange[] = [];

    const onChange = (change: SeatChange) => {
      if (change.eventId !== eventId) return;
      if (!ready) {
        buffer.push(change);
        return;
      }
      setState((s) => ({ ...s, ...applyChange(s, change), version: s.version + 1 }));
    };

    const watch = () => {
      ready = false;
      buffer = [];
      socket.emit('event:watch', eventId, (res: { ok: boolean; state?: SeatState }) => {
        if (cancelled) return;
        if (!res?.ok || !res.state) {
          setState((s) => ({ ...s, status: 'unavailable' }));
          return;
        }
        let data: Data = {
          held: new Set(res.state.held),
          sold: new Set(res.state.sold),
          ga: res.state.ga,
        };
        for (const change of buffer) data = applyChange(data, change);
        buffer = [];
        ready = true;
        setState((s) => ({ ...data, status: 'live', version: s.version + 1 }));
      });
    };

    const onDisconnect = () => setState((s) => ({ ...s, status: 'connecting' }));

    socket.on('seats:changed', onChange);
    socket.on('connect', watch);
    socket.on('disconnect', onDisconnect);
    if (socket.connected) watch();

    return () => {
      cancelled = true;
      socket.off('seats:changed', onChange);
      socket.off('connect', watch);
      socket.off('disconnect', onDisconnect);
      socket.emit('event:unwatch', eventId);
    };
  }, [eventId]);

  return state;
}
