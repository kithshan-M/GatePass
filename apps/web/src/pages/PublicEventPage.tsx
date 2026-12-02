import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { CATEGORIES, type PublicEvent } from '../api/types';
import { PhaseBadge, TierLegend, tierColor } from '../components/events';
import { formatMoney } from '../lib/money';
import { formatInZone, formatTimeInZone } from '../lib/time';
import { SeatMapCanvas } from '../seatmap/SeatMapCanvas';
import { SeatPicker } from '../seatmap/SeatPicker';

type State =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; event: PublicEvent };

export function PublicEventPage() {
  const { eventId = '' } = useParams();
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api<{ event: PublicEvent }>(`/events/${eventId}`).then(
      ({ event }) => !cancelled && setState({ status: 'ready', event }),
      (err: unknown) =>
        !cancelled &&
        setState({
          status: 'error',
          message:
            err instanceof ApiError && err.status === 404
              ? 'This event does not exist.'
              : 'Could not load this event.',
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  if (state.status === 'loading') return <p className="muted">Loading…</p>;
  if (state.status === 'error') {
    return (
      <>
        <p className="alert" role="alert">
          {state.message}
        </p>
        <Link to="/events">Browse events</Link>
      </>
    );
  }

  const { event } = state;
  const tz = event.venue.timezone;

  return (
    <>
      <p className="breadcrumb">
        <Link to="/events">← All events</Link>
      </p>
      <header className="event-hero">
        <p className="muted">
          {CATEGORIES[event.category]} · by {event.organizer.name}
        </p>
        <h1>{event.title}</h1>
        <p>
          <strong>{formatInZone(event.startsAt, tz)}</strong> – {formatTimeInZone(event.endsAt, tz)}
        </p>
        <p className="muted">
          {event.venue.name}, {event.venue.city}, {event.venue.country}
        </p>
        <PhaseBadge phase={event.phase} />
      </header>

      <SalesStatus event={event} />

      {event.description && (
        <section className="card">
          <h2>About</h2>
          <p className="prose">{event.description}</p>
        </section>
      )}

      <section className="card">
        <h2>Tickets</h2>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Tier</th>
              <th scope="col">Price</th>
              <th scope="col">Capacity</th>
            </tr>
          </thead>
          <tbody>
            {event.tiers.map((tier) => (
              <tr key={tier.id}>
                <td>
                  {tier.name}
                  {tier.description && <div className="muted small">{tier.description}</div>}
                </td>
                <td>{tier.price === 0 ? 'Free' : formatMoney(tier.price, event.currency)}</td>
                <td>{tier.capacity.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Up to {event.maxTicketsPerOrder} tickets per order.</p>
      </section>

      {event.phase === 'on_sale' ? (
        <SeatPicker event={event} />
      ) : (
        <section className="card">
          <h2>Seat map</h2>
          <div className="editor-canvas">
            <SeatMapCanvas map={event.seatMap} sectionColor={tierColor(event.tiers)} />
            <TierLegend tiers={event.tiers} currency={event.currency} />
          </div>
        </section>
      )}
    </>
  );
}

function SalesStatus({ event }: { event: PublicEvent }) {
  const tz = event.venue.timezone;
  switch (event.phase) {
    case 'cancelled':
      return (
        <p className="alert" role="status">
          This event has been cancelled. {event.cancelReason}
        </p>
      );
    case 'published':
      return (
        <p className="notice">
          Tickets go on sale {event.salesStartAt ? formatInZone(event.salesStartAt, tz) : 'soon'}.
        </p>
      );
    case 'on_sale':
      return (
        <p className="notice">
          Tickets are on sale until{' '}
          {event.salesEndAt ? formatInZone(event.salesEndAt, tz) : 'the event starts'}.
        </p>
      );
    case 'sales_closed':
      return <p className="notice">Ticket sales have closed.</p>;
    case 'ended':
      return <p className="notice">This event has ended.</p>;
    default:
      return null;
  }
}
