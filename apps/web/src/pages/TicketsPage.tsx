import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Ticket } from '../api/types';
import { formatInZone } from '../lib/time';

interface EventGroup {
  eventId: string;
  event: Ticket['event'];
  tickets: Ticket[];
}

/** Tickets grouped by event, in the order the API returns them (soonest first). */
export function groupByEvent(tickets: Ticket[]): EventGroup[] {
  const groups = new Map<string, EventGroup>();
  for (const t of tickets) {
    const group = groups.get(t.eventId) ?? { eventId: t.eventId, event: t.event, tickets: [] };
    group.tickets.push(t);
    groups.set(t.eventId, group);
  }
  return [...groups.values()];
}

export function TicketStatus({ ticket }: { ticket: Pick<Ticket, 'status' | 'checkedInAt'> }) {
  if (ticket.status === 'void') return <span className="badge order--failed">Void</span>;
  if (ticket.checkedInAt) return <span className="badge">Used</span>;
  return <span className="badge order--paid">Valid</span>;
}

/** Upcoming events (not ended yet) first, then past ones, as of `now`. */
export function splitByTime(tickets: Ticket[], now: number) {
  const groups = groupByEvent(tickets);
  return {
    count: tickets.length,
    upcoming: groups.filter((g) => Date.parse(g.event.endsAt) > now),
    past: groups.filter((g) => Date.parse(g.event.endsAt) <= now),
  };
}

export function TicketsPage() {
  // Split when loaded, so rendering never reads the clock.
  const [tickets, setTickets] = useState<ReturnType<typeof splitByTime> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ tickets: Ticket[] }>('/tickets').then(
      (res) => !cancelled && setTickets(splitByTime(res.tickets, Date.now())),
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load your tickets.'),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (error)
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  if (!tickets) return <p className="muted">Loading…</p>;

  const { upcoming, past } = tickets;

  return (
    <>
      <h1>My tickets</h1>
      {tickets.count === 0 && (
        <p className="muted">
          You have no tickets yet. <Link to="/events">Find an event</Link>.
        </p>
      )}
      {upcoming.map((group) => (
        <EventTickets key={group.eventId} group={group} />
      ))}
      {past.length > 0 && (
        <>
          <h2 className="past-heading">Past events</h2>
          {past.map((group) => (
            <EventTickets key={group.eventId} group={group} past />
          ))}
        </>
      )}
      <p className="muted small">
        Looking for a receipt? <Link to="/orders">See your orders</Link>.
      </p>
    </>
  );
}

function EventTickets({ group, past = false }: { group: EventGroup; past?: boolean }) {
  return (
    <section className={`card${past ? ' is-past' : ''}`} aria-labelledby={`event-${group.eventId}`}>
      <h2 id={`event-${group.eventId}`}>
        <Link to={`/events/${group.eventId}`}>{group.event.title}</Link>
      </h2>
      <p className="muted">
        {formatInZone(group.event.startsAt, group.event.timezone)} · {group.event.venue}
      </p>
      <ul className="ticket-list">
        {group.tickets.map((ticket) => (
          <li key={ticket.id}>
            <Link to={`/tickets/${ticket.id}`} className="ticket-tile">
              <img
                src={`/api/v1/tickets/${ticket.id}/qr.svg`}
                alt=""
                width={72}
                height={72}
                loading="lazy"
                className="qr-thumb"
              />
              <span className="ticket-tile-text">
                <strong>{ticket.label}</strong>
                <span className="muted small">
                  {ticket.tierName ? `${ticket.tierName} · ` : ''}
                  {ticket.code}
                </span>
              </span>
              <TicketStatus ticket={ticket} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
