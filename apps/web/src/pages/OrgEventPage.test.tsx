import { emptySeatMap } from '@gatepass/seatmap';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgEvent } from '../api/types';
import { OrgEventPage } from './OrgEventPage';

/** The event editing page: what to do next sits beside the forms. */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const base: OrgEvent = {
  id: 'e1',
  title: 'Kandy Nights',
  category: 'music',
  status: 'draft',
  phase: 'draft',
  venue: { name: 'Lotus Hall', city: 'Colombo', country: 'LK', timezone: 'Asia/Colombo' },
  startsAt: '2027-03-01T13:30:00.000Z',
  endsAt: '2027-03-01T17:30:00.000Z',
  currency: 'LKR',
  capacity: { seated: 0, standing: 50, total: 50 },
  priceRange: null,
  organizer: { name: 'Lotus Events', slug: 'lotus' },
  venueId: 'v1',
  description: '',
  salesStartAt: null,
  salesEndAt: null,
  maxTicketsPerOrder: 8,
  tiers: [],
  cancelReason: null,
  publishedAt: null,
  cancelledAt: null,
  publishIssues: [],
  seatMap: {
    ...emptySeatMap(),
    sections: [
      { kind: 'ga', id: 'pit', name: 'Pit', x: 100, y: 150, width: 200, height: 100, capacity: 50 },
    ],
  },
};

function renderPage(event: OrgEvent) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = String(input).replace('/api/v1', '');
      if (url === '/orgs/o1') {
        return json(200, { org: { id: 'o1', name: 'Lotus Events', slug: 'lotus' }, role: 'owner' });
      }
      if (url === '/orgs/o1/events/e1') return json(200, { event });
      return json(404, { error: { code: 'NOT_FOUND' } });
    }),
  );
  return render(
    <MemoryRouter initialEntries={['/orgs/o1/events/e1']}>
      <Routes>
        <Route path="/orgs/:orgId/events/:eventId" element={<OrgEventPage />} />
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

describe('event editing page', () => {
  it("lists what a draft still needs, and won't publish until it's done", async () => {
    renderPage({ ...base, publishIssues: ['Add at least one ticket tier', 'Set a price for Pit'] });
    const side = within(await screen.findByRole('region', { name: 'Ready to publish?' }));
    expect(side.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Add at least one ticket tier',
      'Set a price for Pit',
    ]);
    expect(
      (side.getByRole('button', { name: 'Publish event' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(side.getByRole('button', { name: 'Delete draft' })).toBeTruthy();
    // Drafts aren't public yet.
    expect(screen.queryByRole('link', { name: 'View public page' })).toBeNull();
  });

  it('shows a ready draft as ready', async () => {
    renderPage(base);
    const side = within(await screen.findByRole('region', { name: 'Ready to publish?' }));
    expect(side.getByText('Everything is in place.')).toBeTruthy();
    expect(
      (side.getByRole('button', { name: 'Publish event' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('a published event offers check-in, the report, the public page and cancelling', async () => {
    renderPage({ ...base, status: 'published', phase: 'on_sale', publishedAt: base.startsAt });
    expect((await screen.findByRole('link', { name: 'Check-in' })).getAttribute('href')).toBe(
      '/orgs/o1/events/e1/check-in',
    );
    expect(screen.getByRole('link', { name: 'View public page' }).getAttribute('href')).toBe(
      '/events/e1',
    );
    const actions = within(screen.getByRole('region', { name: 'Actions' }));
    expect(actions.getByRole('link', { name: 'Sales report' })).toBeTruthy();
    expect(actions.getByRole('button', { name: 'Cancel event' })).toBeTruthy();
    // The summary beside the forms.
    const glance = within(screen.getByRole('region', { name: 'At a glance' }));
    expect(glance.getByText('Up to 8')).toBeTruthy();
    expect(glance.getByText('From publishing until it starts')).toBeTruthy();
  });
});
