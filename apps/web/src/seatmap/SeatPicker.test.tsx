import { emptySeatMap } from '@gatepass/seatmap';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicEvent } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { SeatPicker } from './SeatPicker';
import { applyChange } from './useLiveSeats';

/** Stands in for the Socket.IO connection; tests push server events through it. */
const fakeSocket = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    connected: true,
    state: { held: [] as string[], sold: [] as string[], ga: {} as Record<string, number> },
    on(name: string, fn: (...args: unknown[]) => void) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(fn);
    },
    off(name: string, fn: (...args: unknown[]) => void) {
      handlers.get(name)?.delete(fn);
    },
    emit(name: string, _eventId: string, ack?: (r: unknown) => void) {
      if (name === 'event:watch') ack?.({ ok: true, state: this.state });
    },
    push(name: string, payload: unknown) {
      handlers.get(name)?.forEach((fn) => fn(payload));
    },
  };
});
vi.mock('../realtime/socket', () => ({ getSocket: () => fakeSocket }));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const event: PublicEvent = {
  id: 'e1',
  title: 'Jazz Night',
  category: 'music',
  status: 'published',
  phase: 'on_sale',
  venue: { name: 'Lotus Hall', city: 'Colombo', country: 'LK', timezone: 'Asia/Colombo' },
  startsAt: '2027-03-01T13:30:00.000Z',
  endsAt: '2027-03-01T17:30:00.000Z',
  currency: 'USD',
  capacity: { seated: 3, standing: 0, total: 3 },
  priceRange: { min: 5000, max: 5000 },
  description: '',
  salesStartAt: null,
  salesEndAt: null,
  maxTicketsPerOrder: 4,
  cancelReason: null,
  organizer: { name: 'Jazz Fest', slug: 'jazz-fest' },
  tiers: [{ id: 'front', name: 'Front', price: 5000, sectionIds: ['front'], capacity: 3 }],
  seatMap: {
    ...emptySeatMap(),
    sections: [
      {
        kind: 'seated',
        id: 'front',
        name: 'Front',
        x: 100,
        y: 150,
        rows: 1,
        seatsPerRow: 3,
        rowLabels: 'alpha',
        firstRow: 1,
        firstSeat: 1,
        seatOrder: 'ltr',
        removedSeats: [],
        accessibleSeats: [],
      },
    ],
  },
};

const emptyHold = {
  eventId: 'e1',
  seats: [],
  standing: [],
  ticketCount: 0,
  subtotal: 0,
  currency: 'USD',
  maxTicketsPerOrder: 4,
  expiresAt: null,
};

const seat = (id: string) => document.querySelector(`[data-seat-id="${id}"]`)!;

function renderPicker() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <SeatPicker event={event} />
      </AuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  fakeSocket.state = { held: ['front/A-3'], sold: [], ga: {} };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'gp_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('applyChange', () => {
  it('adds held seats, removes released ones and updates standing counts', () => {
    const next = applyChange(
      { held: new Set(['a', 'b']), sold: new Set(), ga: { pit: 5, lawn: 9 } },
      { held: ['c'], released: ['a'], ga: { pit: 4 } },
    );
    expect([...next.held].sort()).toEqual(['b', 'c']);
    expect(next.ga).toEqual({ pit: 4, lawn: 9 });
  });

  it('marks bought seats as sold and no longer held', () => {
    const next = applyChange(
      { held: new Set(['a', 'b']), sold: new Set(['z']), ga: {} },
      { held: [], released: [], sold: ['a'], ga: {} },
    );
    expect([...next.held]).toEqual(['b']);
    expect([...next.sold].sort()).toEqual(['a', 'z']);
  });
});

