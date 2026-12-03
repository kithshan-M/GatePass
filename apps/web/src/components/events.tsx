import { Link } from 'react-router';
import { CATEGORIES, type EventPhase, type EventSummary, type Tier } from '../api/types';
import { formatMoney } from '../lib/money';
import { formatDayInZone, formatTimeInZone } from '../lib/time';

const PHASE_LABELS: Record<EventPhase, string> = {
  draft: 'Draft',
  published: 'Announced',
  on_sale: 'On sale',
  sales_closed: 'Sales closed',
  ended: 'Ended',
  cancelled: 'Cancelled',
};

export function PhaseBadge({ phase }: { phase: EventPhase }) {
  return <span className={`badge phase--${phase}`}>{PHASE_LABELS[phase]}</span>;
}

export function priceLabel(event: Pick<EventSummary, 'priceRange' | 'currency'>): string | null {
  const range = event.priceRange;
  if (!range) return null;
  if (range.max === 0) return 'Free';
  if (range.min === range.max) return formatMoney(range.min, event.currency);
  return `From ${formatMoney(range.min, event.currency)}`;
}

/** Day and start time, in the venue's time zone. */
export function EventWhen({ event }: { event: Pick<EventSummary, 'startsAt' | 'venue'> }) {
  const tz = event.venue.timezone;
  return (
    <time dateTime={event.startsAt}>
      {formatDayInZone(event.startsAt, tz)} · {formatTimeInZone(event.startsAt, tz)}
    </time>
  );
}

export function EventCard({ event }: { event: EventSummary }) {
  const price = priceLabel(event);
  return (
    <article className="event-card">
      <p className="event-card-meta">
        <span>{CATEGORIES[event.category]}</span>
        {event.phase !== 'on_sale' && <PhaseBadge phase={event.phase} />}
      </p>
      <h3>
        <Link to={`/events/${event.id}`}>{event.title}</Link>
      </h3>
      <p className="event-card-when">
        <EventWhen event={event} />
      </p>
      <p className="muted small">
        {event.venue.name}, {event.venue.city}
      </p>
      <p className="event-card-footer">
        {price && <strong>{price}</strong>}
        {event.organizer && <span className="muted small">by {event.organizer.name}</span>}
      </p>
    </article>
  );
}

/** Palette index for a section, by the tier it belongs to. */
export function tierColor(tiers: Pick<Tier, 'sectionIds'>[]) {
  const bySection = new Map<string, number>();
  tiers.forEach((tier, i) => tier.sectionIds.forEach((id) => bySection.set(id, i)));
  return (section: { id: string }) => bySection.get(section.id) ?? null;
}

export function TierLegend({ tiers, currency }: { tiers: Tier[]; currency: string }) {
  return (
    <ul className="legend tier-legend" aria-label="Price tiers">
      {tiers.map((tier, i) => (
        <li key={tier.id}>
          <span className={`swatch seatmap-color-${i % 6}`} aria-hidden="true" />
          {tier.name} ·{' '}
          {(tier.currentPrice ?? tier.price) < tier.price ? (
            <>
              <span className="was-price">{formatMoney(tier.price, currency)}</span>
              {formatMoney(tier.currentPrice!, currency)}
              <span className="early-bird">
                {' '}
                early bird until{' '}
                {new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(
                  new Date(tier.earlyBird!.endsAt),
                )}
              </span>
            </>
          ) : tier.price === 0 ? (
            'Free'
          ) : (
            formatMoney(tier.price, currency)
          )}
        </li>
      ))}
    </ul>
  );
}
