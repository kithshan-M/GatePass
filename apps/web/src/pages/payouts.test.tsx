import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectPayoutsOverview, Role } from '../api/types';
import { goTo } from '../lib/redirect';
import { PayoutsPage } from './PayoutsPage';
import { SimulatedOnboardingPage } from './SimulatedOnboardingPage';

vi.mock('../lib/redirect', () => ({ goTo: vi.fn() }));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Call = { url: string; method: string; body: unknown };
let calls: Call[];

function stubApi(routes: Record<string, () => Response>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input).replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const route = routes[`${method} ${url}`];
      return route ? route() : json(404, { error: { code: 'NOT_FOUND', message: url } });
    }),
  );
}

const org = (role: Role) => () =>
  json(200, { org: { id: 'o1', name: 'Lotus Events', slug: 'lotus' }, role });

const overview = (extra: Partial<ConnectPayoutsOverview> = {}): ConnectPayoutsOverview => ({
  provider: 'stripe',
  required: true,
  feeBps: 250,
  account: null,
  balance: null,
  recentPayouts: [],
  earnings: [],
  ...extra,
});

const readyAccount = {
  country: 'US',
  transfersActive: true,
  payoutsEnabled: true,
  detailsSubmitted: true,
  requirementsDue: [],
  disabledReason: null,
  checkedAt: '2026-12-03T10:00:00Z',
};

function renderAt(path: string, { strict = false } = {}) {
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/orgs/:orgId/payouts" element={<PayoutsPage />} />
        <Route
          path="/orgs/:orgId/payouts/simulated-onboarding"
          element={<SimulatedOnboardingPage />}
        />
        <Route path="/orgs/:orgId/events" element={<p>events page</p>} />
      </Routes>
    </MemoryRouter>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const posts = (url: string) => calls.filter((c) => c.method === 'POST' && c.url === url);

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
  vi.mocked(goTo).mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('payouts page', () => {
  it('lets an owner start set-up in their country and sends them to Stripe', async () => {
    stubApi({
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () => json(200, overview()),
      'POST /orgs/o1/payouts/onboarding': () =>
        json(200, { url: 'https://connect.stripe.com/setup/x' }),
    });
    renderAt('/orgs/o1/payouts');
    expect(await screen.findByText(/GatePass keeps 2.5% of each paid order/)).toBeTruthy();
    expect(screen.getByText(/Paid events can be published once it is set up/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Country of your bank account'), {
      target: { value: 'GB' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set up payouts' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://connect.stripe.com/setup/x'));
    expect(posts('/orgs/o1/payouts/onboarding')[0]!.body).toEqual({ country: 'GB' });
  });

  it('offers only Stripe-supported countries with real payments', async () => {
    stubApi({ 'GET /orgs/o1': org('owner'), 'GET /orgs/o1/payouts': () => json(200, overview()) });
    renderAt('/orgs/o1/payouts');
    const select = (await screen.findByLabelText(
      'Country of your bank account',
    )) as HTMLSelectElement;
    const codes = [...select.options].map((o) => o.value);
    expect(codes).toContain('US');
    expect(codes).not.toContain('LK');
  });

  it('tells admins to ask an owner', async () => {
    stubApi({ 'GET /orgs/o1': org('admin'), 'GET /orgs/o1/payouts': () => json(200, overview()) });
    renderAt('/orgs/o1/payouts');
    expect(
      await screen.findByText('Ask an owner of this organization to set up payouts.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up payouts' })).toBeNull();
  });

  it('shows a ready account, balance, payouts and earnings', async () => {
    stubApi({
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () =>
        json(
          200,
          overview({
            account: readyAccount,
            balance: {
              available: [{ amount: 4875, currency: 'USD' }],
              pending: [{ amount: 1200, currency: 'USD' }],
            },
            recentPayouts: [
              {
                id: 'po_1',
                amount: 4875,
                currency: 'USD',
                status: 'in_transit',
                arrivalDate: '2026-12-05T00:00:00Z',
              },
            ],
            earnings: [
              {
                currency: 'USD',
                orders: 2,
                gross: 10000,
                refunded: 5000,
                fees: 125,
                net: 4875,
                withoutPayout: 3000,
              },
            ],
          }),
        ),
      'POST /orgs/o1/payouts/dashboard': () =>
        json(200, { url: 'https://connect.stripe.com/express/x' }),
    });
    renderAt('/orgs/o1/payouts');
    expect(await screen.findByText('Ready to sell')).toBeTruthy();
    expect(screen.getByText(/ticket money is paid out to your bank/)).toBeTruthy();
    expect(screen.getByText('in transit')).toBeTruthy();
    const row = screen.getByRole('row', { name: /USD/ });
    expect(row.textContent).toContain('$48.75');
    expect(screen.getByText(/\$30 was paid before payouts were set up/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue set-up' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open Stripe dashboard' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://connect.stripe.com/express/x'));
  });

  it('asks to continue when Stripe still needs details', async () => {
    stubApi({
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () =>
        json(
          200,
          overview({
            account: {
              ...readyAccount,
              transfersActive: false,
              detailsSubmitted: false,
              requirementsDue: ['external_account', 'individual.dob.day'],
            },
          }),
        ),
    });
    renderAt('/orgs/o1/payouts');
    expect(await screen.findByText('Not ready')).toBeTruthy();
    expect(screen.getByText('2 details for Stripe')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue set-up' })).toBeTruthy();
  });

  it('gets a fresh link once when Stripe says the old one expired', async () => {
    stubApi({
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () =>
        json(
          200,
          overview({
            account: { ...readyAccount, transfersActive: false, detailsSubmitted: false },
          }),
        ),
      'POST /orgs/o1/payouts/onboarding': () =>
        json(200, { url: 'https://connect.stripe.com/setup/y' }),
    });
    renderAt('/orgs/o1/payouts?onboarding=refresh', { strict: true });
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://connect.stripe.com/setup/y'));
    expect(posts('/orgs/o1/payouts/onboarding')).toHaveLength(1);
    expect(posts('/orgs/o1/payouts/onboarding')[0]!.body).toEqual({ country: 'US' });
  });

  it('says when payments are simulated', async () => {
    stubApi({
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () =>
        json(200, overview({ provider: 'simulated', required: false, feeBps: 0 })),
    });
    renderAt('/orgs/o1/payouts');
    expect(await screen.findByText(/No money moves and onboarding is simulated/)).toBeTruthy();
    expect(screen.getByText(/GatePass takes no fee/)).toBeTruthy();
  });
});

describe('simulated onboarding', () => {
  it('completes and returns to the payouts page', async () => {
    stubApi({
      'POST /orgs/o1/payouts/simulated-onboarding': () => json(200, overview()),
      'GET /orgs/o1': org('owner'),
      'GET /orgs/o1/payouts': () =>
        json(200, overview({ provider: 'simulated', account: readyAccount })),
    });
    renderAt('/orgs/o1/payouts/simulated-onboarding');
    fireEvent.click(screen.getByRole('button', { name: 'Complete set-up' }));
    expect(await screen.findByText(/Welcome back/)).toBeTruthy();
    expect(posts('/orgs/o1/payouts/simulated-onboarding')[0]!.body).toEqual({
      outcome: 'complete',
    });
  });
});
