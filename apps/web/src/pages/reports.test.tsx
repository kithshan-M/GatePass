import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventReport, OrganizerOrderPage, OrgReport } from '../api/types';
import { ColumnChart, niceTicks } from '../components/charts';
import { EventReportPage } from './EventReportPage';
import { ReportsPage } from './ReportsPage';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('niceTicks', () => {
  it('picks round steps that cover the data', () => {
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(100)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(1234)).toEqual([0, 500, 1000, 1500]);
    expect(niceTicks(0)).toEqual([0, 1]);
  });
});

describe('ColumnChart', () => {
  const data = [
    { key: 'a', label: '1 Dec', title: 'Tue, 1 Dec 2026', value: 4 },
    { key: 'b', label: '2 Dec', title: 'Wed, 2 Dec 2026', value: 0 },
    { key: 'c', label: '3 Dec', title: 'Thu, 3 Dec 2026', value: 9 },
  ];

  it('shows a tooltip on keyboard focus and offers a table view', () => {
    render(<ColumnChart title="Tickets sold per day" valueName="Tickets" data={data} />);
    const columns = screen.getAllByRole('img');
    expect(columns.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Tue, 1 Dec 2026: 4',
      'Wed, 2 Dec 2026: 0',
      'Thu, 3 Dec 2026: 9',
    ]);
    fireEvent.focus(columns[2]!);
    expect(screen.getByText('Thu, 3 Dec 2026')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows.map((r) => r.textContent)).toEqual([
      'DateTickets',
      'Tue, 1 Dec 20264',
      'Wed, 2 Dec 20260',
      'Thu, 3 Dec 20269',
    ]);
  });

  it('says so when there is nothing to plot', () => {
    render(<ColumnChart title="Sales" valueName="Tickets" data={[]} emptyText="No sales yet." />);
    expect(screen.getByText('No sales yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show as table' })).toBeNull();
  });
});

// ---------------------------------------------------------------------------

const report: EventReport = {
  event: {
    id: 'e1',
    title: 'Jazz Night',
    status: 'published',
    phase: 'on_sale',
    startsAt: '2027-03-01T13:30:00.000Z',
    endsAt: '2027-03-01T17:30:00.000Z',
    timezone: 'Asia/Colombo',
    currency: 'USD',
  },
  totals: {
    revenue: 19000,
    orders: 2,
    ticketsSold: 5,
    capacity: 20,
    checkedIn: 1,
    refundedOrders: 0,
    refundedAmount: 0,
  },
  tiers: [
    {
      id: 'front',
      name: 'Front',
      price: 5000,
      capacity: 10,
      sold: 3,
      checkedIn: 1,
      revenue: 15000,
    },
    { id: 'pit', name: 'Pit', price: 2000, capacity: 10, sold: 2, checkedIn: 0, revenue: 4000 },
  ],
  salesByDay: [{ date: '2026-12-03', tickets: 5, revenue: 19000 }],
  checkIns: [],
  checkInBucketMinutes: 15,
};

const orderPage: OrganizerOrderPage = {
  orders: [
    {
      id: 'o1',
      reference: 'GP-BOB12345',
      status: 'paid',
      buyer: { name: 'Bob Silva', email: 'bob@example.com' },
      ticketCount: 1,
      checkedIn: 0,
      total: 5000,
      currency: 'USD',
      createdAt: '2026-12-03T10:00:00.000Z',
      paidAt: '2026-12-03T10:00:00.000Z',
      refundedAt: null,
      refundReason: null,
      refundedAmount: 0,
    },
    {
      id: 'o2',
      reference: 'GP-ALICE234',
      status: 'paid',
      buyer: { name: 'Alice', email: 'alice@example.com' },
      ticketCount: 4,
      checkedIn: 2,
      total: 14000,
      currency: 'USD',
      createdAt: '2026-12-03T09:00:00.000Z',
      paidAt: '2026-12-03T09:00:00.000Z',
      refundedAt: null,
      refundReason: null,
      refundedAmount: 0,
    },
  ],
  page: 1,
  limit: 25,
  total: 2,
  totalPages: 1,
};

