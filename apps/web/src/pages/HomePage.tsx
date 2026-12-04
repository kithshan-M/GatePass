import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api/client';
import type { CatalogResult, EventSummary } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { EventCard } from '../components/events';
import { useT } from '../i18n';
import type { MessageKey } from '../i18n/en';

/** Small line icons for the feature grid (24×24, drawn with the text colour). */
const ICONS: Record<string, ReactNode> = {
  seats: (
    <>
      <path d="M5 11V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v4" />
      <path d="M3 11h18v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      <path d="M6 17v2M18 17v2" />
    </>
  ),
  payments: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M3 10h18M7 15h3" />
    </>
  ),
  tickets: (
    <>
      <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" />
      <path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2" />
    </>
  ),
  door: (
    <>
      <path d="M9 12l2 2 4-4" />
      <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z" />
    </>
  ),
  dashboard: (
    <>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </>
  ),
  languages: (
    <>
      <path d="M4 5h9M8.5 3v2M6 5c0 4 3 7 7 8" />
      <path d="M11 5c0 4-3 7-7 8" />
      <path d="M13 21l4-9 4 9M14.5 18h5" />
    </>
  ),
};

const FEATURES = ['seats', 'payments', 'tickets', 'door', 'dashboard', 'languages'] as const;

function Icon({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}

/** Decorative: a ticket floating beside the headline. */
function TicketArt() {
  // A fixed pattern that reads as a QR code at a glance.
  const cells = '1110111101001011101110100110101011100101110111011010110110100101'.split('');
  return (
    <div className="hero-art" aria-hidden="true">
      <div className="hero-ticket hero-ticket--back" />
      <div className="hero-ticket">
        <div className="hero-ticket-top">
          <span className="hero-ticket-tag">LIVE · COLOMBO</span>
          <strong>Kandy Esala Nights</strong>
          <span>Sat 14 Feb · 7:30 PM</span>
        </div>
        <div className="hero-ticket-body">
          <div className="hero-qr">
            {cells.map((on, i) => (
              <i key={i} className={on === '1' ? 'on' : undefined} />
            ))}
          </div>
          <div className="hero-ticket-seat">
            <span>SEAT</span>
            <strong>VIP · A-12</strong>
            <span className="hero-ticket-ok">✓ Valid</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HomePage() {
  const { state, reload } = useAuth();
  const { t } = useT();
  const deleted = (useLocation().state as { accountDeleted?: boolean } | null)?.accountDeleted;
  const signedIn = state.status === 'authenticated';
  const [events, setEvents] = useState<EventSummary[] | null>(null);

  // Arrived from deleting the account: the session is gone, so catch up.
  useEffect(() => {
    if (deleted && signedIn) void reload().catch(() => undefined);
  }, [deleted, signedIn, reload]);

  useEffect(() => {
    let cancelled = false;
    api<CatalogResult>('/events?limit=3').then(
      (result) => !cancelled && setEvents(result.events),
      () => !cancelled && setEvents([]),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      {deleted && (
        <p className="success-panel" role="status">
          {t('home.deleted')}
        </p>
      )}
      <section className="landing-hero">
        <div className="landing-copy">
          <p className="eyebrow">{t('home.eyebrow')}</p>
          <h1>{t('home.title')}</h1>
          <p className="landing-lead">{t('home.lead')}</p>
          <div className="hero-actions">
            <Link to="/events" className="button">
              {t('common.browseEvents')}
            </Link>
            <Link to={signedIn ? '/orgs' : '/register'} className="button button--ghost">
              {signedIn ? t('home.goToOrgs') : t('home.startSelling')}
            </Link>
          </div>
        </div>
        <TicketArt />
      </section>

      {events && (
        <section className="landing-section" aria-labelledby="upcoming-heading">
          <div className="section-heading">
            <h2 id="upcoming-heading">{t('home.upcoming')}</h2>
            {events.length > 0 && <Link to="/events">{t('home.seeAll')} →</Link>}
          </div>
          {events.length === 0 ? (
            <p className="empty-state">{t('home.noEvents')}</p>
          ) : (
            <div className="event-grid">
              {events.map((event) => (
                <EventCard key={event.id} event={event} />
              ))}
            </div>
          )}
        </section>
      )}

      <section className="landing-section" aria-labelledby="features-heading">
        <div className="section-intro">
          <h2 id="features-heading">{t('home.featuresTitle')}</h2>
          <p className="muted">{t('home.featuresLead')}</p>
        </div>
        <ul className="feature-grid">
          {FEATURES.map((name) => (
            <li key={name} className="feature">
              <span className="feature-icon">
                <Icon name={name} />
              </span>
              <h3>{t(`feature.${name}.title` as MessageKey)}</h3>
              <p>{t(`feature.${name}.body` as MessageKey)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="cta-band">
        <div>
          <h2>{t('home.ctaTitle')}</h2>
          <p>{t('home.ctaBody')}</p>
        </div>
        <Link to={signedIn ? '/orgs' : '/register'} className="button button--light">
          {signedIn ? t('home.goToOrgs') : t('home.startSelling')}
        </Link>
      </section>
    </>
  );
}
