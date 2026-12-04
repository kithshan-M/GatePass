import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../api/client';
import type { AdminPayoutRow } from '../api/types';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { formatMoney, minorToInput, parseMoney } from '../lib/money';

interface Overview {
  payoutDelayDays: number;
  organizations: AdminPayoutRow[];
}

/**
 * GatePass staff only: what each organization is owed, where to send it, and
 * a form to record a bank transfer once it has been made.
 */
export function AdminPayoutsPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    api<Overview>('/admin/payouts').then(
      (next) => !cancelled && setData(next),
      (err: unknown) =>
        !cancelled &&
        setError(
          err instanceof ApiError && err.status === 404
            ? 'This page is for GatePass staff.'
            : 'Could not load payouts.',
        ),
    );
    return () => {
      cancelled = true;
    };
  }, [version]);

  if (error) {
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  }
  if (!data) return <p className="muted">Loading…</p>;

  return (
    <>
      <h1>Organizer payouts</h1>
      <p className="muted">
        Make each transfer from GatePass&apos;s bank first, then record it here with the bank&apos;s
        reference. Money from an event is payable {data.payoutDelayDays} days after it starts. The
        organization&apos;s owners are emailed, and it shows in their audit log.
      </p>
      {data.organizations.length === 0 && <p className="muted">No organization is owed money.</p>}
      {data.organizations.map((row) => (
        <OrgRow key={row.org.id} row={row} onRecorded={reload} />
      ))}
    </>
  );
}

function OrgRow({ row, onRecorded }: { row: AdminPayoutRow; onRecorded: () => void }) {
  const payable = row.balances.filter((b) => b.available > 0);
  return (
    <section className="card" aria-labelledby={`org-${row.org.id}`}>
      <h2 id={`org-${row.org.id}`}>{row.org.name}</h2>
      {row.bankAccount ? (
        <dl className="details">
          <dt>Bank</dt>
          <dd>
            {row.bankAccount.bankName}, {row.bankAccount.branch}
          </dd>
          <dt>Account name</dt>
          <dd>{row.bankAccount.accountName}</dd>
          <dt>Account number</dt>
          <dd>
            <code className="secret-key">
              {row.bankAccount.accountNumber ?? 'Unreadable: check DATA_ENCRYPTION_KEY'}
            </code>
          </dd>
        </dl>
      ) : (
        <p className="notice">No bank details yet: ask the owners to add them.</p>
      )}
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Currency</th>
              <th scope="col">Payable now</th>
              <th scope="col">Later</th>
              <th scope="col">Paid so far</th>
            </tr>
          </thead>
          <tbody>
            {row.balances.map((b) => (
              <tr key={b.currency}>
                <th scope="row">{b.currency}</th>
                <td>
                  <strong>{formatMoney(b.available, b.currency)}</strong>
                </td>
                <td>{formatMoney(b.pending, b.currency)}</td>
                <td>{formatMoney(b.paidOut, b.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {row.bankAccount && payable.length > 0 && (
        <RecordPayout orgId={row.org.id} payable={payable} onRecorded={onRecorded} />
      )}
    </section>
  );
}

function RecordPayout({
  orgId,
  payable,
  onRecorded,
}: {
  orgId: string;
  payable: AdminPayoutRow['balances'];
  onRecorded: () => void;
}) {
  const [currency, setCurrency] = useState(payable[0]!.currency);
  const owed = payable.find((b) => b.currency === currency)?.available ?? 0;
  const [amount, setAmount] = useState(() => minorToInput(owed, currency));
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const minor = parseMoney(amount, currency);
    if (minor === null || minor <= 0) {
      formError.setError(new ApiError(422, 'VALIDATION_FAILED', 'Enter the amount transferred.'));
      return;
    }
    if (
      !window.confirm(
        `Record a transfer of ${formatMoney(minor, currency)} (reference ${reference})? Only do this once the money has been sent.`,
      )
    ) {
      return;
    }
    setSaving(true);
    formError.clear();
    try {
      await api(`/admin/orgs/${orgId}/payouts`, {
        method: 'POST',
        body: { currency, amount: minor, reference },
      });
      setReference('');
      onRecorded();
    } catch (err) {
      formError.setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="inline-form">
      {payable.length > 1 && (
        <div className="field">
          <label htmlFor={`currency-${orgId}`}>Currency</label>
          <select
            id={`currency-${orgId}`}
            value={currency}
            onChange={(e) => {
              setCurrency(e.target.value);
              const next = payable.find((b) => b.currency === e.target.value)?.available ?? 0;
              setAmount(minorToInput(next, e.target.value));
            }}
          >
            {payable.map((b) => (
              <option key={b.currency}>{b.currency}</option>
            ))}
          </select>
        </div>
      )}
      <Field
        label={`Amount sent (${currency})`}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        error={formError.field('amount')}
      />
      <Field
        label="Bank reference"
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        error={formError.field('reference')}
      />
      <button type="submit" className="button" disabled={saving || reference.trim().length < 3}>
        {saving ? 'Recording…' : 'Record payout'}
      </button>
      {formError.message && (
        <p className="alert" role="alert">
          {formError.message}
        </p>
      )}
    </form>
  );
}
