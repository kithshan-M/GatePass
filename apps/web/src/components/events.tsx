import { Link } from 'react-router';
import type { EventPhase, EventSummary, Tier } from '../api/types';
import { defaultI18n, useT, type I18n } from '../i18n';
import { formatMoney } from '../lib/money';
import { formatDayInZone, formatTimeInZone } from '../lib/time';

export function PhaseBadge({ phase }: { phase: EventPhase }) {
  const { t } = useT();
  return <span className={`badge phase--${phase}`}>{t(`phase.${phase}`)}</span>;
}

export function priceLabel(
  event: Pick<EventSummary, 'priceRange' | 'currency'>,
  { t, intlLocale }: Pick<I18n, 't' | 'intlLocale'> = defaultI18n,
): string | null {
  const range = event.priceRange;
  if (!range) return null;
  if (range.max === 0) return t('common.free');
  if (range.min === range.max) return formatMoney(range.min, event.currency, intlLocale);
  return t('event.from', { price: formatMoney(range.min, event.currency, intlLocale) });
}

/** Day and start time, in the venue's time zone. */
export function EventWhen({ event }: { event: Pick<EventSummary, 'startsAt' | 'venue'> }) {
  const tz = event.venue.timezone;
  const { intlLocale } = useT();
  return (
    <time dateTime={event.startsAt}>
      {formatDayInZone(event.startsAt, tz, intlLocale)} ·{' '}
      {formatTimeInZone(event.startsAt, tz, intlLocale)}
    </time>
  );
}

/** The event's day as a calendar tile, in the venue's time zone. */
export function DateTile({ iso, timeZone }: { iso: string; timeZone: string }) {
  const { intlLocale } = useT();
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(intlLocale, { timeZone, ...options }).format(new Date(iso));
  return (
    <span className="date-tile" aria-hidden="true">
      <span className="date-tile-month">{part({ month: 'short' })}</span>
      <span className="date-tile-day">{part({ day: 'numeric' })}</span>
    </span>
  );
}

export function EventCard({ event }: { event: EventSummary }) {
  const i18n = useT();
  const { t } = i18n;
  const price = priceLabel(event, i18n);
  return (
    <article className={`event-card category--${event.category}`}>
      <div className="event-card-art">
        <DateTile iso={event.startsAt} timeZone={event.venue.timezone} />
        {event.phase !== 'on_sale' && <PhaseBadge phase={event.phase} />}
      </div>
      <div className="event-card-body">
        <p className="event-card-meta">
          <span>{t(`category.${event.category}`)}</span>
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
          {event.organizer && (
            <span className="muted small">{t('event.by', { name: event.organizer.name })}</span>
          )}
        </p>
      </div>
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
  const { t, intlLocale } = useT();
  const money = (minor: number) => formatMoney(minor, currency, intlLocale);
  return (
    <ul className="legend tier-legend" aria-label={t('event.priceTiers')}>
      {tiers.map((tier, i) => (
        <li key={tier.id}>
          <span className={`swatch seatmap-color-${i % 6}`} aria-hidden="true" />
          {tier.name} ·{' '}
          {(tier.currentPrice ?? tier.price) < tier.price ? (
            <>
              <span className="was-price">{money(tier.price)}</span>
              {money(tier.currentPrice!)}
              <span className="early-bird">
                {' '}
                {t('event.earlyBirdUntil', {
                  date: new Intl.DateTimeFormat(intlLocale, {
                    day: 'numeric',
                    month: 'short',
                  }).format(new Date(tier.earlyBird!.endsAt)),
                })}
              </span>
            </>
          ) : tier.price === 0 ? (
            t('common.free')
          ) : (
            money(tier.price)
          )}
        </li>
      ))}
    </ul>
  );
}
