import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import { CATEGORIES, type Category, type OrgEvent } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { DateTile, PhaseBadge } from '../components/events';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { formatInZone, isoToZonedInput, zonedInputToIso } from '../lib/time';
import { TierEditor } from '../seatmap/TierEditor';

type Loaded = { event: OrgEvent } | { error: string };

async function fetchEvent(orgId: string, eventId: string): Promise<Loaded> {
  try {
    return await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${eventId}`);
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Could not load this event.' };
  }
}

export function OrgEventPage() {
  const { orgId = '', eventId = '' } = useParams();
  const org = useOrg(orgId);
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Bumped to remount forms with fresh server data. */
  const [version, setVersion] = useState(0);
  const [actionError, setActionError] = useState<ApiError | string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchEvent(orgId, eventId).then((r) => !cancelled && setLoaded(r));
    return () => {
      cancelled = true;
    };
  }, [orgId, eventId]);

  const replace = useCallback((event: OrgEvent) => {
    setLoaded({ event });
    setVersion((v) => v + 1);
  }, []);

  if (org.status === 'error')
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  if (loaded && 'error' in loaded)
    return (
      <p className="alert" role="alert">
        {loaded.error}
      </p>
    );
  if (org.status === 'loading' || !loaded) return <p className="muted">Loading…</p>;

  const { event } = loaded;
  const manage = canManage(org.role);
  const isDraft = event.status === 'draft';
  const tz = event.venue.timezone;

  async function act(action: () => Promise<void>) {
    setActionError(null);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof ApiError ? err : 'Something went wrong.');
    }
  }

  const publish = () =>
    act(async () => {
      const res = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${eventId}/publish`, {
        method: 'POST',
      });
      replace(res.event);
      setNotice('Published. The event is now listed publicly.');
    });

  const cancelEvent = () => {
    const reason = window.prompt(
      'Cancel this event? Every paid order will be refunded in full and buyers emailed. ' +
        'This cannot be undone.\n\nWhy is it cancelled? Attendees will see this.',
    );
    if (!reason) return;
    void act(async () => {
      const res = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${eventId}/cancel`, {
        method: 'POST',
        body: { reason },
      });
      replace(res.event);
    });
  };

  const deleteDraft = () => {
    if (!window.confirm(`Delete the draft "${event.title}"?`)) return;
    void act(async () => {
      await api(`/orgs/${orgId}/events/${eventId}`, { method: 'DELETE' });
      navigate(`/orgs/${orgId}/events`);
    });
  };

  const syncSeatMap = () =>
    act(async () => {
      const res = await api<{ event: OrgEvent; removedSectionIds: string[] }>(
        `/orgs/${orgId}/events/${eventId}/sync-seat-map`,
        { method: 'POST' },
      );
      replace(res.event);
      setNotice(
        res.removedSectionIds.length > 0
          ? `Seat map updated. Sections no longer in the venue were removed from their tiers: ${res.removedSectionIds.join(', ')}.`
          : 'Seat map updated from the venue.',
      );
    });

  const capacity = event.tiers.reduce((n, t) => n + t.capacity, 0);
  const salesWindow =
    event.salesStartAt || event.salesEndAt
      ? `${event.salesStartAt ? formatInZone(event.salesStartAt, tz) : 'On publishing'} → ${
          event.salesEndAt ? formatInZone(event.salesEndAt, tz) : 'when it starts'
        }`
      : 'From publishing until it starts';

  return (
    <>
      <p className="breadcrumb">
        <Link to={`/orgs/${orgId}/events`}>← {org.org.name} events</Link>
      </p>

      <header className={`event-admin-hero category--${event.category}`}>
        <div className="event-admin-art" aria-hidden="true">
          <DateTile iso={event.startsAt} timeZone={tz} />
        </div>
        <div className="event-admin-title">
          <p className="event-admin-kicker">
            {CATEGORIES[event.category]} · <PhaseBadge phase={event.phase} />
          </p>
          <h1>{event.title}</h1>
          <p className="muted">
            {formatInZone(event.startsAt, tz)} · {event.venue.name}, {event.venue.city}
          </p>
        </div>
        <div className="header-actions">
          {event.status !== 'draft' && (
            <Link className="button button--ghost" to={`/events/${event.id}`}>
              View public page
            </Link>
          )}
          {event.status === 'published' && (
            <Link className="button" to={`/orgs/${orgId}/events/${event.id}/check-in`}>
              Check-in
            </Link>
          )}
        </div>
      </header>

      {event.status === 'cancelled' && (
        <p className="alert" role="status">
          Cancelled: {event.cancelReason}
        </p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {actionError && (
        <div className="alert" role="alert">
          <p>{typeof actionError === 'string' ? actionError : actionError.message}</p>
          {actionError instanceof ApiError && actionError.details?.issues && (
            <ul>
              {actionError.details.issues.map((issue, i) => (
                <li key={i}>{issue.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="event-admin-grid">
        <div className="event-admin-main">
          <EventDetails
            key={`details-${version}`}
            event={event}
            orgId={orgId}
            editable={manage && event.status !== 'cancelled'}
            onSaved={replace}
          />
          <TierEditor
            key={`tiers-${version}`}
            event={event}
            orgId={orgId}
            editable={manage && isDraft}
            onSaved={replace}
          />
        </div>

        <aside className="event-admin-side">
          {manage && (
            <section className="card side-card" aria-labelledby="publish-heading">
              {isDraft ? (
                <>
                  <h2 id="publish-heading">Ready to publish?</h2>
                  {event.publishIssues.length === 0 ? (
                    <p className="ready-line">
                      <span className="check-dot" aria-hidden="true">
                        ✓
                      </span>
                      Everything is in place.
                    </p>
                  ) : (
                    <ul className="publish-issues">
                      {event.publishIssues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <h2 id="publish-heading">Actions</h2>
              )}
              <div className="side-actions">
                {isDraft && (
                  <button
                    type="button"
                    className="button"
                    disabled={event.publishIssues.length > 0}
                    onClick={publish}
                  >
                    Publish event
                  </button>
                )}
                {event.status !== 'draft' && (
                  <Link
                    className="button button--ghost"
                    to={`/orgs/${orgId}/events/${event.id}/report`}
                  >
                    Sales report
                  </Link>
                )}
                {event.status === 'published' && (
                  <button
                    type="button"
                    className="button button--ghost button--danger"
                    onClick={cancelEvent}
                  >
                    Cancel event
                  </button>
                )}
                {isDraft && (
                  <button
                    type="button"
                    className="button button--ghost button--danger"
                    onClick={deleteDraft}
                  >
                    Delete draft
                  </button>
                )}
              </div>
            </section>
          )}

          {manage && isDraft && event.venueSeatMapChanged && (
            <p className="notice">
              The venue&apos;s seat map has changed since this event copied it.{' '}
              <button type="button" className="link-button" onClick={syncSeatMap}>
                Update this event&apos;s seat map
              </button>
            </p>
          )}

          <section className="card side-card" aria-labelledby="glance-heading">
            <h2 id="glance-heading">At a glance</h2>
            <dl className="glance">
              <dt>Venue</dt>
              <dd>
                {event.venue.name}, {event.venue.city}
              </dd>
              <dt>Ticket sales</dt>
              <dd>{salesWindow}</dd>
              <dt>Tiers</dt>
              <dd>
                {event.tiers.length === 0
                  ? 'None yet'
                  : `${event.tiers.length} · ${capacity.toLocaleString()} tickets`}
              </dd>
              <dt>Per order</dt>
              <dd>Up to {event.maxTicketsPerOrder}</dd>
              <dt>Currency</dt>
              <dd>{event.currency}</dd>
            </dl>
          </section>
        </aside>
      </div>
    </>
  );
}

function EventDetails({
  event,
  orgId,
  editable,
  onSaved,
}: {
  event: OrgEvent;
  orgId: string;
  editable: boolean;
  onSaved: (e: OrgEvent) => void;
}) {
  const tz = event.venue.timezone;
  const local = (iso: string | null) => (iso ? isoToZonedInput(iso, tz) : '');
  const [form, setForm] = useState({
    title: event.title,
    category: event.category,
    description: event.description,
    startsAt: local(event.startsAt),
    endsAt: local(event.endsAt),
    salesStartAt: local(event.salesStartAt),
    salesEndAt: local(event.salesEndAt),
    maxTicketsPerOrder: String(event.maxTicketsPerOrder),
  });
  const [saved, setSaved] = useState(false);
  const formError = useFormError();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    formError.clear();
    const optional = (value: string) => (value ? zonedInputToIso(value, tz) : null);
    try {
      const res = await api<{ event: OrgEvent }>(`/orgs/${orgId}/events/${event.id}`, {
        method: 'PATCH',
        body: {
          title: form.title,
          category: form.category,
          description: form.description,
          startsAt: zonedInputToIso(form.startsAt, tz),
          endsAt: zonedInputToIso(form.endsAt, tz),
          salesStartAt: optional(form.salesStartAt),
          salesEndAt: optional(form.salesEndAt),
          maxTicketsPerOrder: Number(form.maxTicketsPerOrder),
        },
      });
      onSaved(res.event);
      setSaved(true);
    } catch (err) {
      formError.setError(err);
    }
  }

  return (
    <section className="card" aria-labelledby="details-heading">
      <h2 id="details-heading">Details</h2>
      <form onSubmit={onSubmit} noValidate>
        <fieldset className="plain" disabled={!editable}>
          {formError.message && (
            <p className="alert" role="alert">
              {formError.message}
            </p>
          )}
          <h3 className="form-section-title">Basics</h3>
          <Field
            label="Title"
            value={form.title}
            onChange={set('title')}
            error={formError.field('title')}
          />
          <div className="field">
            <label htmlFor="event-category">Category</label>
            <select id="event-category" value={form.category} onChange={(e) => set('category')(e)}>
              {(Object.keys(CATEGORIES) as Category[]).map((c) => (
                <option key={c} value={c}>
                  {CATEGORIES[c]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="event-description">Description</label>
            <textarea
              id="event-description"
              rows={5}
              maxLength={5000}
              value={form.description}
              onChange={set('description')}
            />
          </div>
          <h3 className="form-section-title">Schedule</h3>
          <div className="field-pair">
            <Field
              label="Starts"
              type="datetime-local"
              value={form.startsAt}
              onChange={set('startsAt')}
              error={formError.field('startsAt')}
            />
            <Field
              label="Ends"
              type="datetime-local"
              value={form.endsAt}
              onChange={set('endsAt')}
              error={formError.field('endsAt')}
            />
          </div>
          <div className="field-pair">
            <Field
              label="Sales open (optional)"
              type="datetime-local"
              value={form.salesStartAt}
              onChange={set('salesStartAt')}
              error={formError.field('salesStartAt')}
            />
            <Field
              label="Sales close (optional)"
              type="datetime-local"
              value={form.salesEndAt}
              onChange={set('salesEndAt')}
              error={formError.field('salesEndAt')}
            />
          </div>
          <p className="hint">
            Times are in {tz}. Leave sales times empty to open sales when you publish and close them
            when the event starts.
          </p>
          <h3 className="form-section-title">Limits</h3>
          <Field
            label="Max tickets per order"
            type="number"
            min={1}
            max={50}
            value={form.maxTicketsPerOrder}
            onChange={set('maxTicketsPerOrder')}
            error={formError.field('maxTicketsPerOrder')}
          />
          {editable && (
            <div className="form-actions">
              <button type="submit" className="button">
                Save details
              </button>
              {saved && (
                <span className="success" role="status">
                  Saved.
                </span>
              )}
            </div>
          )}
        </fieldset>
      </form>
    </section>
  );
}
