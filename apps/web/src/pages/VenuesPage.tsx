import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Venue, VenueSummary } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { Field } from '../components/Field';
import { OrgNav } from '../components/OrgNav';
import { VenueMark } from './VenuePage';
import { useFormError } from '../components/useFormError';

const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function VenuesPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [venues, setVenues] = useState<VenueSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ venues: VenueSummary[] }>(`/orgs/${orgId}/venues`).then(
      (res) => !cancelled && setVenues(res.venues),
      (err: unknown) =>
        !cancelled && setError(err instanceof ApiError ? err.message : 'Could not load venues.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId]);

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
      <h2>Venues</h2>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {venues === null && !error && <p className="muted">Loading venues…</p>}
      {venues?.length === 0 && (
        <p className="muted">
          No venues yet.{canManage(org.role) ? ' Add one below, then draw its seat map.' : ''}
        </p>
      )}
      {venues && venues.length > 0 && (
        <ul className="venue-grid">
          {venues.map((venue) => {
            const seatedShare =
              venue.capacity.total === 0
                ? 0
                : Math.round((venue.capacity.seated / venue.capacity.total) * 100);
            return (
              <li key={venue.id} className="venue-card">
                <div className="venue-card-top">
                  <VenueMark />
                  <div className="venue-card-text">
                    <Link to={`/orgs/${orgId}/venues/${venue.id}`}>{venue.name}</Link>
                    <span className="muted small">
                      {venue.city}, {venue.country} · {venue.sectionCount}{' '}
                      {venue.sectionCount === 1 ? 'section' : 'sections'}
                    </span>
                  </div>
                </div>
                <p className="venue-card-capacity">
                  <strong>{venue.capacity.total.toLocaleString()}</strong> capacity
                </p>
                <div
                  className="capacity-split"
                  role="img"
                  aria-label={`${venue.capacity.seated.toLocaleString()} seated, ${venue.capacity.standing.toLocaleString()} standing`}
                >
                  <span className="capacity-split-seated" style={{ width: `${seatedShare}%` }} />
                </div>
                <p className="muted small capacity-split-legend">
                  <span>
                    <i className="dot dot--seated" /> {venue.capacity.seated.toLocaleString()}{' '}
                    seated
                  </span>
                  <span>
                    <i className="dot dot--standing" /> {venue.capacity.standing.toLocaleString()}{' '}
                    standing
                  </span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {canManage(org.role) && <CreateVenue orgId={orgId} />}
    </>
  );
}

function CreateVenue({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: '',
    line1: '',
    city: '',
    country: '',
    timezone: browserTimeZone,
  });
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      const { venue } = await api<{ venue: Venue }>(`/orgs/${orgId}/venues`, {
        method: 'POST',
        body: {
          name: form.name,
          timezone: form.timezone,
          address: { line1: form.line1, city: form.city, country: form.country },
        },
      });
      navigate(`/orgs/${orgId}/venues/${venue.id}`);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card">
      <h2>New venue</h2>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label="Venue name"
          value={form.name}
          onChange={set('name')}
          error={formError.field('name')}
          required
        />
        <Field
          label="Street address"
          value={form.line1}
          onChange={set('line1')}
          error={formError.issue('address.line1')}
          required
        />
        <div className="field-pair">
          <Field
            label="City"
            value={form.city}
            onChange={set('city')}
            error={formError.issue('address.city')}
            required
          />
          <Field
            label="Country code"
            value={form.country}
            onChange={set('country')}
            error={formError.issue('address.country')}
            placeholder="LK"
            maxLength={2}
            required
          />
        </div>
        <Field
          label="Time zone"
          value={form.timezone}
          onChange={set('timezone')}
          error={formError.field('timezone')}
          placeholder="Asia/Colombo"
          required
        />
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Creating…' : 'Create venue'}
        </button>
      </form>
    </section>
  );
}