function renderAt(
  path: string,
  role: 'owner' | 'staff',
  extra: (url: string, init?: RequestInit) => Response | null = () => null,
) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const custom = extra(url, init);
    if (custom) return custom;
    if (url === '/api/v1/orgs/o1')
      return json(200, { org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz' }, role });
    if (url === '/api/v1/orgs/o1/events/e1/report') return json(200, report);
    if (url.startsWith('/api/v1/orgs/o1/events/e1/orders')) return json(200, orderPage);
    return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/orgs/:orgId/reports" element={<ReportsPage />} />
        <Route path="/orgs/:orgId/events/:eventId/report" element={<EventReportPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}

describe('EventReportPage', () => {
  it('leads with revenue and shows tiers, sales and orders', async () => {
    renderAt('/orgs/o1/events/e1/report', 'owner');
    expect(await screen.findByRole('heading', { name: 'Jazz Night' })).toBeTruthy();
    const hero = document.querySelector('.stat-tile--hero')!;
    expect(hero.querySelector('.stat-label')!.textContent).toBe('Revenue');
    expect(hero.querySelector('.stat-value')!.textContent).toBe('$190');
    expect(hero.querySelector('.stat-detail')!.textContent).toBe('2 orders');
    expect(screen.getByRole('meter', { name: 'Front · $50' }).getAttribute('aria-valuenow')).toBe(
      '3',
    );
    expect(screen.getByRole('img', { name: /: 5$/ })).toBeTruthy();
    expect(await screen.findByText('Bob Silva')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Download attendee list (CSV)' }).getAttribute('href'),
    ).toBe('/api/v1/orgs/o1/events/e1/attendees.csv');
  });

  it('refunds a whole order, with a reason for the buyer', async () => {
    const refunds: unknown[] = [];
    renderAt('/orgs/o1/events/e1/report', 'owner', (url, init) => {
      if (url === '/api/v1/orgs/o1/orders/o1')
        return json(200, {
          order: { id: 'o1' },
          tickets: [
            {
              id: 't1',
              code: 'T-T1AAAAAAAA',
              label: 'Front · Row A, Seat 1',
              tierName: 'Front',
              status: 'valid',
              checkedInAt: null,
              amount: 5000,
              refunded: false,
              refundable: true,
            },
          ],
        });
      if (url === '/api/v1/orgs/o1/orders/o1/refund') {
        refunds.push(JSON.parse(init!.body as string));
        return json(200, { order: { id: 'o1', status: 'refunded' } });
      }
      return null;
    });
    await screen.findByText('Bob Silva');
    fireEvent.click(screen.getAllByRole('button', { name: 'Refund…' })[0]!);
    const submit = await screen.findByRole('button', { name: 'Refund $50' });
    // No reason yet: nothing to send.
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason (sent to the buyer)'), {
      target: { value: '  Duplicate order ' },
    });
    fireEvent.click(submit);
    expect(
      await screen.findByText(
        'Refunded $50 for 1 ticket of GP-BOB12345. The buyer has been emailed.',
      ),
    ).toBeTruthy();
    // Everything left: no ticket list, so the order closes as refunded.
    expect(refunds).toEqual([{ reason: 'Duplicate order' }]);
  });

  it('refunds chosen tickets only, never ones already used', async () => {
    const refunds: unknown[] = [];
    renderAt('/orgs/o1/events/e1/report', 'owner', (url, init) => {
      if (url === '/api/v1/orgs/o1/orders/o2')
        return json(200, {
          order: { id: 'o2' },
          tickets: [
            {
              id: 't1',
              code: 'T-T1AAAAAAAA',
              label: 'Front · Row B, Seat 1',
              tierName: 'Front',
              status: 'valid',
              checkedInAt: '2026-12-20T19:00:00Z',
              amount: 3500,
              refunded: false,
              refundable: false,
            },
            {
              id: 't2',
              code: 'T-T2AAAAAAAA',
              label: 'Front · Row B, Seat 2',
              tierName: 'Front',
              status: 'valid',
              checkedInAt: '2026-12-20T19:00:00Z',
              amount: 3500,
              refunded: false,
              refundable: false,
            },
            {
              id: 't3',
              code: 'T-T3AAAAAAAA',
              label: 'Front · Row B, Seat 3',
              tierName: 'Front',
              status: 'valid',
              checkedInAt: null,
              amount: 3500,
              refunded: false,
              refundable: true,
            },
            {
              id: 't4',
              code: 'T-T4AAAAAAAA',
              label: 'Front · Row B, Seat 4',
              tierName: 'Front',
              status: 'valid',
              checkedInAt: null,
              amount: 3500,
              refunded: false,
              refundable: true,
            },
          ],
        });
      if (url === '/api/v1/orgs/o1/orders/o2/refund') {
        refunds.push(JSON.parse(init!.body as string));
        return json(200, { order: { id: 'o2', status: 'paid' } });
      }
      return null;
    });
    await screen.findByText('Alice');
    fireEvent.click(screen.getAllByRole('button', { name: 'Refund…' })[1]!);
    const used = (await screen.findByLabelText(/Row B, Seat 1/)) as HTMLInputElement;
    expect(used.disabled).toBe(true);
    expect(used.checked).toBe(false);
    expect(screen.getAllByText(/used at the door/)).toHaveLength(2);

    // Both refundable tickets start picked; keep only seat 3.
    expect(screen.getByRole('button', { name: 'Refund $70' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Row B, Seat 4/));
    fireEvent.change(screen.getByLabelText('Reason (sent to the buyer)'), {
      target: { value: 'Friend cannot come' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Refund $35' }));
    expect(
      await screen.findByText(
        'Refunded $35 for 1 ticket of GP-ALICE234. The buyer has been emailed.',
      ),
    ).toBeTruthy();
    expect(refunds).toEqual([{ reason: 'Friend cannot come', ticketIds: ['t3'] }]);
  });

  it('is for admins only', async () => {
    const fetchMock = renderAt('/orgs/o1/events/e1/report', 'staff');
    expect(await screen.findByText('Reports are available to admins and owners.')).toBeTruthy();
    expect(fetchMock.mock.calls.map(([u]) => u)).not.toContain('/api/v1/orgs/o1/events/e1/report');
  });
});

describe('ReportsPage', () => {
  const summary: OrgReport = {
    totals: {
      events: 2,
      ticketsSold: 6,
      orders: 3,
      revenue: [
        { currency: 'USD', amount: 19000 },
        { currency: 'LKR', amount: 200000 },
      ],
    },
    events: [
      {
        id: 'e1',
        title: 'Jazz Night',
        status: 'published',
        phase: 'on_sale',
        startsAt: '2027-03-01T13:30:00.000Z',
        timezone: 'Asia/Colombo',
        venue: 'Lotus Hall',
        currency: 'USD',
        capacity: 20,
        ticketsSold: 5,
        checkedIn: 1,
        orders: 2,
        revenue: 19000,
      },
    ],
  };

  it('shows revenue per currency, one hero figure, and links to each event', async () => {
    renderAt('/orgs/o1/reports', 'owner', (url) =>
      url === '/api/v1/orgs/o1/reports' ? json(200, summary) : null,
    );
    expect(await screen.findByText('Revenue in USD')).toBeTruthy();
    expect(screen.getByText('Revenue in LKR')).toBeTruthy();
    expect(document.querySelectorAll('.stat-tile--hero')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Jazz Night' }).getAttribute('href')).toBe(
      '/orgs/o1/events/e1/report',
    );
    expect(screen.getByText('1 (20%)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Reports' })).toBeTruthy();
  });

  it('hides reports from staff', async () => {
    renderAt('/orgs/o1/reports', 'staff');
    expect(await screen.findByText('Reports are available to admins and owners.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Reports' })).toBeNull();
  });
});