describe('checkout from the seat picker', () => {
  it('starts checkout with an idempotency key that is reused on retry', async () => {
    document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
    const held = {
      ...emptyHold,
      seats: [
        {
          id: 'front/A-1',
          section: 'Front',
          row: 'A',
          number: 1,
          accessible: false,
          tier: null,
          price: 5000,
        },
      ],
      ticketCount: 1,
      subtotal: 5000,
      expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
    };
    let checkoutCalls = 0;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === '/api/v1/auth/me') {
        return json(200, { user: { id: 'u1', email: 'a@b.c', name: 'Ada' }, memberships: [] });
      }
      if (url === '/api/v1/events/e1/checkout') {
        // The first attempt fails (e.g. a network blip), the retry succeeds.
        return ++checkoutCalls === 1
          ? json(503, { error: { code: 'UNAVAILABLE', message: 'Try again' } })
          : json(201, { order: { id: 'o1' } });
      }
      return json(200, { hold: held });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/events/e1']}>
        <AuthProvider>
          <Routes>
            <Route path="/events/e1" element={<SeatPicker event={event} />} />
            <Route path="/orders/:id" element={<p>Order page</p>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Continue to checkout' }));
    expect(await screen.findByText('Try again')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to checkout' }));
    expect(await screen.findByText('Order page')).toBeTruthy();

    const keys = fetchMock.mock.calls
      .filter(([url]) => url === '/api/v1/events/e1/checkout')
      .map(([, init]) => (init as RequestInit).headers as Record<string, string>)
      .map((h) => h['Idempotency-Key']);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
  });
});

describe('SeatPicker', () => {
  it('shows live state, holds a picked seat and reacts to pushed changes', async () => {
    document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
    const expiresAt = new Date(Date.now() + 9 * 60_000).toISOString();
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/auth/me') {
        return json(200, { user: { id: 'u1', email: 'a@b.c', name: 'Ada' }, memberships: [] });
      }
      if (url === '/api/v1/events/e1/hold/seats' && init?.method === 'POST') {
        return json(200, {
          hold: {
            ...emptyHold,
            seats: [
              {
                id: 'front/A-1',
                section: 'Front',
                row: 'A',
                number: 1,
                accessible: false,
                tier: null,
                price: 5000,
              },
            ],
            ticketCount: 1,
            subtotal: 5000,
            expiresAt,
          },
        });
      }
      return json(200, { hold: emptyHold });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPicker();

    expect(await screen.findByText('Live')).toBeTruthy();
    expect(seat('front/A-3').getAttribute('class')).toContain('status--held');
    expect(seat('front/A-1').getAttribute('class')).toContain('status--available');

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/events/e1/hold', expect.anything()),
    );
    fireEvent.click(seat('front/A-1'));

    expect(await screen.findByText('Front · Row A, Seat 1')).toBeTruthy();
    expect(seat('front/A-1').getAttribute('class')).toContain('status--mine');
    expect(screen.getByText(/Seats held for 8:5\d|Seats held for 9:00/)).toBeTruthy();
    expect(
      JSON.parse(
        fetchMock.mock.calls.find(([u]) => u === '/api/v1/events/e1/hold/seats')![1]!
          .body as string,
      ),
    ).toEqual({ seatIds: ['front/A-1'] });

    // Someone else takes A-2; A-3 is released.
    act(() =>
      fakeSocket.push('seats:changed', {
        eventId: 'e1',
        held: ['front/A-2'],
        released: ['front/A-3'],
        ga: {},
      }),
    );
    expect(seat('front/A-2').getAttribute('class')).toContain('status--held');
    expect(seat('front/A-3').getAttribute('class')).toContain('status--available');
  });

  it('asks signed-out visitors to sign in instead of holding', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderPicker();

    await screen.findByText('Live');
    fireEvent.click(seat('front/A-1'));
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not let anyone pick a taken seat', async () => {
    const fetchMock = vi.fn(async () => json(200, { hold: emptyHold }));
    vi.stubGlobal('fetch', fetchMock);
    renderPicker();
    await screen.findByText('Live');
    fireEvent.click(seat('front/A-3'));
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  });
});

describe('keyboard seat picking', () => {
  it('moves with the arrow keys, picks with Enter, and skips nothing silently', async () => {
    document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
    fakeSocket.state = { held: ['front/B-3'], sold: [], ga: {} };
    const twoRows: PublicEvent = {
      ...event,
      seatMap: {
        ...event.seatMap,
        sections: [
          {
            ...(event.seatMap.sections[0] as Extract<
              PublicEvent['seatMap']['sections'][number],
              { kind: 'seated' }
            >),
            rows: 2,
          },
        ],
      },
    };
    const posted: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/v1/auth/me') {
          return json(200, { user: { id: 'u1', email: 'a@b.c', name: 'Ada' }, memberships: [] });
        }
        if (url === '/api/v1/events/e1/hold/seats' && init?.method === 'POST') {
          posted.push(JSON.parse(init.body as string));
        }
        return json(200, { hold: emptyHold });
      }),
    );
    render(
      <MemoryRouter>
        <AuthProvider>
          <SeatPicker event={twoRows} />
        </AuthProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Live');

    // One Tab stop for the whole section.
    const group = screen.getByRole('group', { name: /^Front seats/ });
    const tabbable = group.querySelectorAll('[tabindex="0"]');
    expect(tabbable).toHaveLength(1);
    const a1 = seat('front/A-1') as SVGElement;
    expect(a1.getAttribute('aria-label')).toBe('Row A, seat 1, available');

    a1.focus();
    fireEvent.keyDown(a1, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(seat('front/A-2'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(seat('front/B-2'));
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(seat('front/B-3'));

    // B-3 is taken: it says so and can't be picked.
    expect(seat('front/B-3').getAttribute('aria-label')).toBe('Row B, seat 3, taken');
    expect(seat('front/B-3').getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });

    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(seat('front/B-1'));
    fireEvent.keyDown(document.activeElement!, { key: ' ' });
    await vi.waitFor(() => expect(posted).toEqual([{ seatIds: ['front/B-1'] }]));
  });
});
