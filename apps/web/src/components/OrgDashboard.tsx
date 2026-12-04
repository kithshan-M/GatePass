import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type { EventSummary, OrgReport, Role, VenueSummary } from '../api/types';
import { formatMoney } from '../lib/money';
import { formatTimeInZone } from '../lib/time';
import { Meter, StatTile } from './charts';
import { DateTile, PhaseBadge } from './events';

interface Data {
  events: EventSummary[];
  venues: VenueSummary[];
  /** Admins and owners only. */
  report: OrgReport | null;
}

const isManager = (role: Role) => role === 'owner' || role === 'admin';
const UPCOMING = new Set(['published', 'on_sale', 'sales_closed']);

/**
 * The organization at a glance: headline numbers, what's coming up, and the
 * next things to do. Staff see the upcoming events and their check-in.
 */
export function OrgDashboard({ orgId, role }: { orgId: string; role: Role }) {
  const manager = isManager(role);
  const [data, setData] = useState<Data | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api<{ events: EventSummary[] }>(`/orgs/${orgId}/events`).then((r) => r.events),
      api<{ venues: VenueSummary[] }>(`/orgs/${orgId}/venues`)
        .then((r) => r.venues)
        .catch(() => []),
      manager ? api<OrgReport>(`/orgs/${orgId}/reports`).catch(() => null) : null,
    ]).then(
      ([events, venues, report]) => !cancelled && setData({ events, venues, report }),
      () => !cancelled && setData({ events: [], venues: [], report: null }),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, manager]);

  if (!data) return <div className="dashboard-skeleton" aria-busy="true" />;

  const { events, venues, report } = data;
  const upcoming = events
    .filter((e) => UPCOMING.has(e.phase))
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const drafts = events.filter((e) => e.phase === 'draft').length;
  const sales = new Map(report?.events.map((e) => [e.id, e]) ?? []);
  const checkedIn = report?.events.reduce((n, e) => n + e.checkedIn, 0) ?? 0;
  const sold = report?.totals.ticketsSold ?? 0;

  const steps = [
    {
      done: venues.length > 0,
      label: 'Add a venue and draw its seat map',
      to: `/orgs/${orgId}/venues`,
    },
    { done: events.length > 0, label: 'Create your first event', to: `/orgs/${orgId}/events` },
    {
      done: events.some((e) => e.phase !== 'draft'),
      label: 'Publish it so people can buy tickets',
      to: `/orgs/${orgId}/events`,
    },
  ];
  const gettingStarted = manager && steps.some((s) => !s.done);

  return (
    <div className="dashboard">
      {manager && report && (
        <div className="stat-row">
          <StatTile
            hero
            label="Revenue"
            value={
              report.totals.revenue.length === 0
                ? formatMoney(0, events[0]?.currency ?? 'LKR')
                : formatMoney(report.totals.revenue[0]!.amount, report.totals.revenue[0]!.currency)
            }
            detail={
              report.totals.revenue.length > 1
                ? `+ ${report.totals.revenue.length - 1} more currencies`
                : `${report.totals.orders.toLocaleString()} orders`
            }
          />
          <StatTile label="Tickets sold" value={sold.toLocaleString()} />
          <StatTile
            label="Upcoming events"
            value={upcoming.length.toLocaleString()}
            detail={drafts > 0 ? `${drafts} draft${drafts === 1 ? '' : 's'}` : undefined}
          />
          <StatTile
            label="Checked in"
            value={sold === 0 ? '—' : `${Math.round((checkedIn / sold) * 100)}%`}
            detail={
              sold === 0 ? undefined : `${checkedIn.toLocaleString()} of ${sold.toLocaleString()}`
            }
          />
        </div>
      )}

      {gettingStarted && (
        <section className="card getting-started" aria-labelledby="start-heading">
          <h2 id="start-heading">Get set up</h2>
          <ol className="steps">
            {steps.map((step) => (
              <li key={step.label} className={step.done ? 'is-done' : undefined}>
                <span className="step-mark" aria-hidden="true">
                  {step.done ? '✓' : ''}
                </span>
                {step.done ? <span>{step.label}</span> : <Link to={step.to}>{step.label}</Link>}
                {step.done && <span className="sr-only"> (done)</span>}
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className={manager ? 'dashboard-grid' : undefined}>
        <section className="card" aria-labelledby="upcoming-heading">
          <div className="card-heading">
            <h2 id="upcoming-heading">Upcoming events</h2>
            <Link to={`/orgs/${orgId}/events`}>All events →</Link>
          </div>
          {upcoming.length === 0 ? (
            <p className="empty-state">
              Nothing published yet.{' '}
              {manager && <Link to={`/orgs/${orgId}/events`}>Create an event</Link>}
            </p>
          ) : (
            <ul className="upcoming-list">
              {upcoming.slice(0, 5).map((event) => {
                const stats = sales.get(event.id);
                return (
                  <li key={event.id} className={`category--${event.category}`}>
                    <DateTile iso={event.startsAt} timeZone={event.venue.timezone} />
                    <div className="upcoming-main">
                      <div className="upcoming-title">
                        <Link to={`/orgs/${orgId}/events/${event.id}`}>{event.title}</Link>
                        <PhaseBadge phase={event.phase} />
                      </div>
                      <p className="muted small">
                        {formatTimeInZone(event.startsAt, event.venue.timezone)} ·{' '}
                        {event.venue.name}
                      </p>
                      {stats && (
                        <Meter
                          label={`${event.title} tickets sold`}
                          value={stats.ticketsSold}
                          max={stats.capacity}
                        />
                      )}
                    </div>
                    <div className="upcoming-actions">
                      <Link
                        className="button button--ghost button--small"
                        to={`/orgs/${orgId}/events/${event.id}/check-in`}
                      >
                        Check-in
                      </Link>
                      {manager && (
                        <Link
                          className="button button--ghost button--small"
                          to={`/orgs/${orgId}/events/${event.id}/report`}
                        >
                          Report
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {manager && (
          <section className="card" aria-labelledby="actions-heading">
            <h2 id="actions-heading">Quick actions</h2>
            <div className="quick-actions">
              <QuickAction to={`/orgs/${orgId}/events`} icon="+" title="New event">
                Draft it, price the tiers, publish.
              </QuickAction>
              <QuickAction to={`/orgs/${orgId}/venues`} icon="▦" title="Venues">
                {venues.length === 0
                  ? 'Add your first venue.'
                  : `${venues.length} venue${venues.length === 1 ? '' : 's'} and their seat maps.`}
              </QuickAction>
              <QuickAction to={`/orgs/${orgId}/promo-codes`} icon="%" title="Promo codes">
                Discounts for early fans or partners.
              </QuickAction>
              <QuickAction to={`/orgs/${orgId}/payouts`} icon="₨" title="Payouts">
                What you've earned and where it goes.
              </QuickAction>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function QuickAction({
  to,
  icon,
  title,
  children,
}: {
  to: string;
  icon: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Link to={to} className="quick-action">
      <span className="quick-action-icon" aria-hidden="true">
        {icon}
      </span>
      <span>
        <strong>{title}</strong>
        <span className="muted small">{children}</span>
      </span>
    </Link>
  );
}
