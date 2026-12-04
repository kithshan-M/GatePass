import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../api/client';
import {
  CATEGORIES,
  type Category,
  type EventStatus,
  type EventSummary,
  type OrgEvent,
  type VenueSummary,
} from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { DateTile, EventWhen, PhaseBadge, priceLabel } from '../components/events';
import { Field } from '../components/Field';
import { OrgNav } from '../components/OrgNav';
import { useFormError } from '../components/useFormError';
import { COMMON_CURRENCIES } from '../lib/money';
import { zonedInputToIso } from '../lib/time';

const FILTERS: { value: EventStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Drafts' },
  { value: 'published', label: 'Published' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function OrgEventsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as EventStatus | '';
  const [events, setEvents] = useState<EventSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ events: EventSummary[] }>(
      `/orgs/${orgId}/events${status ? `?status=${status}` : ''}`,
    ).then(
      (res) => !cancelled && setEvents(res.events),
      (err: unknown) =>
        !cancelled && setError(err instanceof ApiError ? err.message : 'Could not load events.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, status]);

  if (org.status === 'error')
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  if (org.status === 'loading') return <p className="muted">Loading…</p>;

  return (
    <>
      <OrgNav orgId={orgId} orgName={org.org.name} role={org.role} />
      <div className="page-header">
        <h2>Events</h2>
        <div className="segmented" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={status === f.value}
              className={status === f.value ? 'is-active' : undefined}
              onClick={() => setParams(f.value ? { status: f.value } : {})}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {events === null && !error && <p className="muted">Loading events…</p>}
      {events?.length === 0 && <p className="muted">No events here yet.</p>}
      {events && events.length > 0 && (
        <ul className="list event-rows">
          {events.map((event) => (
            <li key={event.id} className={`category--${event.category}`}>
              <DateTile iso={event.startsAt} timeZone={event.venue.timezone} />
              <div className="event-row-text">
                <Link to={`/orgs/${orgId}/events/${event.id}`}>{event.title}</Link>
                <div className="muted small">
                  <EventWhen event={event} /> · {event.venue.name}
                  {priceLabel(event) ? ` · ${priceLabel(event)}` : ''}
                </div>
              </div>
              <PhaseBadge phase={event.phase} />
            </li>
          ))}
        </ul>
      )}

      {canManage(org.role) && <CreateEvent orgId={orgId} />}
    </>
  );
}

function CreateEvent({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const [venues, setVenues] = useState<VenueSummary[] | null>(null);
  const [form, setForm] = useState({
    title: '',
    venueId: '',
    category: 'music' as Category,
    startsAt: '',
    endsAt: '',
    currency: 'LKR',
  });
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  useEffect(() => {
    let cancelled = false;
    api<{ venues: VenueSummary[] }>(`/orgs/${orgId}/venues`)
      .then(
        (res) => res.venues,
        () => [],
      )
      .then((list) => {
        if (cancelled) return;
        setVenues(list);
        setForm((f) => (f.venueId || !list[0] ? f : { ...f, venueId: list[0].id }));
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  const venue = venues?.find((v) => v.id === form.venueId);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!venue) return;
    setSubmitting(true);
    formError.clear();
    try {
      const { event: created } = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events`, {
        method: 'POST',
        body: {
          title: form.title,
          venueId: form.venueId,
          category: form.category,
          currency: form.currency,
          // Times are typed in the venue's time zone.
          startsAt: zonedInputToIso(form.startsAt, venue.timezone),
          endsAt: zonedInputToIso(form.endsAt, venue.timezone),
        },
      });
      navigate(`/orgs/${orgId}/events/${created.id}`);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  if (venues === null) return null;
  if (venues.length === 0) {
    return (
      <section className="card">
        <h2>New event</h2>
        <p className="muted">
          Events take place at a venue. <Link to={`/orgs/${orgId}/venues`}>Add a venue</Link> first.
        </p>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>New event</h2>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label="Title"
          value={form.title}
          onChange={set('title')}
          error={formError.field('title')}
          required
        />
        <div className="field-pair">
          <div className="field">
            <label htmlFor="new-event-venue">Venue</label>
            <select id="new-event-venue" value={form.venueId} onChange={set('venueId')}>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.city})
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="new-event-category">Category</label>
            <select id="new-event-category" value={form.category} onChange={set('category')}>
              {Object.entries(CATEGORIES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field-pair">
          <Field
            label="Starts"
            type="datetime-local"
            value={form.startsAt}
            onChange={set('startsAt')}
            error={formError.field('startsAt')}
            required
          />
          <Field
            label="Ends"
            type="datetime-local"
            value={form.endsAt}
            onChange={set('endsAt')}
            error={formError.field('endsAt')}
            required
          />
        </div>
        {venue && (
          <p className="hint">Times are in the venue&apos;s time zone, {venue.timezone}.</p>
        )}
        <div className="field">
          <label htmlFor="new-event-currency">Currency</label>
          <select id="new-event-currency" value={form.currency} onChange={set('currency')}>
            {COMMON_CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <button type="submit" className="button" disabled={submitting || !venue}>
          {submitting ? 'Creating…' : 'Create draft'}
        </button>
      </form>
    </section>
  );
}
