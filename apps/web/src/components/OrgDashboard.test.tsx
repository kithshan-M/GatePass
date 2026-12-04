import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventSummary, OrgReport } from '../api/types';
import { OrgDashboard } from './OrgDashboard';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const event = (extra: Partial<EventSummary>): EventSummary =>
  ({
    id: 'e1',
    title: 'Kandy Nights',
    category: 'music',
    phase: 'on_sale',
    startsAt: '2027-03-01T13:30:00.000Z',
    endsAt: '2027-03-01T16:30:00.000Z',
    currency: 'LKR',
    priceRange: { min: 250_000, max: 250_000 },
    venue: { name: 'Lotus Hall', city: 'Colombo', timezone: 'Asia/Colombo' },
    ...extra,
  }) as EventSummary;

const report: OrgReport = {
  totals: {
    events: 1,
    ticketsSold: 40,
    orders: 25,
    revenue: [{ currency: 'LKR', amount: 10_000_000 }],
  },
  events: [
    {
      id: 'e1',
      title: 'Kandy Nights',
      status: 'published',
      phase: 'on_sale',
      startsAt: '2027-03-01T13:30:00.000Z',
      timezone: 'Asia/Colombo',
      venue: 'Lotus Hall',
      currency: 'LKR',
      capacity: 100,
      ticketsSold: 40,
      checkedIn: 10,
      orders: 25,
      revenue: 10_000_000,
    },
  ],
};

let urls: string[] = [];
function stub(routes: Record<string, unknown>) {
  urls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = String(input).replace('/api/v1', '');
      urls.push(url);
      return url in routes ? json(200, routes[url]) : json(404, { error: { code: 'NOT_FOUND' } });
    }),
  );
}

const renderDashboard = (role: 'owner' | 'staff') =>
  render(
    <MemoryRouter>
      <OrgDashboard orgId="o1" role={role} />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('organization dashboard', () => {
  it('shows owners the headline numbers, what is coming up, and shortcuts', async () => {
    stub({
      '/orgs/o1/events': {
        events: [event({}), event({ id: 'e2', title: 'Draft Gig', phase: 'draft' })],
      },
      '/orgs/o1/venues': { venues: [{ id: 'v1' }] },
      '/orgs/o1/reports': report,
    });
    renderDashboard('owner');

    expect(await screen.findByText('LKR 100,000')).toBeTruthy();
    expect(screen.getByText('25 orders')).toBeTruthy();
    expect(screen.getByText('25%')).toBeTruthy(); // 10 of 40 checked in
    expect(screen.getByText('1 draft')).toBeTruthy();

    const upcoming = within(screen.getByRole('region', { name: 'Upcoming events' }));
    expect(upcoming.getByRole('link', { name: 'Kandy Nights' }).getAttribute('href')).toBe(
      '/orgs/o1/events/e1',
    );
    expect(upcoming.queryByText('Draft Gig')).toBeNull();
    expect(upcoming.getByRole('link', { name: 'Check-in' }).getAttribute('href')).toBe(
      '/orgs/o1/events/e1/check-in',
    );
    expect(upcoming.getByRole('link', { name: 'Report' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Quick actions' })).toBeTruthy();
    // Everything is set up: no checklist.
    expect(screen.queryByRole('region', { name: 'Get set up' })).toBeNull();
  });

  it('walks a new organization through getting started', async () => {
    stub({
      '/orgs/o1/events': { events: [] },
      '/orgs/o1/venues': { venues: [] },
      '/orgs/o1/reports': {
        ...report,
        events: [],
        totals: { events: 0, ticketsSold: 0, orders: 0, revenue: [] },
      },
    });
    renderDashboard('owner');
    const steps = within(await screen.findByRole('region', { name: 'Get set up' }));
    expect(steps.getByRole('link', { name: 'Add a venue and draw its seat map' })).toBeTruthy();
    expect(steps.getByRole('link', { name: 'Create your first event' })).toBeTruthy();
  });

  it('shows staff their events to check in, without money or reports', async () => {
    stub({ '/orgs/o1/events': { events: [event({})] }, '/orgs/o1/venues': { venues: [] } });
    renderDashboard('staff');
    const upcoming = within(await screen.findByRole('region', { name: 'Upcoming events' }));
    expect(upcoming.getByRole('link', { name: 'Check-in' })).toBeTruthy();
    expect(upcoming.queryByRole('link', { name: 'Report' })).toBeNull();
    expect(screen.queryByText('Revenue')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Quick actions' })).toBeNull();
    expect(urls).not.toContain('/orgs/o1/reports');
  });
});
