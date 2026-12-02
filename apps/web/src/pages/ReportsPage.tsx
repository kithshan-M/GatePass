import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { OrgReport } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { Meter, StatTile } from '../components/charts';
import { PhaseBadge } from '../components/events';
import { OrgNav } from '../components/OrgNav';
import { formatMoney } from '../lib/money';
import { formatDayInZone } from '../lib/time';

/** Every event's headline numbers for the organization. Admins and owners only. */
export function ReportsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [report, setReport] = useState<OrgReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = org.status === 'ready' && canManage(org.role);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    api<OrgReport>(`/orgs/${orgId}/reports`).then(
      (r) => !cancelled && setReport(r),
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load the reports.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, allowed]);

  if (org.status === 'error')
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  if (org.status === 'loading') return <p className="muted">Loading…</p>;

  return (
    <>
      <h1>{org.org.name}</h1>
      <OrgNav orgId={orgId} orgName={org.org.name} role={org.role} />
      <h2>Reports</h2>
      {!allowed && <p className="muted">Reports are available to admins and owners.</p>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {allowed && !report && !error && <p className="muted">Loading…</p>}
      {report && (
        <>
          <div className="stat-row">
            {report.totals.revenue.length === 0 ? (
              <StatTile hero label="Revenue" value={0} />
            ) : (
              report.totals.revenue.map((r, i) => (
                <StatTile
                  key={r.currency}
                  hero={i === 0}
                  label={report.totals.revenue.length > 1 ? `Revenue in ${r.currency}` : 'Revenue'}
                  value={formatMoney(r.amount, r.currency)}
                />
              ))
            )}
            <StatTile label="Tickets sold" value={report.totals.ticketsSold.toLocaleString()} />
            <StatTile label="Orders" value={report.totals.orders.toLocaleString()} />
            <StatTile label="Events" value={report.totals.events.toLocaleString()} />
          </div>

          {report.events.length === 0 ? (
            <p className="muted">No published events yet.</p>
          ) : (
            <section className="card">
              <h3>Events</h3>
              <table className="table report-table">
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">Sold</th>
                    <th scope="col" className="num">
                      Revenue
                    </th>
                    <th scope="col" className="num">
                      Checked in
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.events.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link to={`/orgs/${orgId}/events/${e.id}/report`}>{e.title}</Link>
                        <div className="muted small">
                          {formatDayInZone(e.startsAt, e.timezone)} · {e.venue}{' '}
                          <PhaseBadge phase={e.phase} />
                        </div>
                      </td>
                      <td className="meter-cell">
                        <Meter
                          label={`${e.title} tickets sold`}
                          value={e.ticketsSold}
                          max={e.capacity}
                        />
                      </td>
                      <td className="num">{formatMoney(e.revenue, e.currency)}</td>
                      <td className="num">
                        {e.ticketsSold === 0
                          ? '—'
                          : `${e.checkedIn.toLocaleString()} (${Math.round((e.checkedIn / e.ticketsSold) * 100)}%)`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </>
  );
}
