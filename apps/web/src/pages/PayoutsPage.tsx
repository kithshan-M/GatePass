import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { ConnectPayoutsOverview, PayoutsOverview } from '../api/types';
import { LedgerPayouts } from '../payouts/LedgerPayouts';
import { canManage, useOrg } from '../api/useOrg';
import { StatTile } from '../components/charts';
import { OrgNav } from '../components/OrgNav';
import { formatMoney } from '../lib/money';
import { goTo } from '../lib/redirect';

/** Countries where Stripe Connect can pay out (matches the API's list). */
const STRIPE_COUNTRIES = [
  'AE',
  'AT',
  'AU',
  'BE',
  'BG',
  'BR',
  'CA',
  'CH',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GB',
  'GI',
  'GR',
  'HK',
  'HR',
  'HU',
  'IE',
  'IT',
  'JP',
  'LI',
  'LT',
  'LU',
  'LV',
  'MT',
  'MX',
  'MY',
  'NL',
  'NO',
  'NZ',
  'PL',
  'PT',
  'RO',
  'SE',
  'SG',
  'SI',
  'SK',
  'TH',
  'US',
];

const countryName = (code: string) =>
  new Intl.DisplayNames(undefined, { type: 'region' }).of(code) ?? code;

const formatDate = (iso: string) =>
  new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(
    new Date(iso),
  );

/** Where ticket money goes: set-up status, balance, payouts and earnings. */
export function PayoutsPage() {
  const { orgId = '' } = useParams();
  const org = useOrg(orgId);
  const [search, setSearch] = useSearchParams();
  const [overview, setOverview] = useState<PayoutsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = org.status === 'ready' && canManage(org.role);
  const isOwner = org.status === 'ready' && org.role === 'owner';
  const returning = search.get('onboarding');

  // Bumped by "Check again" to re-read the account from Stripe.
  const [loadKey, setLoadKey] = useState(0);
  const load = useCallback(() => setLoadKey((k) => k + 1), []);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    api<PayoutsOverview>(`/orgs/${orgId}/payouts`).then(
      (next) => {
        if (cancelled) return;
        setOverview(next);
        setError(null);
      },
      (err: unknown) =>
        !cancelled && setError(err instanceof ApiError ? err.message : 'Could not load payouts.'),
    );
    return () => {
      cancelled = true;
    };
  }, [orgId, allowed, loadKey]);

  // Stripe sends people back with ?onboarding=refresh when their link expired:
  // get a fresh one and carry on, once.
  const resumed = useRef(false);
  useEffect(() => {
    if (returning !== 'refresh' || !isOwner || resumed.current) return;
    if (!overview || overview.mode === 'ledger' || !overview.account) return;
    resumed.current = true;
    void startOnboarding(orgId, overview.account.country).catch((err: unknown) =>
      setError(err instanceof ApiError ? err.message : 'Could not continue the set-up.'),
    );
  }, [returning, isOwner, overview, orgId]);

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
      <h2>Payouts</h2>
      {!allowed && <p className="muted">Payouts are available to admins and owners.</p>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {allowed && !overview && !error && <p className="muted">Loading…</p>}
      {overview?.mode === 'ledger' && (
        <LedgerPayouts orgId={orgId} overview={overview} isOwner={isOwner} onChanged={load} />
      )}
      {overview && overview.mode !== 'ledger' && (
        <>
          {returning === 'return' && (
            <p className="notice" role="status">
              Welcome back. {statusSentence(overview)}{' '}
              <button type="button" className="link-button" onClick={() => setSearch({})}>
                Dismiss
              </button>
            </p>
          )}
          {overview.provider === 'simulated' && (
            <p className="notice">
              <strong>Simulated payments.</strong> No money moves and onboarding is simulated.
              {overview.required ? null : ' Setting up payouts is optional here.'}
            </p>
          )}
          <AccountCard orgId={orgId} overview={overview} isOwner={isOwner} onChanged={load} />
          {overview.balance && <BalanceCard balance={overview.balance} />}
          {overview.recentPayouts.length > 0 && <PayoutsTable payouts={overview.recentPayouts} />}
          <EarningsCard orgId={orgId} overview={overview} />
        </>
      )}
    </>
  );
}

