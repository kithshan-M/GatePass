import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type {
  EventReport,
  OrderStatus,
  OrganizerOrder,
  OrganizerOrderPage,
  OrgOrderDetail,
} from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { ColumnChart, Meter, StatTile, type Column } from '../components/charts';
import { PhaseBadge } from '../components/events';
import { formatMoney } from '../lib/money';
import { formatInZone, formatTimeInZone } from '../lib/time';
import { OrderStatusBadge } from './OrdersPage';

/** "2026-12-03" → "3 Dec" / "Thu, 3 Dec 2026". The date is already the venue's calendar day. */
const dayShort = new Intl.DateTimeFormat(undefined, {
  timeZone: 'UTC',
  day: 'numeric',
  month: 'short',
});
const dayLong = new Intl.DateTimeFormat(undefined, {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const asUtcDate = (date: string) => new Date(`${date}T00:00:00Z`);

export function EventReportPage() {
  const { orgId = '', eventId = '' } = useParams();
  const org = useOrg(orgId);
  const [report, setReport] = useState<EventReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = org.status === 'ready' && canManage(org.role);

  const load = useCallback(
    () => api<EventReport>(`/orgs/${orgId}/events/${eventId}/report`),
    [orgId, eventId],
  );

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    load().then(
      (r) => !cancelled && setReport(r),
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load the report.'),
    );
    return () => {
      cancelled = true;
    };
  }, [allowed, load]);

  if (org.status === 'error')
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  if (org.status === 'loading') return <p className="muted">Loading…</p>;
  if (!allowed) return <p className="muted">Reports are available to admins and owners.</p>;
  if (error)
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  if (!report) return <p className="muted">Loading…</p>;

  const { event, totals } = report;
  const money = (v: number) => formatMoney(v, event.currency);
  const sales: Column[] = report.salesByDay.map((d) => ({
    key: d.date,
    label: dayShort.format(asUtcDate(d.date)),
    title: dayLong.format(asUtcDate(d.date)),
    value: d.tickets,
  }));
  const checkIns: Column[] = report.checkIns.map((c) => ({
    key: c.start,
    label: formatTimeInZone(c.start, event.timezone),
    title: `${formatTimeInZone(c.start, event.timezone)}–${formatTimeInZone(
      new Date(Date.parse(c.start) + report.checkInBucketMinutes * 60_000).toISOString(),
      event.timezone,
    )}`,
    value: c.count,
  }));

  return (
    <>
      <p className="breadcrumb">
        <Link to={`/orgs/${orgId}/reports`}>← Reports</Link>
      </p>
      <div className="page-header">
        <div>
          <h1>{event.title}</h1>
          <p className="muted">{formatInZone(event.startsAt, event.timezone)}</p>
        </div>
        <div className="header-actions">
          <PhaseBadge phase={event.phase} />
          <Link className="button button--ghost" to={`/orgs/${orgId}/events/${eventId}`}>
            Event settings
          </Link>
        </div>
      </div>

      <div className="stat-row">
        <StatTile
          hero
          label="Revenue"
          value={money(totals.revenue)}
          detail={`${totals.orders.toLocaleString()} orders`}
        />
        <StatTile
          label="Tickets sold"
          value={totals.ticketsSold.toLocaleString()}
          detail={`of ${totals.capacity.toLocaleString()}`}
        />
        <StatTile
          label="Checked in"
          value={totals.checkedIn.toLocaleString()}
          detail={
            totals.ticketsSold > 0
              ? `${Math.round((totals.checkedIn / totals.ticketsSold) * 100)}% of sold`
              : undefined
          }
        />
        <StatTile
          label="Refunded"
          value={money(totals.refundedAmount)}
          detail={
            totals.partlyRefundedOrders
              ? `${totals.refundedOrders.toLocaleString()} orders, ${totals.partlyRefundedOrders.toLocaleString()} partly`
              : `${totals.refundedOrders.toLocaleString()} orders`
          }
        />
      </div>

      <div className="report-grid">
        <section className="card">
          <ColumnChart
            title="Tickets sold per day"
            valueName="Tickets"
            data={sales}
            emptyText="No sales yet."
          />
        </section>
        <section className="card">
          <h3>By tier</h3>
          {report.tiers.map((t) => (
            <Meter
              key={t.id}
              label={`${t.name} · ${money(t.price)}`}
              value={t.sold}
              max={t.capacity}
              detail={`${money(t.revenue)} · ${t.checkedIn.toLocaleString()} checked in`}
            />
          ))}
        </section>
      </div>

      {report.checkIns.length > 0 && (
        <section className="card">
          <ColumnChart
            title={`Check-ins per ${report.checkInBucketMinutes} minutes`}
            valueName="Check-ins"
            data={checkIns}
          />
        </section>
      )}

      <OrdersSection
        orgId={orgId}
        eventId={eventId}
        onRefunded={() => void load().then(setReport)}
      />
    </>
  );
}

