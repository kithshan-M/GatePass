import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Order, PublicEvent, Quote } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { TierLegend, tierColor } from '../components/events';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { formatMoney } from '../lib/money';
import { SeatMapCanvas, type SeatStatus } from './SeatMapCanvas';
import { useLiveSeats } from './useLiveSeats';
import { useMyHold, type Hold } from './useMyHold';
import { promoQuery, useQuote } from './useQuote';

/** Live seat selection for an event that is on sale. */
export function SeatPicker({ event }: { event: PublicEvent }) {
  const { state: auth } = useAuth();
  const signedIn = auth.status === 'authenticated';
  const location = useLocation();
  const live = useLiveSeats(event.id);
  const my = useMyHold(event.id, signedIn);
  const [askToSignIn, setAskToSignIn] = useState(false);
  const navigate = useNavigate();
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  /** Same key while the selection is unchanged, so retries return the same order. */
  const checkoutKey = useRef<{ key: string; selection: string } | null>(null);
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const { quote, promoError } = useQuote(event.id, my.hold, promoCode);

  /** Checks a code against the current selection before using it. */
  async function applyPromo(code: string): Promise<string | null> {
    try {
      await api<{ quote: Quote }>(`/events/${event.id}/quote${promoQuery(code)}`);
      setPromoCode(code.trim().toUpperCase());
      return null;
    } catch (err) {
      return err instanceof ApiError ? err.message : 'Could not check that code. Try again.';
    }
  }

  async function checkout() {
    if (!my.hold) return;
    const selection = JSON.stringify([
      my.hold.seats.map((s) => s.id),
      my.hold.standing.map((s) => [s.sectionId, s.quantity]),
      promoCode,
    ]);
    if (checkoutKey.current?.selection !== selection) {
      checkoutKey.current = { key: crypto.randomUUID(), selection };
    }
    setCheckingOut(true);
    setCheckoutError(null);
    try {
      const { order } = await api<{ order: Order }>(`/events/${event.id}/checkout`, {
        method: 'POST',
        headers: { 'Idempotency-Key': checkoutKey.current.key },
        body: promoCode ? { promoCode } : {},
      });
      navigate(`/orders/${order.id}`);
    } catch (err) {
      setCheckoutError(
        err instanceof ApiError ? err.message : 'Could not start checkout. Please try again.',
      );
      setCheckingOut(false);
    }
  }

  const mine = useMemo(() => new Set(my.hold?.seats.map((s) => s.id)), [my.hold]);
  const seatStatus = useCallback(
    (id: string): SeatStatus =>
      live.sold.has(id) ? 'sold' : mine.has(id) ? 'mine' : live.held.has(id) ? 'held' : 'available',
    [live.sold, live.held, mine],
  );

  const pick = (seatId: string) => {
    if (!signedIn) {
      setAskToSignIn(true);
      return;
    }
    if (my.busy) return;
    void (mine.has(seatId) ? my.releaseSeat(seatId) : my.holdSeat(seatId));
  };

  const standing = event.seatMap.sections.filter((s) => s.kind === 'ga');
  const tierOf = (sectionId: string) => event.tiers.find((t) => t.sectionIds.includes(sectionId));
  const myStanding = (sectionId: string) =>
    my.hold?.standing.find((s) => s.sectionId === sectionId)?.quantity ?? 0;
  const atLimit = (my.hold?.ticketCount ?? 0) >= event.maxTicketsPerOrder;

  return (
    <section className="card" aria-label="Choose your seats">
      <div className="page-header">
        <h2>Choose your seats</h2>
        <LiveStatus status={live.status} />
      </div>

      <div className="picker">
        <div className="editor-canvas">
          <SeatMapCanvas
            map={event.seatMap}
            sectionColor={tierColor(event.tiers)}
            seatStatus={seatStatus}
            onSeatPick={pick}
            statusVersion={`${live.version}:${[...mine].join(',')}`}
            standingLeft={live.status === 'live' ? live.ga : undefined}
          />
          <TierLegend tiers={event.tiers} currency={event.currency} />
          <ul className="legend" aria-label="Seat status">
            <li>
              <span className="swatch swatch--mine" aria-hidden="true" /> Your seats
            </li>
            <li>
              <span className="swatch swatch--held" aria-hidden="true" /> Taken
            </li>
          </ul>
        </div>

        <aside className="picker-panel">
          {askToSignIn && !signedIn && (
            <p className="notice" role="status">
              <Link to="/login" state={{ from: location.pathname }}>
                Sign in
              </Link>{' '}
              or{' '}
              <Link to="/register" state={{ from: location.pathname }}>
                create an account
              </Link>{' '}
              to pick seats.
            </p>
          )}
          {my.error && (
            <p className="alert" role="alert">
              {my.error}
            </p>
          )}

          {standing.length > 0 && (
            <div className="panel-section">
              <h3>Standing</h3>
              {standing.map((section) => {
                const qty = myStanding(section.id);
                const left = live.ga[section.id];
                const tier = tierOf(section.id);
                return (
                  <div key={section.id} className="stepper-row">
                    <div>
                      <strong>{section.name}</strong>
                      <div className="muted small">
                        {tier && <TierPrice tier={tier} currency={event.currency} />}
                        {left !== undefined && ` · ${left === 0 ? 'sold out' : `${left} left`}`}
                      </div>
                    </div>
                    <div className="stepper" role="group" aria-label={`${section.name} tickets`}>
                      <button
                        type="button"
                        aria-label={`One fewer ${section.name} ticket`}
                        disabled={!signedIn || my.busy || qty === 0}
                        onClick={() => void my.setStanding(section.id, qty - 1)}
                      >
                        −
                      </button>
                      <output aria-live="polite">{qty}</output>
                      <button
                        type="button"
                        aria-label={`One more ${section.name} ticket`}
                        disabled={my.busy || left === 0 || atLimit}
                        onClick={() =>
                          signedIn ? void my.setStanding(section.id, qty + 1) : setAskToSignIn(true)
                        }
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <HoldSummary
            hold={my.hold}
            busy={my.busy}
            onRelease={my.releaseSeat}
            onReleaseAll={my.releaseAll}
            onCheckout={() => void checkout()}
            checkingOut={checkingOut}
            checkoutError={checkoutError}
            quote={quote}
            promo={{
              code: promoCode,
              error: promoError,
              apply: applyPromo,
              remove: () => setPromoCode(null),
            }}
          />
          <p className="muted small">
            Pick up to {event.maxTicketsPerOrder} tickets. Click a seat again to let it go.
          </p>
        </aside>
      </div>
    </section>
  );
}

function LiveStatus({ status }: { status: 'connecting' | 'live' | 'unavailable' }) {
  const label = {
    connecting: 'Connecting…',
    live: 'Live',
    unavailable: 'Live updates unavailable',
  }[status];
  return (
    <span className={`live-status live-status--${status}`} role="status">
      {label}
    </span>
  );
}

function HoldSummary({
  hold,
  busy,
  onRelease,
  onReleaseAll,
  onCheckout,
  checkingOut,
  checkoutError,
  quote,
  promo,
}: {
  hold: Hold | null;
  busy: boolean;
  onRelease: (seatId: string) => Promise<boolean>;
  onReleaseAll: () => Promise<boolean>;
  onCheckout: () => void;
  checkingOut: boolean;
  checkoutError: string | null;
  quote: Quote | null;
  promo: {
    code: string | null;
    error: string | null;
    apply: (code: string) => Promise<string | null>;
    remove: () => void;
  };
}) {
  if (!hold || hold.ticketCount === 0) {
    return (
      <div className="panel-section">
        <h3>Your selection</h3>
        <p className="muted">No seats picked yet. Click an available seat on the map.</p>
      </div>
    );
  }
  return (
    <div className="panel-section">
      <h3>Your selection</h3>
      {hold.expiresAt && <Countdown expiresAt={hold.expiresAt} />}
      <ul className="hold-lines">
        {hold.seats.map((seat) => (
          <li key={seat.id}>
            <span>
              {seat.section} · Row {seat.row}, Seat {seat.number}
              {seat.accessible && <span className="muted"> · Accessible</span>}
            </span>
            <span>
              {seat.tier?.regularPrice !== undefined && (
                <span className="was-price">
                  {formatMoney(seat.tier.regularPrice, hold.currency)}
                </span>
              )}
              {formatMoney(seat.price, hold.currency)}
            </span>
            <button
              type="button"
              className="link-button"
              disabled={busy}
              aria-label={`Release ${seat.section} row ${seat.row} seat ${seat.number}`}
              onClick={() => void onRelease(seat.id)}
            >
              ✕
            </button>
          </li>
        ))}
        {hold.standing.map((s) => (
          <li key={s.sectionId}>
            <span>
              {s.quantity} × {s.section}
            </span>
            <span>{formatMoney(s.price, hold.currency)}</span>
            <span />
          </li>
        ))}
      </ul>
      <PromoField promo={promo} disabled={busy || checkingOut} />
      {quote ? (
        <PriceBreakdown
          pricing={quote.pricing}
          total={quote.total}
          currency={quote.currency}
          promoCode={quote.promo?.code}
          ticketCount={quote.ticketCount}
        />
      ) : (
        <p className="hold-total">
          <span>
            {hold.ticketCount} {hold.ticketCount === 1 ? 'ticket' : 'tickets'}
          </span>
          <strong>{formatMoney(hold.subtotal, hold.currency)}</strong>
        </p>
      )}
      {checkoutError && (
        <p className="alert" role="alert">
          {checkoutError}
        </p>
      )}
      <div className="form-actions">
        <button
          type="button"
          className="button"
          disabled={busy || checkingOut}
          onClick={onCheckout}
        >
          {checkingOut ? 'Starting checkout…' : 'Continue to checkout'}
        </button>
        <button
          type="button"
          className="link-button"
          disabled={busy || checkingOut}
          onClick={() => void onReleaseAll()}
        >
          Release all
        </button>
      </div>
    </div>
  );
}

/** A tier's price, with the regular one struck through while an early-bird price applies. */
function TierPrice({ tier, currency }: { tier: PublicEvent['tiers'][number]; currency: string }) {
  const now = tier.currentPrice ?? tier.price;
  if (now === 0) return <>Free</>;
  return (
    <>
      {now < tier.price && <span className="was-price">{formatMoney(tier.price, currency)}</span>}
      {formatMoney(now, currency)}
      {now < tier.price && <span className="early-bird"> early bird</span>}
    </>
  );
}

function PromoField({
  promo,
  disabled,
}: {
  promo: {
    code: string | null;
    error: string | null;
    apply: (code: string) => Promise<string | null>;
    remove: () => void;
  };
  disabled: boolean;
}) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  if (promo.code) {
    return (
      <p className="small">
        Promo code <strong>{promo.code}</strong>{' '}
        <button type="button" className="link-button" disabled={disabled} onClick={promo.remove}>
          Remove
        </button>
        {promo.error && (
          <span role="alert" className="field-error">
            {' '}
            {promo.error}
          </span>
        )}
      </p>
    );
  }
  return (
    <form
      className="promo-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!value.trim()) return;
        setChecking(true);
        const problem = await promo.apply(value);
        setChecking(false);
        setError(problem);
        if (!problem) setValue('');
      }}
    >
      <div className="field">
        <label htmlFor="promo-code">Promo code</label>
        <input
          id="promo-code"
          value={value}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'promo-code-error' : undefined}
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
      <button type="submit" className="button button--ghost" disabled={disabled || checking}>
        {checking ? 'Checking…' : 'Apply'}
      </button>
      {error && (
        <p id="promo-code-error" className="field-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

/** "Seats held for 9:41". Announced to screen readers once a minute, not every second. */
export function Countdown({
  expiresAt,
  label = 'Seats held for',
}: {
  expiresAt: string;
  label?: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Date.parse(expiresAt) - now);
  const minutes = Math.floor(left / 60000);
  const seconds = Math.floor((left % 60000) / 1000);
  const urgent = left < 60_000;
  return (
    <p className={`countdown${urgent ? ' countdown--urgent' : ''}`}>
      <span aria-hidden="true">
        {label} {minutes}:{String(seconds).padStart(2, '0')}
      </span>
      <span className="sr-only" aria-live="polite">
        {left === 0
          ? 'Time is up.'
          : `${label} ${minutes > 0 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : 'less than a minute'}.`}
      </span>
    </p>
  );
}
