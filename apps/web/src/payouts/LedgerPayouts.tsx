import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { BankAccount, LedgerPayoutsOverview } from '../api/types';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { formatMoney } from '../lib/money';
import { EarningsCard } from '../pages/PayoutsPage';

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(iso),
  );

/**
 * When GatePass collects ticket payments (PayHere): what GatePass owes the
 * organization, where it sends the money, and every payout made so far.
 */
export function LedgerPayouts({
  orgId,
  overview,
  isOwner,
  onChanged,
}: {
  orgId: string;
  overview: LedgerPayoutsOverview;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const fee =
    overview.feeBps > 0
      ? ` GatePass keeps ${(overview.feeBps / 100).toLocaleString()}% of each paid order; the rest is yours.`
      : '';
  return (
    <>
      <p className="muted">
        {overview.provider === 'payhere'
          ? 'Buyers pay GatePass through PayHere, and GatePass pays you by bank transfer.'
          : 'Simulated payments: GatePass keeps the money and pays you by bank transfer, as it would with PayHere. No money moves.'}{' '}
        Money from an event can be paid out {overview.payoutDelayDays}{' '}
        {overview.payoutDelayDays === 1 ? 'day' : 'days'} after it starts, so late refunds still
        come out of it.{fee}
      </p>

      <section className="card" aria-labelledby="owed-heading">
        <h3 id="owed-heading">What GatePass owes you</h3>
        {overview.balances.length === 0 ? (
          <p className="muted">Nothing yet. Money from paid orders shows here.</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Currency</th>
                  <th scope="col">Ready to pay out</th>
                  <th scope="col">After upcoming events</th>
                  <th scope="col">Paid to you</th>
                </tr>
              </thead>
              <tbody>
                {overview.balances.map((b) => (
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
        )}
        {overview.balances.some((b) => b.available < 0) && (
          <p className="notice">
            A negative amount means refunds after a payout: it comes out of your next one.
          </p>
        )}
      </section>

      <BankAccountCard
        orgId={orgId}
        account={overview.bankAccount}
        required={overview.required}
        isOwner={isOwner}
        onSaved={onChanged}
      />

      <section className="card" aria-labelledby="history-heading">
        <h3 id="history-heading">Payouts to your bank</h3>
        {overview.payouts.length === 0 ? (
          <p className="muted">No payouts yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Bank reference</th>
                </tr>
              </thead>
              <tbody>
                {overview.payouts.map((p) => (
                  <tr key={p.id}>
                    <td>{formatDate(p.paidAt)}</td>
                    <td>{formatMoney(p.amount, p.currency)}</td>
                    <td>
                      <code>{p.reference}</code>
                      {p.note && <div className="muted small">{p.note}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <EarningsCard orgId={orgId} overview={overview} />
    </>
  );
}

function BankAccountCard({
  orgId,
  account,
  required,
  isOwner,
  onSaved,
}: {
  orgId: string;
  account: BankAccount | null;
  required: boolean;
  isOwner: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    bankName: '',
    branch: '',
    accountName: '',
    accountNumber: '',
  });
  const [saving, setSaving] = useState(false);
  const formError = useFormError();
  const set = (name: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [name]: e.target.value });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    formError.clear();
    try {
      await api(`/orgs/${orgId}/payouts/bank-account`, { method: 'PUT', body: form });
      setEditing(false);
      setForm({ bankName: '', branch: '', accountName: '', accountNumber: '' });
      onSaved();
    } catch (err) {
      formError.setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby="bank-heading">
      <h3 id="bank-heading">Bank account</h3>
      {account ? (
        <dl className="details">
          <dt>Bank</dt>
          <dd>
            {account.bankName}, {account.branch}
          </dd>
          <dt>Account name</dt>
          <dd>{account.accountName}</dd>
          <dt>Account number</dt>
          <dd>•••• {account.last4}</dd>
          <dt>Last changed</dt>
          <dd>{formatDate(account.updatedAt)}</dd>
        </dl>
      ) : (
        <p className={required ? 'notice' : 'muted'}>
          No bank details yet.{' '}
          {required && 'Paid events can be published once GatePass knows where to pay you.'}
        </p>
      )}
      {!isOwner ? (
        <p className="muted small">Only owners can change where the money goes.</p>
      ) : !editing ? (
        <button type="button" className="button button--ghost" onClick={() => setEditing(true)}>
          {account ? 'Change bank details' : 'Add bank details'}
        </button>
      ) : (
        <form onSubmit={onSubmit} noValidate className="narrow-form">
          <p className="hint">
            Every owner gets an email when these change, and it is recorded in the audit log.
          </p>
          {formError.message && (
            <p className="alert" role="alert">
              {formError.message}
            </p>
          )}
          <Field
            label="Bank"
            value={form.bankName}
            onChange={set('bankName')}
            error={formError.field('bankName')}
            placeholder="Commercial Bank"
          />
          <Field
            label="Branch"
            value={form.branch}
            onChange={set('branch')}
            error={formError.field('branch')}
          />
          <Field
            label="Account name"
            value={form.accountName}
            onChange={set('accountName')}
            error={formError.field('accountName')}
            autoComplete="off"
          />
          <Field
            label="Account number"
            inputMode="numeric"
            autoComplete="off"
            value={form.accountNumber}
            onChange={set('accountNumber')}
            error={formError.field('accountNumber')}
          />
          <div className="button-row">
            <button type="submit" className="button" disabled={saving}>
              {saving ? 'Saving…' : 'Save bank details'}
            </button>
            <button
              type="button"
              className="button button--ghost"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
