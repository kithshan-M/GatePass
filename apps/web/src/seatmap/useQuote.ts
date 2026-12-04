import { useEffect, useState } from 'react';
import { ApiError, api } from '../api/client';
import type { Quote } from '../api/types';
import type { Hold } from './useMyHold';

/**
 * The price of the current selection, with fees, tax and an applied promo
 * code: re-quoted whenever the selection or the code changes. A code that
 * stops working (used up meanwhile) comes back as `promoError`.
 */
export function useQuote(eventId: string, hold: Hold | null, promoCode: string | null) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [promoError, setPromoError] = useState<string | null>(null);
  const selection =
    hold && hold.ticketCount > 0
      ? JSON.stringify([
          hold.seats.map((s) => [s.id, s.price]),
          hold.standing.map((s) => [s.sectionId, s.quantity, s.price]),
        ])
      : null;

  useEffect(() => {
    if (!selection) return;
    let cancelled = false;
    api<{ quote: Quote }>(`/events/${eventId}/quote${promoQuery(promoCode)}`).then(
      ({ quote: next }) => {
        if (cancelled) return;
        setQuote(next);
        setPromoError(null);
      },
      (err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.fieldError('promoCode')) setPromoError(err.message);
        setQuote(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [eventId, selection, promoCode]);

  return { quote: selection ? quote : null, promoError };
}

export const promoQuery = (code: string | null) =>
  code ? `?promoCode=${encodeURIComponent(code)}` : '';
