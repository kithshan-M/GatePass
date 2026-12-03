import { emptySeatMap } from '@gatepass/seatmap';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogResult, EventSummary, OrgEvent } from '../api/types';
import { priceLabel } from '../components/events';
import { TierEditor } from '../seatmap/TierEditor';
import { CatalogPage } from './CatalogPage';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const summary: EventSummary = {
  id: 'e1',
  title: 'Colombo Jazz Night',
  category: 'music',
  status: 'published',
  phase: 'on_sale',
  venue: { name: 'Lotus Hall', city: 'Colombo', country: 'LK', timezone: 'Asia/Colombo' },
  startsAt: '2027-03-01T13:30:00.000Z',
  endsAt: '2027-03-01T17:30:00.000Z',
  currency: 'USD',
  capacity: { seated: 10, standing: 50, total: 60 },
  priceRange: { min: 1500, max: 5000 },
  organizer: { name: 'Jazz Fest', slug: 'jazz-fest' },
};

describe('priceLabel', () => {
  it('describes the price range', () => {
    expect(priceLabel(summary)).toMatch(/^From \$15/);
    expect(priceLabel({ ...summary, priceRange: { min: 0, max: 0 } })).toBe('Free');
    expect(priceLabel({ ...summary, priceRange: null })).toBeNull();
  });
});

describe('TierEditor', () => {
  const event: OrgEvent = {
    ...summary,
    status: 'draft',
    phase: 'draft',
    venueId: 'v1',
    description: '',
    salesStartAt: null,
    salesEndAt: null,
    maxTicketsPerOrder: 10,
    tiers: [],
    cancelReason: null,
    publishedAt: null,
    cancelledAt: null,
    publishIssues: [],
    seatMap: {
      ...emptySeatMap(),
      sections: [
        {
          kind: 'ga',
          id: 'pit',
          name: 'Pit',
          x: 100,
          y: 150,
          width: 200,
          height: 100,
          capacity: 50,
        },
        {
          kind: 'ga',
          id: 'lawn',
          name: 'Lawn',
          x: 400,
          y: 150,
          width: 200,
          height: 100,
          capacity: 80,
        },
      ],
    },
  };

  it('puts every section in the first tier and stops sections being in two tiers', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      json(200, {
        event: {
          ...event,
          tiers: JSON.parse(init.body as string).tiers.map((t: object) => ({ ...t, capacity: 0 })),
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onSaved = vi.fn();
    render(<TierEditor event={event} orgId="o1" editable onSaved={onSaved} />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }));
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '25.50' } });

    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }));
    const [first, second] = screen.getAllByRole('group', { name: 'Sections' });
    expect(within(first!).getByRole('button', { name: /Pit/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    // Pit is taken by the first tier, so the second can't select it.
    expect(
      (within(second!).getByRole('button', { name: /Pit/ }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Move Lawn from tier 1 to tier 2.
    fireEvent.click(within(first!).getByRole('button', { name: /Lawn/ }));
    fireEvent.click(within(second!).getByRole('button', { name: /Lawn/ }));
    fireEvent.change(screen.getAllByLabelText('Price (USD)')[1]!, { target: { value: '10' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save tickets' }));
    await screen.findByText('Saved.');

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.tiers).toEqual([
      expect.objectContaining({ name: 'General admission', price: 2550, sectionIds: ['pit'] }),
      expect.objectContaining({ name: 'Tier 2', price: 1000, sectionIds: ['lawn'] }),
    ]);
  });

  it('refuses invalid prices before calling the API', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<TierEditor event={event} orgId="o1" editable onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }));
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '12.345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tickets' }));
    expect(screen.getByRole('alert').textContent).toMatch(/valid price/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('saves an early-bird price, a booking fee and tax with the tiers', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json(200, { event }));
    vi.stubGlobal('fetch', fetchMock);
    render(<TierEditor event={event} orgId="o1" editable onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }));
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Early-bird price (optional)'), {
      target: { value: '35' },
    });
    fireEvent.change(screen.getByLabelText('Early bird ends'), {
      target: { value: '2027-01-10T18:00' },
    });
    fireEvent.change(screen.getByLabelText('Booking fee per ticket (USD)'), {
      target: { value: '2.50' },
    });
    fireEvent.change(screen.getByLabelText('Tax rate % (optional)'), { target: { value: '7.5' } });
    fireEvent.change(screen.getByLabelText('Tax name'), { target: { value: 'Sales tax' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tickets' }));
    await screen.findByText('Saved.');

    const body = JSON.parse(fetchMock.mock.calls[0]![1].body as string);
    expect(body.tiers[0].earlyBird).toEqual({
      price: 3500,
      endsAt: expect.stringMatching(/^2027-01-1[01]T/),
    });
    expect(body.bookingFee).toBe(250);
    expect(body.tax).toEqual({ name: 'Sales tax', rateBps: 750, inclusive: false });
  });

  it('needs both an early-bird price and its end', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<TierEditor event={event} orgId="o1" editable onSaved={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: '+ Add tier' }));
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Early-bird price (optional)'), {
      target: { value: '35' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save tickets' }));
    expect(screen.getByRole('alert').textContent).toMatch(/early-bird price and when it ends/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('CatalogPage', () => {
  it('lists events and puts the search in the URL and the API query', async () => {
    const result: CatalogResult = {
      events: [summary],
      page: 1,
      limit: 12,
      total: 1,
      totalPages: 1,
    };
    const fetchMock = vi.fn(async () => json(200, result));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/events?category=music']}>
        <Routes>
          <Route path="/events" element={<CatalogPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('link', { name: 'Colombo Jazz Night' })).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/events?category=music', expect.anything());

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'jazz' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith(
        '/api/v1/events?category=music&q=jazz',
        expect.anything(),
      ),
    );
  });
});
