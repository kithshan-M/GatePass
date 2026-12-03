import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { PublicEvent } from '../api/types';
import { PhaseBadge, TierLegend, tierColor } from '../components/events';
import { useT } from '../i18n';
import { formatMoney } from '../lib/money';
import { formatInZone, formatTimeInZone } from '../lib/time';
import { SeatMapCanvas } from '../seatmap/SeatMapCanvas';
import { SeatPicker } from '../seatmap/SeatPicker';

type State =
  | { status: 'loading' }
  | { status: 'error'; notFound: boolean }
  | { status: 'ready'; event: PublicEvent };

export function PublicEventPage() {
  const { eventId = '' } = useParams();
  const { t, intlLocale } = useT();
  const [state, setState] = useState<State>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api<{ event: PublicEvent }>(`/events/${eventId}`).then(
      ({ event }) => !cancelled && setState({ status: 'ready', event }),
      (err: unknown) =>
        !cancelled &&
        setState({ status: 'error', notFound: err instanceof ApiError && err.status === 404 }),
    );
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  if (state.status === 'loading') return <p className="muted">{t('common.loading')}</p>;
  if (state.status === 'error') {
    return (
      <>
        <p className="alert" role="alert">
          {state.notFound ? t('event.notFound') : t('event.loadError')}
        </p>
        <Link to="/events">{t('common.browseEvents')}</Link>
      </>
    );
  }

  const { event } = state;
  const tz = event.venue.timezone;

  return (
    <>
      <p className="breadcrumb">
        <Link to="/events">{t('event.allEvents')}</Link>
      </p>
      <header className="event-hero">
        <p className="muted">
          {t('event.categoryBy', {
            category: t(`category.${event.category}`),
            organizer: event.organizer.name,
          })}
        </p>
        <h1>{event.title}</h1>
        <p>
          <strong>{formatInZone(event.startsAt, tz, intlLocale)}</strong> –{' '}
          {formatTimeInZone(event.endsAt, tz, intlLocale)}
        </p>
        <p className="muted">
          {event.venue.name}, {event.venue.city}, {event.venue.country}
        </p>
        <PhaseBadge phase={event.phase} />
      </header>

      <SalesStatus event={event} />

      {event.description && (
        <section className="card">
          <h2>{t('event.about')}</h2>
          <p className="prose">{event.description}</p>
        </section>
      )}

      <section className="card">
        <h2>{t('event.tickets')}</h2>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('event.tier')}</th>
              <th scope="col">{t('event.price')}</th>
              <th scope="col">{t('event.capacity')}</th>
            </tr>
          </thead>
          <tbody>
            {event.tiers.map((tier) => (
              <tr key={tier.id}>
                <td>
                  {tier.name}
                  {tier.description && <div className="muted small">{tier.description}</div>}
                </td>
                <td>
                  {tier.price === 0
                    ? t('common.free')
                    : formatMoney(tier.price, event.currency, intlLocale)}
                </td>
                <td>{tier.capacity.toLocaleString(intlLocale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">{t('event.maxPerOrder', { count: event.maxTicketsPerOrder })}</p>
      </section>

      {event.phase === 'on_sale' ? (
        <SeatPicker event={event} />
      ) : (
        <section className="card">
          <h2>{t('event.seatMap')}</h2>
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
  const { t, intlLocale } = useT();
  const tz = event.venue.timezone;
  const when = (iso: string) => formatInZone(iso, tz, intlLocale);
  switch (event.phase) {
    case 'cancelled':
      return (
        <p className="alert" role="status">
          {t('event.cancelled', { reason: event.cancelReason ?? '' })}
        </p>
      );
    case 'published':
      return (
        <p className="notice">
          {t('event.onSaleFrom', {
            when: event.salesStartAt ? when(event.salesStartAt) : t('event.soon'),
          })}
        </p>
      );
    case 'on_sale':
      return (
        <p className="notice">
          {t('event.onSaleUntil', {
            when: event.salesEndAt ? when(event.salesEndAt) : t('event.untilStart'),
          })}
        </p>
      );
    case 'sales_closed':
      return <p className="notice">{t('event.salesClosed')}</p>;
    case 'ended':
      return <p className="notice">{t('event.ended')}</p>;
    default:
      return null;
  }
}