async function startOnboarding(orgId: string, country: string) {
  const { url } = await api<{ url: string }>(`/orgs/${orgId}/payouts/onboarding`, {
    method: 'POST',
    body: { country },
  });
  goTo(url);
}

function statusSentence(overview: ConnectPayoutsOverview): string {
  const account = overview.account;
  if (!account) return 'Payouts are not set up yet.';
  if (account.transfersActive) {
    return account.payoutsEnabled
      ? "You're ready to sell: ticket money is paid out to your bank."
      : "You're ready to sell. Payouts to your bank start once your bank details are verified.";
  }
  if (!account.detailsSubmitted) return 'A few details are still missing from the set-up.';
  return 'Stripe is reviewing your details. This usually takes minutes, sometimes a day or two.';
}

function AccountCard({
  orgId,
  overview,
  isOwner,
  onChanged,
}: {
  orgId: string;
  overview: ConnectPayoutsOverview;
  isOwner: boolean;
  onChanged: () => void;
}) {
  const { account } = overview;
  const countries =
    overview.provider === 'stripe' ? STRIPE_COUNTRIES : [...STRIPE_COUNTRIES, 'LK'].sort();
  const [country, setCountry] = useState('US');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  }

  const onStart = (event: FormEvent) => {
    event.preventDefault();
    void run(() => startOnboarding(orgId, country));
  };
  const openDashboard = () =>
    run(async () => {
      const { url } = await api<{ url: string }>(`/orgs/${orgId}/payouts/dashboard`, {
        method: 'POST',
      });
      goTo(url);
    });

  const fee =
    overview.feeBps > 0
      ? `GatePass keeps ${(overview.feeBps / 100).toLocaleString()}% of each paid order; the rest is yours.`
      : 'GatePass takes no fee: the whole ticket price is yours.';

  return (
    <section className="card" aria-labelledby="payout-account-heading">
      <h3 id="payout-account-heading">Payout account</h3>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!account ? (
        <>
          <p>
            Connect a payout account so money from ticket sales reaches your bank.{' '}
            {overview.required && 'Paid events can be published once it is set up.'}
          </p>
          <p className="muted">
            Stripe handles the identity checks and bank details; GatePass never sees them. {fee}
          </p>
          {isOwner ? (
            <form onSubmit={onStart} className="inline-form">
              <div className="field">
                <label htmlFor="payout-country">Country of your bank account</label>
                <select
                  id="payout-country"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                >
                  {countries.map((code) => (
                    <option key={code} value={code}>
                      {countryName(code)}
                    </option>
                  ))}
                </select>
              </div>
              <button type="submit" className="button" disabled={busy}>
                {busy ? 'Opening Stripe…' : 'Set up payouts'}
              </button>
            </form>
          ) : (
            <p className="muted">Ask an owner of this organization to set up payouts.</p>
          )}
        </>
      ) : (
        <>
          <dl className="details">
            <dt>Status</dt>
            <dd>
              {account.transfersActive ? (
                <span className="badge badge--ok">Ready to sell</span>
              ) : (
                <span className="badge badge--warn">Not ready</span>
              )}{' '}
              {statusSentence(overview)}
            </dd>
            <dt>Payouts to bank</dt>
            <dd>{account.payoutsEnabled ? 'On' : 'Not yet'}</dd>
            <dt>Country</dt>
            <dd>{countryName(account.country)}</dd>
            {account.requirementsDue.length > 0 && (
              <>
                <dt>Still needed</dt>
                <dd>
                  {account.requirementsDue.length}{' '}
                  {account.requirementsDue.length === 1 ? 'detail' : 'details'} for Stripe
                </dd>
              </>
            )}
          </dl>
          <p className="muted">{fee}</p>
          {isOwner && (
            <div className="button-row">
              {(!account.detailsSubmitted || account.requirementsDue.length > 0) && (
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void run(() => startOnboarding(orgId, account.country))}
                >
                  {busy ? 'Opening…' : 'Continue set-up'}
                </button>
              )}
              {overview.provider === 'stripe' && account.detailsSubmitted && (
                <button
                  type="button"
                  className="button button--ghost"
                  disabled={busy}
                  onClick={() => void openDashboard()}
                >
                  Open Stripe dashboard
                </button>
              )}
              <button type="button" className="link-button" onClick={onChanged} disabled={busy}>
                Check again
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function BalanceCard({ balance }: { balance: NonNullable<ConnectPayoutsOverview['balance']> }) {
  const currencies = [
    ...new Set([...balance.available, ...balance.pending].map((m) => m.currency)),
  ];
  const amount = (list: typeof balance.available, currency: string) =>
    list.filter((m) => m.currency === currency).reduce((sum, m) => sum + m.amount, 0);
  return (
    <section className="card" aria-labelledby="balance-heading">
      <h3 id="balance-heading">Balance in Stripe</h3>
      {currencies.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <div className="stat-row">
          {currencies.map((currency) => (
            <StatTile
              key={currency}
              label={`On the way to your bank (${currency})`}
              value={formatMoney(amount(balance.available, currency), currency)}
              detail={`${formatMoney(amount(balance.pending, currency), currency)} still clearing`}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function PayoutsTable({ payouts }: { payouts: ConnectPayoutsOverview['recentPayouts'] }) {
  return (
    <section className="card" aria-labelledby="recent-payouts-heading">
      <h3 id="recent-payouts-heading">Recent payouts</h3>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Arrives</th>
              <th scope="col">Amount</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {payouts.map((p) => (
              <tr key={p.id}>
                <td>{formatDate(p.arrivalDate)}</td>
                <td>{formatMoney(p.amount, p.currency)}</td>
                <td>{p.status.replace(/_/g, ' ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function EarningsCard({ orgId, overview }: { orgId: string; overview: PayoutsOverview }) {
  const ledger = overview.mode === 'ledger';
  const held = ledger ? [] : overview.earnings.filter((e) => e.withoutPayout > 0);
  return (
    <section className="card" aria-labelledby="earnings-heading">
      <h3 id="earnings-heading">Earnings</h3>
      {overview.earnings.length === 0 ? (
        <p className="muted">
          No paid orders yet. <Link to={`/orgs/${orgId}/events`}>Publish an event</Link> to start
          selling.
        </p>
      ) : (
        <>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Currency</th>
                  <th scope="col">Orders</th>
                  <th scope="col">Ticket sales</th>
                  <th scope="col">Refunded</th>
                  <th scope="col">Platform fees</th>
                  <th scope="col">Yours</th>
                </tr>
              </thead>
              <tbody>
                {overview.earnings.map((e) => (
                  <tr key={e.currency}>
                    <th scope="row">{e.currency}</th>
                    <td>{e.orders}</td>
                    <td>{formatMoney(e.gross, e.currency)}</td>
                    <td>{formatMoney(e.refunded, e.currency)}</td>
                    <td>{formatMoney(e.fees, e.currency)}</td>
                    <td>
                      <strong>{formatMoney(e.net, e.currency)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Counted from your GatePass orders.{' '}
            {ledger
              ? 'Refunds come out of what GatePass owes you.'
              : 'Refunds come out of your payout account.'}
          </p>
          {held.length > 0 && (
            <p className="notice">
              {held.map((e) => formatMoney(e.withoutPayout, e.currency)).join(' and ')} was paid
              before payouts were set up, so the platform holds it rather than your account.
            </p>
          )}
        </>
      )}
    </section>
  );
}
