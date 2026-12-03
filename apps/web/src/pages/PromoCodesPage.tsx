import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { EventSummary, PromoCode } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { Field } from '../components/Field';
import { OrgNav } from '../components/OrgNav';
import { useFormError } from '../components/useFormError';
import { formatMoney, parseMoney } from '../lib/money';

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(iso),
  );

/** "10% off" or "$5 off". */
export function discountText(p: Pick<PromoCode, 'kind' | 'percentBps' | 'amount' | 'currency'>) {
  return p.kind === 'percent'
    ? `${(p.percentBps! / 100).toLocaleString()}% off`
    : `${formatMoney(p.amount!, p.currency!)} off`;
}

/** Discount codes for the organization's events. Admins and owners only. */
export function PromoCodesPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const allowed = org.status === 'ready' && canManage(org.role);
  const [codes, setCodes] = useState<PromoCode[] | null>(null);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const reload = () => setLoadKey((k) => k + 1);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    Promise.all([
      api<{ promoCodes: PromoCode[] }>(`/orgs/${orgId}/promo-codes`),
      api<{ events: EventSummary[] }>(`/orgs/${orgId}/events`),
    ]).then(
      ([p, e]) => {
        if (cancelled) return;
        setCodes(p.promoCodes);
        setEvents(e.events.filter((ev) => ev.status !== 'cancelled'));
      },
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load promo codes.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, allowed, loadKey]);

  async function change(code: PromoCode, action: 'toggle' | 'delete') {
    setError(null);
    try {
      if (action === 'delete') {
        if (!window.confirm(`Delete ${code.code}? It has never been used.`)) return;
        await api(`/orgs/${orgId}/promo-codes/${code.id}`, { method: 'DELETE' });
      } else {
        await api(`/orgs/${orgId}/promo-codes/${code.id}`, {
          method: 'PATCH',
          body: { active: !code.active },
        });
      }
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not change that code.');
    }
  }

  if (org.status === 'error')
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  if (org.status === 'loading') return <p className="muted">Loading…</p>;

  const eventTitle = new Map(events.map((e) => [e.id, e.title]));

  return (
    <>
      <h1>{org.org.name}</h1>
      <OrgNav orgId={orgId} orgName={org.org.name} role={org.role} />
      <h2>Promo codes</h2>
      {!allowed && <p className="muted">Promo codes are available to admins and owners.</p>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {allowed && !codes && !error && <p className="muted">Loading…</p>}
      {codes && (
        <>
          <section className="card" aria-labelledby="codes-heading">
            <h3 id="codes-heading">Your codes</h3>
            {codes.length === 0 ? (
              <p className="muted">
                No codes yet. Buyers enter a code before checkout; it takes money off the ticket
                prices (not fees or tax).
              </p>
            ) : (
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Code</th>
                      <th scope="col">Discount</th>
                      <th scope="col">Events</th>
                      <th scope="col">Used</th>
                      <th scope="col">Valid</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {codes.map((c) => (
                      <tr key={c.id}>
                        <th scope="row">
                          <span className="ticket-code">{c.code}</span>
                          {!c.active && <span className="badge"> Off</span>}
                          {c.description && <div className="muted small">{c.description}</div>}
                        </th>
                        <td>{discountText(c)}</td>
                        <td>
                          {c.eventIds.length === 0
                            ? 'All events'
                            : c.eventIds.map((id) => eventTitle.get(id) ?? 'An event').join(', ')}
                        </td>
                        <td>
                          {c.usedCount.toLocaleString()}
                          {c.maxUses !== null && ` of ${c.maxUses.toLocaleString()}`}
                        </td>
                        <td>
                          {c.startsAt || c.endsAt
                            ? `${c.startsAt ? formatDate(c.startsAt) : 'Now'} – ${c.endsAt ? formatDate(c.endsAt) : 'no end'}`
                            : 'Always'}
                        </td>
                        <td className="actions">
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => void change(c, 'toggle')}
                          >
                            {c.active ? 'Switch off' : 'Switch on'}
                          </button>
                          {c.usedCount === 0 && (
                            <>
                              {' '}
                              <button
                                type="button"
                                className="link-button danger"
                                onClick={() => void change(c, 'delete')}
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <NewCodeForm orgId={orgId} events={events} onCreated={reload} />
        </>
      )}
    </>
  );
}

function NewCodeForm({
  orgId,
  events,
  onCreated,
}: {
  orgId: string;
  events: EventSummary[];
  onCreated: () => void;
}) {
  const currencies = [...new Set(events.map((e) => e.currency))];
  const blank = {
    code: '',
    description: '',
    kind: 'percent' as 'percent' | 'amount',
    value: '',
    currency: currencies[0] ?? 'USD',
    eventIds: [] as string[],
    maxUses: '',
    startsAt: '',
    endsAt: '',
  };
  const [form, setForm] = useState(blank);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const formError = useFormError();
  const set = (patch: Partial<typeof form>) => {
    setCreated(null);
    setForm((f) => ({ ...f, ...patch }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    formError.clear();
    let value: { percentBps: number } | { amount: number; currency: string };
    if (form.kind === 'percent') {
      const pct = Number(form.value);
      if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
        setLocalError('The discount must be a percentage from 0 to 100.');
        return;
      }
      value = { percentBps: Math.round(pct * 100) };
    } else {
      const amount = parseMoney(form.value, form.currency);
      if (!amount) {
        setLocalError(`Enter the discount in ${form.currency}, e.g. 5 or 5.50.`);
        return;
      }
      value = { amount, currency: form.currency };
    }
    setSubmitting(true);
    try {
      const { promoCode } = await api<{ promoCode: PromoCode }>(`/orgs/${orgId}/promo-codes`, {
        method: 'POST',
        body: {
          code: form.code,
          description: form.description,
          kind: form.kind,
          ...value,
          eventIds: form.eventIds,
          maxUses: form.maxUses ? Number(form.maxUses) : null,
          startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
          endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
        },
      });
      setForm(blank);
      setCreated(`${promoCode.code} is ready: ${discountText(promoCode)}.`);
      onCreated();
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-labelledby="new-code-heading">
      <h3 id="new-code-heading">New code</h3>
      <form onSubmit={submit} noValidate className="narrow-form">
        {(localError || formError.message) && (
          <p className="alert" role="alert">
            {localError ?? formError.message}
          </p>
        )}
        {created && (
          <p className="success-panel" role="status">
            {created}
          </p>
        )}
        <Field
          label="Code"
          value={form.code}
          maxLength={30}
          placeholder="e.g. EARLY10"
          autoComplete="off"
          onChange={(e) => set({ code: e.target.value.toUpperCase() })}
          error={formError.field('code')}
        />
        <div className="field-pair">
          <div className="field">
            <label htmlFor="promo-kind">Discount type</label>
            <select
              id="promo-kind"
              value={form.kind}
              onChange={(e) => set({ kind: e.target.value as 'percent' | 'amount' })}
            >
              <option value="percent">Percentage</option>
              <option value="amount">Fixed amount</option>
            </select>
          </div>
          <Field
            label={form.kind === 'percent' ? 'Percent off' : `Amount off (${form.currency})`}
            inputMode="decimal"
            value={form.value}
            onChange={(e) => set({ value: e.target.value })}
            error={formError.field(form.kind === 'percent' ? 'percentBps' : 'amount')}
          />
        </div>
        {form.kind === 'amount' && currencies.length > 1 && (
          <div className="field">
            <label htmlFor="promo-currency">Currency</label>
            <select
              id="promo-currency"
              value={form.currency}
              onChange={(e) => set({ currency: e.target.value })}
            >
              {currencies.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
        )}
        <Field
          label="Description (optional, for your team)"
          value={form.description}
          maxLength={200}
          onChange={(e) => set({ description: e.target.value })}
        />
        {events.length > 0 && (
          <fieldset className="chips">
            <legend>Events (none picked: all events)</legend>
            {events.map((ev) => {
              const on = form.eventIds.includes(ev.id);
              return (
                <button
                  key={ev.id}
                  type="button"
                  className="chip"
                  aria-pressed={on}
                  onClick={() =>
                    set({
                      eventIds: on
                        ? form.eventIds.filter((id) => id !== ev.id)
                        : [...form.eventIds, ev.id],
                    })
                  }
                >
                  {ev.title}
                </button>
              );
            })}
          </fieldset>
        )}
        <Field
          label="Maximum uses (optional)"
          type="number"
          min={1}
          value={form.maxUses}
          onChange={(e) => set({ maxUses: e.target.value })}
          error={formError.field('maxUses')}
        />
        <div className="field-pair">
          <Field
            label="Starts (optional)"
            type="datetime-local"
            value={form.startsAt}
            onChange={(e) => set({ startsAt: e.target.value })}
          />
          <Field
            label="Ends (optional)"
            type="datetime-local"
            value={form.endsAt}
            onChange={(e) => set({ endsAt: e.target.value })}
            error={formError.field('endsAt')}
          />
        </div>
        <button type="submit" className="button" disabled={submitting || !form.code}>
          {submitting ? 'Creating…' : 'Create code'}
        </button>
      </form>
    </section>
  );
}
