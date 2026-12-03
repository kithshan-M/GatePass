import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '../api/types';
import { OrderPage } from './OrderPage';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const pending: Order = {
  id: 'o1',
  reference: 'GP-ABCD2345',
  status: 'pending_payment',
  eventId: 'e1',
  event: {
    title: 'Jazz Night',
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
      price: 5000,
    },
    {
      kind: 'standing',
      sectionId: 'pit',
      section: 'Pit',
      quantity: 2,
      tierName: 'Pit',
      unitPrice: 2000,
      price: 4000,
    },
  ],
  ticketCount: 3,
  total: 9000,
  pricing: {
    subtotal: 9000,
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
  currency: 'USD',
  payment: { provider: 'simulated', clientSecret: 'sim_pi_1_secret_x' },
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  paidAt: null,
  failureReason: null,
  refundedAt: null,
  refundReason: null,
  ticketsIssuedAt: null,
  ticketsEmailedAt: null,
  createdAt: new Date().toISOString(),
};

function renderOrder() {
  return render(
    <MemoryRouter initialEntries={['/orders/o1']}>
      <Routes>
        <Route path="/orders/:orderId" element={<OrderPage />} />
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
});

describe('OrderPage', () => {
  it('takes a simulated payment and shows the confirmation', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/v1/payments/config')
        return json(200, { provider: 'simulated', publishableKey: null });
      if (url === '/api/v1/orders/o1/simulate') {
        return json(200, {
          order: {
            ...pending,
            status: 'paid',
            paidAt: new Date().toISOString(),
            payment: { provider: 'simulated' },
          },
        });
      }
      return json(200, { order: pending });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderOrder();

    expect(await screen.findByRole('heading', { name: 'Checkout' })).toBeTruthy();
    expect(screen.getByText('Front · Row A, Seat 1')).toBeTruthy();
    expect(screen.getByText('2 × Pit')).toBeTruthy();
    expect(
      screen.getByText(/Complete payment within 4:5\d|Complete payment within 5:00/),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pay $90 (simulated)' }));
    expect(await screen.findByRole('heading', { name: "You're going!" })).toBeTruthy();
    expect(screen.getAllByText('GP-ABCD2345').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Pay/ })).toBeNull();
  });

  it('shows a declined card and lets the buyer retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/v1/payments/config'
          ? json(200, { provider: 'simulated', publishableKey: null })
          : json(200, {
              order: {
                ...pending,
                payment: { ...pending.payment, lastError: 'Your card was declined.' },
              },
            }),
      ),
    );
    renderOrder();
    expect(await screen.findByText(/Your card was declined\. Please try again\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pay $90 (simulated)' })).toBeTruthy();
  });

  it('explains a refunded order', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/v1/payments/config'
          ? json(200, { provider: 'simulated', publishableKey: null })
          : json(200, {
              order: {
                ...pending,
                status: 'failed',
                failureReason: 'seats_unavailable',
                refundedAt: new Date().toISOString(),
                payment: { provider: 'simulated' },
              },
            }),
      ),
    );
    renderOrder();
    expect(await screen.findByRole('heading', { name: 'Payment refunded' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/refunded in full/);
  });
});
