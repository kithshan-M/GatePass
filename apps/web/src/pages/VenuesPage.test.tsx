import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VenuesPage } from './VenuesPage';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = String(input).replace('/api/v1', '');
      if (url === '/orgs/o1') {
        return json(200, { org: { id: 'o1', name: 'Lotus Events', slug: 'lotus' }, role: 'staff' });
      }
      if (url === '/orgs/o1/venues') {
        return json(200, {
          venues: [
            {
              id: 'v1',
              name: 'Lotus Hall',
              city: 'Colombo',
              country: 'LK',
              timezone: 'Asia/Colombo',
              capacity: { seated: 127, standing: 300, total: 427 },
              sectionCount: 2,
              updatedAt: '2026-12-01T10:00:00.000Z',
            },
          ],
        });
      }
      return json(404, { error: { code: 'NOT_FOUND' } });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('venues list', () => {
  it('shows each venue as a card with its capacity, seated and standing', async () => {
    render(
      <MemoryRouter initialEntries={['/orgs/o1/venues']}>
        <Routes>
          <Route path="/orgs/:orgId/venues" element={<VenuesPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: 'Lotus Hall' });
    expect(link.getAttribute('href')).toBe('/orgs/o1/venues/v1');
    const card = within(link.closest('li')!);
    expect(card.getByText('Colombo, LK · 2 sections')).toBeTruthy();
    expect(card.getByRole('img', { name: '127 seated, 300 standing' })).toBeTruthy();
    // Staff can look but not add venues.
    expect(screen.queryByRole('heading', { name: 'New venue' })).toBeNull();
  });
});
