import type { SeatMap } from '@gatepass/seatmap';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Venue } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { SeatMapCanvas } from '../seatmap/SeatMapCanvas';
import { Legend, SeatMapEditor } from '../seatmap/SeatMapEditor';

type Loaded = { venue: Venue } | { error: string };

async function fetchVenue(orgId: string, venueId: string): Promise<Loaded> {
  try {
    return await api<{ venue: Venue }>(`/orgs/${orgId}/venues/${venueId}`);
  } catch (err) {
    return { error: err instanceof ApiError ? err.message : 'Could not load this venue.' };
  }
}

export function VenuePage() {
  const { orgId = '', venueId = '' } = useParams();
  const org = useOrg(orgId);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** Bumped to remount the editor with fresh data after a reload. */
  const [editorKey, setEditorKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void fetchVenue(orgId, venueId).then((result) => !cancelled && setLoaded(result));
    return () => {
      cancelled = true;
    };
  }, [orgId, venueId]);

  const reload = useCallback(async () => {
    setLoaded(await fetchVenue(orgId, venueId));
    setEditorKey((k) => k + 1);
  }, [orgId, venueId]);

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

  const { venue } = loaded;
  const manage = canManage(org.role);

  async function saveSeatMap(seatMap: SeatMap): Promise<SeatMap> {
    const res = await api<{ venue: Venue }>(`/orgs/${orgId}/venues/${venueId}/seat-map`, {
      method: 'PUT',
      body: { seatMap, expectedVersion: venue.seatMapVersion },
    });
    setLoaded(res);
    return res.venue.seatMap;
  }

  return (
    <>
      <p className="breadcrumb">
        <Link to={`/orgs/${orgId}/venues`}>← {org.org.name} venues</Link>
      </p>
      <header className="venue-hero">
        <VenueMark />
        <div className="venue-hero-text">
          <h1>{venue.name}</h1>
          <p className="muted">
            {venue.address.line1}, {venue.address.city}, {venue.address.country} · {venue.timezone}
          </p>
        </div>
        <dl className="venue-stats">
          <div>
            <dt>Capacity</dt>
            <dd>{venue.capacity.total.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Seated</dt>
            <dd>{venue.capacity.seated.toLocaleString()}</dd>
          </div>
          <div>
            <dt>Standing</dt>
            <dd>{venue.capacity.standing.toLocaleString()}</dd>
          </div>
        </dl>
      </header>

      {manage ? (
        <SeatMapEditor
          key={editorKey}
          initialMap={venue.seatMap}
          onSave={saveSeatMap}
          onReload={reload}
        />
      ) : (
        <section className="card">
          <h2>Seat map</h2>
          <p className="muted">
            {venue.capacity.total.toLocaleString()} capacity (
            {venue.capacity.seated.toLocaleString()} seated,{' '}
            {venue.capacity.standing.toLocaleString()} standing)
          </p>
          <div className="editor-canvas">
            <SeatMapCanvas map={venue.seatMap} />
            <Legend />
          </div>
        </section>
      )}

      {manage && (
        <VenueDetails orgId={orgId} venue={venue} onSaved={(v) => setLoaded({ venue: v })} />
      )}
    </>
  );
}

/** A venue: a stage facing rows of seats. */
export function VenueMark() {
  return (
    <span className="venue-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      >
        <rect x="6" y="3" width="12" height="4" rx="1" />
        <path d="M4 12h2M9 12h2M14 12h2M19 12h1M4 16h2M9 16h2M14 16h2M19 16h1M4 20h2M9 20h2M14 20h2M19 20h1" />
      </svg>
    </span>
  );
}

function VenueDetails({
  orgId,
  venue,
  onSaved,
}: {
  orgId: string;
  venue: Venue;
  onSaved: (v: Venue) => void;
}) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    name: venue.name,
    line1: venue.address.line1,
    city: venue.address.city,
    country: venue.address.country,
    timezone: venue.timezone,
  });
  const [saved, setSaved] = useState(false);
  const formError = useFormError();
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    formError.clear();
    try {
      const res = await api<{ venue: Venue }>(`/orgs/${orgId}/venues/${venue.id}`, {
        method: 'PATCH',
        body: {
          name: form.name,
          timezone: form.timezone,
          address: { ...venue.address, line1: form.line1, city: form.city, country: form.country },
        },
      });
      onSaved(res.venue);
      setSaved(true);
    } catch (err) {
      formError.setError(err);
    }
  }

  async function onDelete() {
    if (!window.confirm(`Delete ${venue.name}? This cannot be undone.`)) return;
    try {
      await api(`/orgs/${orgId}/venues/${venue.id}`, { method: 'DELETE' });
      navigate(`/orgs/${orgId}/venues`);
    } catch (err) {
      formError.setError(err);
    }
  }

  return (
    <section className="card" aria-labelledby="venue-details-heading">
      <h2 id="venue-details-heading">Venue details</h2>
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
        />
        <Field
          label="Street address"
          value={form.line1}
          onChange={set('line1')}
          error={formError.issue('address.line1')}
        />
        <div className="field-pair">
          <Field
            label="City"
            value={form.city}
            onChange={set('city')}
            error={formError.issue('address.city')}
          />
          <Field
            label="Country code"
            value={form.country}
            onChange={set('country')}
            error={formError.issue('address.country')}
            maxLength={2}
          />
        </div>
        <Field
          label="Time zone"
          value={form.timezone}
          onChange={set('timezone')}
          error={formError.field('timezone')}
        />
        <div className="form-actions">
          <button type="submit" className="button">
            Save details
          </button>
          {saved && (
            <span className="success" role="status">
              Saved.
            </span>
          )}
          <button
            type="button"
            className="button button--ghost button--danger push-right"
            onClick={onDelete}
          >
            Delete venue
          </button>
        </div>
      </form>
    </section>
  );
}
