import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { PublicEvent } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { TierLegend, tierColor } from '../components/events';
import { formatMoney } from '../lib/money';
import { SeatMapCanvas, type SeatStatus } from './SeatMapCanvas';
import { useLiveSeats } from './useLiveSeats';
import { useMyHold, type Hold } from './useMyHold';

/** Live seat selection for an event that is on sale. */
export function SeatPicker({ event }: { event: PublicEvent }) {
  const { state: auth } = useAuth();
  const signedIn = auth.status === 'authenticated';
  const location = useLocation();
  const live = useLiveSeats(event.id);
  const my = useMyHold(event.id, signedIn);
  const [askToSignIn, setAskToSignIn] = useState(false);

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
                        {tier &&
                          (tier.price === 0 ? 'Free' : formatMoney(tier.price, event.currency))}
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
}: {
  hold: Hold | null;
  busy: boolean;
  onRelease: (seatId: string) => Promise<boolean>;
  onReleaseAll: () => Promise<boolean>;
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
            <span>{formatMoney(seat.price, hold.currency)}</span>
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
      <p className="hold-total">
        <span>
          {hold.ticketCount} {hold.ticketCount === 1 ? 'ticket' : 'tickets'}
        </span>
        <strong>{formatMoney(hold.subtotal, hold.currency)}</strong>
      </p>
      <div className="form-actions">
        <button type="button" className="button" disabled title="Checkout is not available yet">
          Continue to checkout
        </button>
        <button
          type="button"
          className="link-button"
          disabled={busy}
          onClick={() => void onReleaseAll()}
        >
          Release all
        </button>
      </div>
      <p className="muted small">Checkout is not available yet.</p>
    </div>
  );
}

/** "Seats held for 9:41". Announced to screen readers once a minute, not every second. */
export function Countdown({ expiresAt }: { expiresAt: string }) {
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
        Seats held for {minutes}:{String(seconds).padStart(2, '0')}
      </span>
      <span className="sr-only" aria-live="polite">
        {left === 0
          ? 'Your seats have been released.'
          : `Seats held for ${minutes > 0 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : 'less than a minute'}.`}
      </span>
    </p>
  );
}
