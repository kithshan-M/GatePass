import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../api/client';

export interface HeldSeat {
  id: string;
  section: string;
  row: string;
  number: number;
  accessible: boolean;
  tier: HeldTier | null;
  price: number;
}

export interface HeldStanding {
  sectionId: string;
  section: string;
  quantity: number;
  tier: HeldTier | null;
  unitPrice: number;
  price: number;
}

/** A held ticket's tier and price; `regularPrice` is set while an early-bird price applies. */
export interface HeldTier {
  id: string;
  name: string;
  price: number;
  regularPrice?: number;
  earlyBirdEndsAt?: string;
}

export interface Hold {
  eventId: string;
  seats: HeldSeat[];
  standing: HeldStanding[];
  ticketCount: number;
  subtotal: number;
  currency: string;
  maxTicketsPerOrder: number;
  /** When every held seat is released, unless checkout completes first. */
  expiresAt: string | null;
}

/**
 * The signed-in shopper's hold for an event. Mutations return the updated
 * hold from the API, so local state always matches the server.
 */
export function useMyHold(eventId: string, enabled: boolean) {
  const [hold, setHold] = useState<Hold | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setHold((await api<{ hold: Hold }>(`/events/${eventId}/hold`)).hold);
    } catch {
      setHold(null);
    }
  }, [eventId]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api<{ hold: Hold }>(`/events/${eventId}/hold`).then(
      (res) => !cancelled && setHold(res.hold),
      () => !cancelled && setHold(null),
    );
    return () => {
      cancelled = true;
    };
  }, [eventId, enabled]);

  // When the timer runs out the server releases everything; reflect that.
  useEffect(() => {
    if (!hold?.expiresAt) return;
    const ms = Date.parse(hold.expiresAt) - Date.now() + 500;
    const timer = setTimeout(() => void refresh(), Math.max(ms, 0));
    return () => clearTimeout(timer);
  }, [hold?.expiresAt, refresh]);

  const run = useCallback(async (request: () => Promise<{ hold: Hold }>) => {
    setBusy(true);
    setError(null);
    try {
      setHold((await request()).hold);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const base = `/events/${eventId}/hold`;
  return {
    hold,
    error,
    busy,
    clearError: () => setError(null),
    holdSeat: (seatId: string) =>
      run(() => api(`${base}/seats`, { method: 'POST', body: { seatIds: [seatId] } })),
    releaseSeat: (seatId: string) =>
      run(() => api(`${base}/seats/release`, { method: 'POST', body: { seatIds: [seatId] } })),
    setStanding: (sectionId: string, quantity: number) =>
      run(() => api(`${base}/standing/${sectionId}`, { method: 'PUT', body: { quantity } })),
    releaseAll: () => run(() => api(base, { method: 'DELETE' })),
  };
}
