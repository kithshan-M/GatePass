import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LedgerPayoutsOverview, Order } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { Layout } from '../components/Layout';
import { AdminPayoutsPage } from './AdminPayoutsPage';
import { OrderPage } from './OrderPage';
import { PayoutsPage } from './PayoutsPage';

/** Phase 15 in the web app: paying with PayHere, and bank payouts. */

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
      if (!route) return json(404, { error: { code: 'NOT_FOUND', message: `no stub: ${url}` } });
      return route();
    }),
  );
}

const order = (extra: Partial<Order> = {}): Order => ({
  id: 'o1',
  reference: 'GP-ABCD2345',
  status: 'pending_payment',
  eventId: 'e1',
  event: {
    title: 'Kandy Nights',
    startsAt: '2027-03-01T13:30:00.000Z',
    venue: 'Lotus Hall, Colombo',
    timezone: 'Asia/Colombo',
  },
  items: [
    {
      kind: 'seat',
      seatId: 'front/A-1',
      section: 'Front',
      row: 'A',
      number: 1,
      tierName: 'Front',
      price: 250_000,
    },
  ],
  ticketCount: 1,
  total: 250_000,
  pricing: {
    subtotal: 250_000,
    discount: 0,
    fees: 0,
    tax: 0,
    taxInclusive: false,
    taxName: null,
    taxRateBps: 0,
  },
  promoCode: null,
  refundedAmount: 0,
  refunds: [],
  currency: 'LKR',
  payment: { provider: 'payhere' },
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  paidAt: null,
  failureReason: null,
  refundedAt: null,
  refundReason: null,
  ticketsIssuedAt: null,
  ticketsEmailedAt: null,
  createdAt: new Date().toISOString(),
  ...extra,
});

function renderAt(path: string, pattern: string, element: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={pattern} element={element} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body
    .querySelectorAll('form[action^="https://sandbox.payhere.lk"]')
    .forEach((f) => f.remove());
});

