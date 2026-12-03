import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Order, Ticket } from '../api/types';
import { OrderPage } from './OrderPage';
import { TicketPage } from './TicketPage';
import { TicketsPage, groupByEvent } from './TicketsPage';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const DAY = 24 * 3600_000;
const event = (title: string, inDays: number) => ({
  title,
  startsAt: new Date(Date.now() + inDays * DAY).toISOString(),
  endsAt: new Date(Date.now() + inDays * DAY + 3 * 3600_000).toISOString(),
  venue: 'Lotus Hall, Colombo',
  timezone: 'Asia/Colombo',
});

const ticket = (
  id: string,
  eventId: string,
  ev: Ticket['event'],
  extra: Partial<Ticket> = {},
): Ticket => ({
  id,
  code: `T-${id.toUpperCase().padEnd(10, 'X')}`,
  qr: `GP1.${id}.sig`,
  status: 'valid',
  checkedInAt: null,
  kind: 'seat',
  label: `Front · Row A, Seat ${id.length}`,
  tierName: 'Front',
  price: 5000,
  currency: 'USD',
  holderName: 'Alice',
  orderId: 'o1',
  orderReference: 'GP-ABCD2345',
  eventId,
  event: ev,
  ...extra,
});

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/tickets" element={<TicketsPage />} />
        <Route path="/tickets/:ticketId" element={<TicketPage />} />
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

describe('groupByEvent', () => {
  it('keeps the API order and groups tickets per event', () => {
    const a = event('A', 1);
    const b = event('B', 2);
    const groups = groupByEvent([ticket('1', 'a', a), ticket('2', 'b', b), ticket('3', 'a', a)]);
    expect(groups.map((g) => [g.eventId, g.tickets.map((t) => t.id)])).toEqual([
      ['a', ['1', '3']],
      ['b', ['2']],
    ]);
  });
});

describe('TicketsPage', () => {
  it('shows upcoming events first and past events separately, with QR codes', async () => {
    const tickets = [
      ticket('aa', 'past', event('Last Year Gala', -30)),
      ticket('bb', 'soon', event('Jazz Night', 3)),
      ticket('cc', 'soon', event('Jazz Night', 3), { checkedInAt: new Date().toISOString() }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, { tickets })),
    );
    renderAt('/tickets');

    const headings = await screen.findAllByRole('heading', { level: 2 });
    expect(headings.map((h) => h.textContent)).toEqual([
      'Jazz Night',
      'Past events',
      'Last Year Gala',
    ]);

    const jazz = screen.getByRole('heading', { name: 'Jazz Night' }).closest('section')!;
    expect(within(jazz).getAllByRole('link', { name: /Front · Row A/ })).toHaveLength(2);
    expect(within(jazz).getByText('Valid')).toBeTruthy();
    expect(within(jazz).getByText('Used')).toBeTruthy();
    expect(jazz.querySelector('img')!.getAttribute('src')).toBe('/api/v1/tickets/bb/qr.svg');
  });

  it('points people without tickets to the catalog', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, { tickets: [] })),
    );
    renderAt('/tickets');
    expect(await screen.findByRole('link', { name: 'Find an event' })).toBeTruthy();
  });
});

describe('TicketPage', () => {
  it('shows a large QR code and the manual entry code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, { ticket: ticket('dd', 'e1', event('Jazz Night', 3)) })),
    );
    renderAt('/tickets/dd');
    const img = await screen.findByRole('img', { name: 'QR code for ticket T-DDXXXXXXXX' });
    expect(img.getAttribute('src')).toBe('/api/v1/tickets/dd/qr.svg');
    expect(screen.getByText('T-DDXXXXXXXX')).toBeTruthy();
    expect(screen.getByText(/Show this code at the entrance/)).toBeTruthy();
  });

  it('makes a void ticket obviously unusable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(200, { ticket: ticket('ee', 'e1', event('Jazz Night', 3), { status: 'void' }) }),
      ),
    );
    renderAt('/tickets/ee');
    expect(await screen.findByText(/no longer valid/)).toBeTruthy();
    expect(screen.queryByText(/Show this code at the entrance/)).toBeNull();
  });
});

describe('paid order page', () => {
  const paid: Order = {
    id: 'o1',
    reference: 'GP-ABCD2345',
    status: 'paid',
    eventId: 'e1',
    event: { ...event('Jazz Night', 3) },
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
    ],
    ticketCount: 1,
    total: 5000,
    pricing: {
      subtotal: 5000,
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
    payment: { provider: 'simulated' },
    expiresAt: new Date().toISOString(),
    paidAt: new Date().toISOString(),
    failureReason: null,
    refundedAt: null,
    refundReason: null,
    ticketsIssuedAt: new Date().toISOString(),
    ticketsEmailedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };

  it('lists the tickets and can email them again', async () => {
    let resends = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/payments/config')
          return json(200, { provider: 'simulated', publishableKey: null });
        if (url === '/api/v1/tickets?orderId=o1') {
          return json(200, { tickets: [ticket('ff', 'e1', event('Jazz Night', 3))] });
        }
        if (url === '/api/v1/orders/o1/resend-tickets') {
          return ++resends === 1
            ? json(202, { queued: true })
            : json(429, { error: { code: 'TOO_MANY_REQUESTS', message: 'Please wait a minute.' } });
        }
        return json(200, { order: paid });
      }),
    );
    renderAt('/orders/o1');

    expect(await screen.findByRole('link', { name: 'Front · Row A, Seat 2' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Email my tickets again' }));
    expect(await screen.findByText('Sent. Check your inbox in a minute.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Email my tickets again' }));
    expect(await screen.findByText('Please wait a minute.')).toBeTruthy();
  });
});