const STATUS_FILTERS: { value: OrderStatus | ''; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'paid', label: 'Paid' },
  { value: 'refunded', label: 'Refunded' },
  { value: 'pending_payment', label: 'Awaiting payment' },
];

function OrdersSection({
  orgId,
  eventId,
  onRefunded,
}: {
  orgId: string;
  eventId: string;
  onRefunded: () => void;
}) {
  const [status, setStatus] = useState<OrderStatus | ''>('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<OrganizerOrderPage | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ page: String(page) });
    if (status) params.set('status', status);
    if (search) params.set('q', search);
    api<OrganizerOrderPage>(`/orgs/${orgId}/events/${eventId}/orders?${params}`).then(
      (res) => !cancelled && setData(res),
      () => !cancelled && setMessage({ text: 'Could not load orders.', error: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, eventId, status, search, page, version]);

  function onSearch(e: FormEvent) {
    e.preventDefault();
    setPage(1);
    setSearch(q.trim());
  }

  const [refunding, setRefunding] = useState<OrganizerOrder | null>(null);

  function refunded(text: string) {
    setRefunding(null);
    setMessage({ text, error: false });
    setVersion((v) => v + 1);
    onRefunded();
  }

  return (
    <section className="card" aria-labelledby="orders-heading">
      <div className="chart-head">
        <h3 id="orders-heading">Orders</h3>
        <a
          className="button button--ghost button--small"
          href={`/api/v1/orgs/${orgId}/events/${eventId}/attendees.csv`}
        >
          Download attendee list (CSV)
        </a>
      </div>
      <div className="filter-row">
        <div className="segmented" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={status === f.value}
              className={status === f.value ? 'is-active' : undefined}
              onClick={() => {
                setPage(1);
                setStatus(f.value);
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <form role="search" onSubmit={onSearch} className="order-search">
          <label className="sr-only" htmlFor="order-search">
            Search orders
          </label>
          <input
            id="order-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, email or reference"
          />
          <button type="submit" className="button button--small">
            Search
          </button>
        </form>
      </div>

      {refunding && (
        <RefundPanel
          key={refunding.id}
          orgId={orgId}
          order={refunding}
          onDone={refunded}
          onCancel={() => setRefunding(null)}
        />
      )}

      {message && (
        <p
          className={message.error ? 'alert' : 'success'}
          role={message.error ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}

      {!data ? (
        <p className="muted">Loading…</p>
      ) : data.orders.length === 0 ? (
        <p className="muted">No orders match.</p>
      ) : (
        <table className="table orders-table">
          <thead>
            <tr>
              <th scope="col">Buyer</th>
              <th scope="col">Order</th>
              <th scope="col" className="num">
                Total
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.orders.map((o) => (
              <tr key={o.id}>
                <td>
                  {o.buyer.name}
                  <div className="muted small">{o.buyer.email}</div>
                </td>
                <td>
                  <span className="ticket-code">{o.reference}</span>
                  <div className="muted small">
                    {o.ticketCount} {o.ticketCount === 1 ? 'ticket' : 'tickets'}
                    {o.checkedIn > 0 && ` · ${o.checkedIn} checked in`}
                  </div>
                </td>
                <td className="num">
                  {formatMoney(o.total, o.currency)}
                  {o.status === 'paid' && o.refundedAmount > 0 && (
                    <div className="muted small">
                      {formatMoney(o.refundedAmount, o.currency)} refunded
                    </div>
                  )}
                </td>
                <td>
                  <OrderStatusBadge status={o.status} />
                  {o.refundReason && <div className="muted small">{o.refundReason}</div>}
                </td>
                <td className="actions">
                  {o.status === 'paid' && (
                    <button
                      type="button"
                      className="link-button danger"
                      onClick={() => {
                        setMessage(null);
                        setRefunding(o);
                      }}
                    >
                      Refund…
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {data && data.totalPages > 1 && (
        <nav className="pagination" aria-label="Order pages">
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <span className="muted">
            Page {data.page} of {data.totalPages}
          </span>
          <button
            type="button"
            className="button button--ghost button--small"
            disabled={page >= data.totalPages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}

/**
 * Pick which tickets to refund. Each ticket shows exactly what it returns
 * (its share of the order, fees and tax included); used or already-refunded
 * tickets can't be picked.
 */
function RefundPanel({
  orgId,
  order,
  onDone,
  onCancel,
}: {
  orgId: string;
  order: OrganizerOrder;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [detail, setDetail] = useState<OrgOrderDetail | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<OrgOrderDetail>(`/orgs/${orgId}/orders/${order.id}`).then(
      (d) => {
        if (cancelled) return;
        setDetail(d);
        // Everything refundable is picked to start with: the common case.
        setPicked(new Set(d.tickets.filter((t) => t.refundable).map((t) => t.id)));
      },
      (err: unknown) =>
        !cancelled && setError(err instanceof ApiError ? err.message : 'Could not load the order.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, order.id]);

  const refundable = detail?.tickets.filter((t) => t.refundable) ?? [];
  const amount = refundable.filter((t) => picked.has(t.id)).reduce((n, t) => n + t.amount, 0);
  const all = refundable.length > 0 && refundable.every((t) => picked.has(t.id));
  const money = (minor: number) => formatMoney(minor, order.currency);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (picked.size === 0 || !reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/orgs/${orgId}/orders/${order.id}/refund`, {
        method: 'POST',
        // Everything left: no list, so the order is closed as fully refunded.
        body: all ? { reason: reason.trim() } : { reason: reason.trim(), ticketIds: [...picked] },
      });
      onDone(
        `Refunded ${money(amount)} for ${picked.size} ${picked.size === 1 ? 'ticket' : 'tickets'} of ${order.reference}. The buyer has been emailed.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'The refund failed.');
      setBusy(false);
    }
  }

  return (
    <form className="refund-panel" onSubmit={submit} aria-labelledby="refund-heading">
      <h4 id="refund-heading">
        Refund {order.reference} · {order.buyer.name}
      </h4>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!detail ? (
        !error && <p className="muted">Loading tickets…</p>
      ) : (
        <>
          <fieldset className="refund-tickets">
            <legend>Tickets</legend>
            {detail.tickets.map((t) => (
              <label key={t.id} className="checkbox">
                <input
                  type="checkbox"
                  disabled={!t.refundable || busy}
                  checked={picked.has(t.id)}
                  onChange={(e) =>
                    setPicked((p) => {
                      const next = new Set(p);
                      if (e.target.checked) next.add(t.id);
                      else next.delete(t.id);
                      return next;
                    })
                  }
                />{' '}
                {t.label} · {money(t.amount)}
                {t.refunded ? (
                  <span className="muted"> · refunded</span>
                ) : t.checkedInAt ? (
                  <span className="muted"> · used at the door</span>
                ) : null}
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor="refund-reason">Reason (sent to the buyer)</label>
            <input
              id="refund-reason"
              value={reason}
              maxLength={500}
              required
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <p className="muted small">
            Refunded tickets stop working and go back on sale. The money comes back out of your
            payout account.
          </p>
          <div className="button-row">
            <button
              type="submit"
              className="button button--danger"
              disabled={busy || picked.size === 0 || !reason.trim()}
            >
              {busy ? 'Refunding…' : `Refund ${money(amount)}`}
            </button>
            <button type="button" className="link-button" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
          </div>
        </>
      )}
    </form>
  );
}