describe('paying with PayHere', () => {
  it('asks for a mobile number, then posts the signed form to PayHere', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    const fields = {
      merchant_id: '1211149',
      order_id: 'o1',
      amount: '2500.00',
      currency: 'LKR',
      hash: 'ABC123',
    };
    stubApi({
      'GET /orders/o1': () => json(200, { order: order() }),
      'GET /payments/config': () => json(200, { provider: 'payhere', publishableKey: null }),
      'POST /orders/o1/hosted-checkout': () =>
        json(200, { form: { action: 'https://sandbox.payhere.lk/pay/checkout', fields } }),
    });
    renderAt('/orders/o1', '/orders/:orderId', <OrderPage />);

    const pay = await screen.findByRole('button', { name: /Pay .*2,500.* with PayHere/ });
    expect((pay as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Mobile number'), { target: { value: '077 123 4567' } });
    fireEvent.click(pay);

    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ phone: '077 123 4567' });
    const form = submit.mock.contexts[0] as HTMLFormElement;
    expect(form.method).toBe('post');
    expect(form.action).toBe('https://sandbox.payhere.lk/pay/checkout');
    expect(
      Object.fromEntries([...form.querySelectorAll('input')].map((i) => [i.name, i.value])),
    ).toEqual(fields);
  });

  it('shows the API’s answer when the number is refused', async () => {
    stubApi({
      'GET /orders/o1': () => json(200, { order: order() }),
      'GET /payments/config': () => json(200, { provider: 'payhere', publishableKey: null }),
      'POST /orders/o1/hosted-checkout': () =>
        json(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Request validation failed',
            details: { fieldErrors: { phone: ['enter a phone number, e.g. 0771234567'] } },
          },
        }),
    });
    renderAt('/orders/o1', '/orders/:orderId', <OrderPage />);
    fireEvent.change(await screen.findByLabelText('Mobile number'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: /with PayHere/ }));
    expect(await screen.findByText('enter a phone number, e.g. 0771234567')).toBeTruthy();
  });

  it('back from PayHere, waits for the payment to be confirmed', async () => {
    let looks = 0;
    stubApi({
      'GET /orders/o1': () =>
        json(200, {
          order:
            ++looks < 3 ? order() : order({ status: 'paid', paidAt: new Date().toISOString() }),
        }),
      'GET /payments/config': () => json(200, { provider: 'payhere', publishableKey: null }),
      'GET /orders/o1/tickets': () => json(200, { tickets: [] }),
    });
    renderAt('/orders/o1?payment=returned', '/orders/:orderId', <OrderPage />);
    expect(await screen.findByRole('heading', { name: 'Confirming your payment…' })).toBeTruthy();
    expect(screen.queryByLabelText('Mobile number')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Confirming your payment…')).toBeNull(), {
      timeout: 5000,
    });
    expect(looks).toBeGreaterThanOrEqual(3);
  });

  it('after leaving PayHere without paying, offers to try again', async () => {
    stubApi({
      'GET /orders/o1': () => json(200, { order: order() }),
      'GET /payments/config': () => json(200, { provider: 'payhere', publishableKey: null }),
    });
    renderAt('/orders/o1?payment=cancelled', '/orders/:orderId', <OrderPage />);
    expect(
      await screen.findByText('You left PayHere without paying. You can try again.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Mobile number')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------

const ledger = (extra: Partial<LedgerPayoutsOverview> = {}): LedgerPayoutsOverview => ({
  mode: 'ledger',
  provider: 'payhere',
  required: true,
  feeBps: 500,
  payoutDelayDays: 3,
  bankAccount: null,
  balances: [{ currency: 'LKR', available: 75_000, pending: 475_000, paidOut: 400_000 }],
  payouts: [
    {
      id: 'p1',
      currency: 'LKR',
      amount: 400_000,
      reference: 'CBC-TT-001',
      paidAt: '2026-12-04T10:00:00.000Z',
      note: null,
    },
  ],
  earnings: [],
  ...extra,
});

describe('payouts by bank transfer', () => {
  it('shows what is owed, past payouts, and lets an owner add bank details', async () => {
    let saved = false;
    stubApi({
      'GET /orgs/org1': () =>
        json(200, { org: { id: 'org1', name: 'Lotus Events', slug: 'lotus' }, role: 'owner' }),
      'GET /orgs/org1/payouts': () =>
        json(
          200,
          ledger(
            saved
              ? {
                  bankAccount: {
                    bankName: 'Commercial Bank',
                    branch: 'Colombo 03',
                    accountName: 'Lotus Events',
                    last4: '6789',
                    updatedAt: '2026-12-04T10:00:00.000Z',
                  },
                }
              : {},
          ),
        ),
      'PUT /orgs/org1/payouts/bank-account': () => {
        saved = true;
        return json(200, { bankAccount: {} });
      },
    });
    renderAt('/orgs/org1/payouts', '/orgs/:orgId/payouts', <PayoutsPage />);

    expect(await screen.findByRole('heading', { name: 'What GatePass owes you' })).toBeTruthy();
    const row = screen.getByRole('rowheader', { name: 'LKR' }).closest('tr')!;
    expect(row.textContent).toMatch(/LKR.*750.*4,750.*4,000/);
    expect(screen.getByText('CBC-TT-001')).toBeTruthy();
    expect(
      screen.getByText(/Paid events can be published once GatePass knows where to pay you/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Add bank details' }));
    fireEvent.change(screen.getByLabelText('Bank'), { target: { value: 'Commercial Bank' } });
    fireEvent.change(screen.getByLabelText('Branch'), { target: { value: 'Colombo 03' } });
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Lotus Events' } });
    fireEvent.change(screen.getByLabelText('Account number'), {
      target: { value: '8001 2345 6789' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save bank details' }));

    expect(await screen.findByText('•••• 6789')).toBeTruthy();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      bankName: 'Commercial Bank',
      branch: 'Colombo 03',
      accountName: 'Lotus Events',
      accountNumber: '8001 2345 6789',
    });
  });

  it('admins can look, but only owners change bank details', async () => {
    stubApi({
      'GET /orgs/org1': () =>
        json(200, { org: { id: 'org1', name: 'Lotus Events', slug: 'lotus' }, role: 'admin' }),
      'GET /orgs/org1/payouts': () => json(200, ledger()),
    });
    renderAt('/orgs/org1/payouts', '/orgs/:orgId/payouts', <PayoutsPage />);
    expect(await screen.findByText('Only owners can change where the money goes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /bank details/ })).toBeNull();
  });
});

describe('admin payouts page', () => {
  it('shows where to send the money, and records a transfer once made', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let recorded = false;
    stubApi({
      'GET /admin/payouts': () =>
        json(200, {
          payoutDelayDays: 3,
          organizations: [
            {
              org: { id: 'org1', name: 'Lotus Events', slug: 'lotus' },
              bankAccount: {
                bankName: 'Commercial Bank',
                branch: 'Colombo 03',
                accountName: 'Lotus Events (Pvt) Ltd',
                accountNumber: '800123456789',
                updatedAt: '2026-12-04T10:00:00.000Z',
              },
              balances: [
                {
                  currency: 'LKR',
                  available: recorded ? 0 : 475_000,
                  pending: 0,
                  paidOut: recorded ? 475_000 : 0,
                },
              ],
            },
          ],
        }),
      'POST /admin/orgs/org1/payouts': () => {
        recorded = true;
        return json(201, { payout: {} });
      },
    });
    renderAt('/admin/payouts', '/admin/payouts', <AdminPayoutsPage />);

    expect(await screen.findByText('800123456789')).toBeTruthy();
    // Pre-filled with everything payable.
    expect((screen.getByLabelText('Amount sent (LKR)') as HTMLInputElement).value).toBe('4750.00');
    fireEvent.change(screen.getByLabelText('Bank reference'), {
      target: { value: 'CBC-TT-20261204-001' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record payout' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Record payout' })).toBeNull());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      currency: 'LKR',
      amount: 475_000,
      reference: 'CBC-TT-20261204-001',
    });
  });

  it('tells everyone else it is for GatePass staff', async () => {
    stubApi({});
    renderAt('/admin/payouts', '/admin/payouts', <AdminPayoutsPage />);
    expect((await screen.findByRole('alert')).textContent).toBe('This page is for GatePass staff.');
  });
});

describe('demo banner', () => {
  function renderShell() {
    return render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<h1>Home</h1>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
  }

  it("on a demo site, says payments are test-only and shows PayHere's test card", async () => {
    stubApi({
      'GET /payments/config': () =>
        json(200, { provider: 'payhere', publishableKey: null, demo: true }),
      'GET /auth/me': () => json(401, { error: { code: 'UNAUTHORIZED', message: 'No' } }),
    });
    renderShell();
    const banner = await screen.findByRole('note');
    expect(banner.textContent).toBe(
      "Demo site. Payments are test-only: nothing is charged and the tickets aren't real. Pay with PayHere's test card 4916 2175 0161 1292 (any name, expiry date and CVV).",
    );
  });

  it('shows nothing on a real site', async () => {
    stubApi({
      'GET /payments/config': () => json(200, { provider: 'payhere', publishableKey: null }),
      'GET /auth/me': () => json(401, { error: { code: 'UNAUTHORIZED', message: 'No' } }),
    });
    renderShell();
    await screen.findByRole('heading', { name: 'Home' });
    await waitFor(() => expect(calls.some((c) => c.url === '/payments/config')).toBe(true));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('repeats the test card on the PayHere payment step', async () => {
    stubApi({
      'GET /orders/o1': () => json(200, { order: order() }),
      'GET /payments/config': () =>
        json(200, { provider: 'payhere', publishableKey: null, demo: true }),
    });
    renderAt('/orders/o1', '/orders/:orderId', <OrderPage />);
    expect(await screen.findByText('4916 2175 0161 1292')).toBeTruthy();
  });
});
