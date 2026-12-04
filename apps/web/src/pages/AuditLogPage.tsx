import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { AuditAction, AuditEntry } from '../api/types';
import { canManage, useOrg } from '../api/useOrg';
import { OrgNav } from '../components/OrgNav';
import { formatMoney } from '../lib/money';

const ACTIONS: Record<AuditAction, string> = {
  'order.refunded': 'Refunds',
  'event.cancelled': 'Event cancellations',
  'member.added': 'Members added',
  'member.role_changed': 'Role changes',
  'member.removed': 'Members removed',
  'member.left': 'Members who left',
  'org.renamed': 'Renames',
  'org.two_factor_required': 'Two-step sign-in required',
  'org.two_factor_optional': 'Two-step sign-in made optional',
  'payout.bank_account_changed': 'Bank details changed',
  'payout.recorded': 'Payouts to your bank',
};

interface Page {
  entries: AuditEntry[];
  nextBefore: string | null;
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const num = (value: unknown) => (typeof value === 'number' ? value : 0);

/** One entry as a sentence, with the person or thing it concerns. */
function describe(entry: AuditEntry, orgId: string): ReactNode {
  const d = entry.details;
  const who = (
    <strong>
      {entry.target.label ?? 'Deleted user'}
      {entry.target.email && <span className="muted"> ({entry.target.email})</span>}
    </strong>
  );
  switch (entry.action) {
    case 'order.refunded': {
      const tickets = num(d.tickets);
      return (
        <>
          Refunded <strong>{formatMoney(num(d.amount), str(d.currency) || 'USD')}</strong> (
          {tickets} {tickets === 1 ? 'ticket' : 'tickets'}
          {d.whole ? ', the rest of the order' : ''}) on order <code>{entry.target.label}</code>
          {str(d.reason) && <span className="muted"> · “{str(d.reason)}”</span>}
        </>
      );
    }
    case 'event.cancelled':
      return (
        <>
          Cancelled{' '}
          <Link to={`/orgs/${orgId}/events/${entry.target.id}`}>{entry.target.label}</Link>
          {str(d.reason) && <span className="muted"> · “{str(d.reason)}”</span>}
          <span className="muted"> · every buyer was refunded</span>
        </>
      );
    case 'member.added':
      return (
        <>
          Added {who} as {str(d.role)}
        </>
      );
    case 'member.role_changed':
      return (
        <>
          Changed {who} from {str(d.from)} to <strong>{str(d.to)}</strong>
        </>
      );
    case 'member.removed':
      return (
        <>
          Removed {who} ({str(d.role)})
        </>
      );
    case 'member.left':
      return <>Left the organization ({str(d.role)})</>;
    case 'org.renamed':
      return (
        <>
          Renamed the organization from “{str(d.from)}” to <strong>“{str(d.to)}”</strong>
        </>
      );
    case 'org.two_factor_required':
      return <>Required two-step sign-in for owners and admins</>;
    case 'org.two_factor_optional':
      return <>Stopped requiring two-step sign-in</>;
    case 'payout.bank_account_changed':
      return (
        <>
          {d.previousLast4 ? (
            <>
              Changed the payout bank account from ••••{str(d.previousLast4)} to{' '}
              <strong>
                {str(d.bankName)} ••••{str(d.last4)}
              </strong>
            </>
          ) : (
            <>
              Added the payout bank account{' '}
              <strong>
                {str(d.bankName)} ••••{str(d.last4)}
              </strong>
            </>
          )}
        </>
      );
    case 'payout.recorded':
      return (
        <>
          GatePass paid <strong>{formatMoney(num(d.amount), str(d.currency) || 'LKR')}</strong> to
          ••••{str(d.last4)} · bank reference <code>{str(d.reference)}</code>
        </>
      );
    default:
      return entry.action;
  }
}

export function AuditLogPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [action, setAction] = useState<AuditAction | ''>('');
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const query = (before?: string) => {
    const params = new URLSearchParams({ limit: '50' });
    if (action) params.set('action', action);
    if (before) params.set('before', before);
    return `/orgs/${orgId}/audit?${params.toString()}`;
  };

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ limit: '50' });
    if (action) params.set('action', action);
    api<Page>(`/orgs/${orgId}/audit?${params.toString()}`).then(
      (res) => {
        if (cancelled) return;
        setError(null);
        setPage(res);
      },
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load the audit log.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, action]);

  async function loadMore() {
    if (!page?.nextBefore) return;
    setLoadingMore(true);
    try {
      const more = await api<Page>(query(page.nextBefore));
      setPage({ entries: [...page.entries, ...more.entries], nextBefore: more.nextBefore });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load more entries.');
    } finally {
      setLoadingMore(false);
    }
  }

  if (org.status === 'loading') return <p className="muted">Loading…</p>;
  if (org.status === 'error') {
    return (
      <p className="alert" role="alert">
        {org.message}
      </p>
    );
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Audit log</h1>
          <p className="muted">
            Who refunded, cancelled, or changed members and settings in {org.org.name}. Entries
            can&apos;t be edited or deleted.
          </p>
        </div>
      </div>
      <OrgNav orgId={orgId} orgName={org.org.name} role={org.role} />

      {!canManage(org.role) ? (
        <p className="alert" role="alert">
          The audit log is for admins and owners.
        </p>
      ) : (
        <section className="card">
          <div className="field audit-filter">
            <label htmlFor="audit-action">Show</label>
            <select
              id="audit-action"
              value={action}
              onChange={(e) => {
                setPage(null);
                setAction(e.target.value as AuditAction | '');
              }}
            >
              <option value="">Everything</option>
              {(Object.keys(ACTIONS) as AuditAction[]).map((a) => (
                <option key={a} value={a}>
                  {ACTIONS[a]}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          {!page && !error && <p className="muted">Loading…</p>}
          {page && page.entries.length === 0 && (
            <p className="muted">Nothing recorded{action ? ' of this kind' : ''} yet.</p>
          )}
          {page && page.entries.length > 0 && (
            <table className="table audit-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What</th>
                </tr>
              </thead>
              <tbody>
                {page.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="nowrap">
                      <time dateTime={entry.createdAt}>
                        {new Intl.DateTimeFormat(undefined, {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }).format(new Date(entry.createdAt))}
                      </time>
                    </td>
                    <td>
                      {entry.actor.name}
                      {entry.actor.email && <div className="muted small">{entry.actor.email}</div>}
                      {entry.ip && <div className="muted small">from {entry.ip}</div>}
                    </td>
                    <td>{describe(entry, orgId)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {page?.nextBefore && (
            <button
              type="button"
              className="button button--ghost"
              onClick={loadMore}
              disabled={loadingMore}
            >
              {loadingMore ? 'Loading…' : 'Show older entries'}
            </button>
          )}
        </section>
      )}
    </>
  );
}
