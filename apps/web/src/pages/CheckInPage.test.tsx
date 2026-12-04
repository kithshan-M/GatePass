import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScanOutcome } from '../api/types';
import { CheckInPage } from './CheckInPage';

/** Stand-in for the Socket.IO connection; tests push server events through it. */
const fakeSocket = vi.hoisted(() => {
  const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  return {
    connected: true,
    overview: { stats: { total: 2, checkedIn: 0 }, recent: [] as unknown[] },
    on(name: string, fn: (...args: unknown[]) => void) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name)!.add(fn);
    },
    off(name: string, fn: (...args: unknown[]) => void) {
      handlers.get(name)?.delete(fn);
    },
    emit(name: string, _payload: unknown, ack?: (r: unknown) => void) {
      if (name === 'checkin:watch') ack?.({ ok: true, ...this.overview });
    },
    push(name: string, payload: unknown) {
      handlers.get(name)?.forEach((fn) => fn(payload));
    },
  };
});
vi.mock('../realtime/socket', () => ({ getSocket: () => fakeSocket }));

/** Stand-in for the camera: the test decides what it "sees". */
const camera = vi.hoisted(() => ({ decode: null as null | ((r: { data: string }) => void) }));
vi.mock('qr-scanner', () => ({
  default: class {
    static hasCamera = async () => true;
    constructor(_video: unknown, onDecode: (r: { data: string }) => void) {
      camera.decode = onDecode;
    }
    start = async () => {};
    destroy = () => {};
  },
}));

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const event = {
  id: 'e1',
  title: 'Jazz Night',
  status: 'published',
  venue: { name: 'Lotus Hall', city: 'Colombo', country: 'LK', timezone: 'Asia/Colombo' },
};

const ticket = {
  id: 't1',
  code: 'T-7KQ2M9XD3P',
  label: 'Front · Row A, Seat 1',
  tierName: 'Front',
  holderName: 'Alice',
  checkedInAt: '2027-03-01T13:35:00.000Z',
  checkedInBy: 'Sam Staff',
};

function setup(role: 'staff' | 'admin', outcomes: ScanOutcome[]) {
  const scans: unknown[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/v1/orgs/o1')
      return json(200, { org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz' }, role });
    if (url === '/api/v1/orgs/o1/events/e1') return json(200, { event });
    if (url === '/api/v1/orgs/o1/events/e1/check-in') return json(200, fakeSocket.overview);
    if (url === '/api/v1/orgs/o1/events/e1/check-in/scan') {
      scans.push(JSON.parse(init!.body as string));
      return json(200, outcomes.shift());
    }
    return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/orgs/o1/events/e1/check-in']}>
      <Routes>
        <Route path="/orgs/:orgId/events/:eventId/check-in" element={<CheckInPage />} />
      </Routes>
    </MemoryRouter>,
  );
  return { scans };
}

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
  fakeSocket.overview = { stats: { total: 2, checkedIn: 0 }, recent: [] };
  camera.decode = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const typeCode = (code: string) => {
  fireEvent.change(screen.getByLabelText('Or type a ticket code'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: 'Check in' }));
};

describe('CheckInPage', () => {
  it('checks in a typed code and shows a big admit with the seat', async () => {
    const { scans } = setup('staff', [
      {
        result: 'admitted',
        message: 'Admit · Front · Row A, Seat 1',
        ticket,
        stats: { total: 2, checkedIn: 1 },
      },
    ]);
    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(screen.getByText('0')).toBeTruthy();

    typeCode('t-7kq2m9xd3p');
    const card = await screen.findByRole('status');
    expect(within(card).getByText('Admit')).toBeTruthy();
    expect(within(card).getByText('Front · Row A, Seat 1')).toBeTruthy();
    expect(card.className).toContain('scan-result--ok');
    expect(scans).toEqual([{ code: 't-7kq2m9xd3p' }]);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
  });

  it('warns about a repeat scan, saying when and by whom it was first admitted', async () => {
    setup('staff', [
      {
        result: 'already_checked_in',
        message: 'Already checked in',
        ticket,
        stats: { total: 2, checkedIn: 1 },
      },
    ]);
    await screen.findByText('Ready to scan');
    typeCode(ticket.code);
    const card = await screen.findByRole('status');
    expect(card.className).toContain('scan-result--warn');
    // 13:35 UTC is 19:05 in Colombo; the clock style follows the browser's locale.
    expect(card.textContent).toMatch(/First checked in at (19:05|07:05\s?PM) by Sam Staff/);
  });

  it('rejects clearly, in words as well as colour', async () => {
    setup('staff', [
      {
        result: 'invalid',
        message: 'Not a GatePass ticket',
        ticket: null,
        stats: { total: 2, checkedIn: 0 },
      },
    ]);
    await screen.findByText('Ready to scan');
    typeCode('T-2222222222');
    const card = await screen.findByRole('status');
    expect(card.className).toContain('scan-result--bad');
    expect(within(card).getByText('Not a valid ticket')).toBeTruthy();
    expect(within(card).getByText('Not a GatePass ticket')).toBeTruthy();
  });

  it('updates counts and recent scans when another door admits someone', async () => {
    setup('staff', []);
    expect(await screen.findByText('Live')).toBeTruthy();
    act(() =>
      fakeSocket.push('checkin:changed', {
        eventId: 'e1',
        stats: { total: 2, checkedIn: 1 },
        scan: { id: 's9', result: 'admitted', at: ticket.checkedInAt, by: 'Door 2', ticket },
      }),
    );
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');
    expect(screen.getByText(/Door 2/)).toBeTruthy();
    // Staff can't undo.
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('offers admins an undo for admitted scans', async () => {
    fakeSocket.overview = {
      stats: { total: 2, checkedIn: 1 },
      recent: [{ id: 's1', result: 'admitted', at: ticket.checkedInAt, by: 'Sam Staff', ticket }],
    };
    setup('admin', []);
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('scans with the camera and ignores the same code read twice in a row', async () => {
    const { scans } = setup('staff', [
      { result: 'admitted', message: 'Admit', ticket, stats: { total: 2, checkedIn: 1 } },
    ]);
    fireEvent.click(await screen.findByRole('button', { name: 'Start camera' }));
    await vi.waitFor(() => expect(camera.decode).not.toBeNull());

    await act(async () => {
      camera.decode!({ data: 'GP1.abc.sig' });
      camera.decode!({ data: 'GP1.abc.sig' });
    });
    expect(await screen.findByText('Admit')).toBeTruthy();
    expect(scans).toEqual([{ qr: 'GP1.abc.sig' }]);
  });
});

describe('CheckInPage offline', () => {
  const doorList = {
    event: {
      id: 'e1',
      title: 'Jazz Night',
      startsAt: '2027-03-01T13:00:00.000Z',
      endsAt: '2027-03-01T17:00:00.000Z',
      timezone: 'Asia/Colombo',
      venue: 'Lotus Hall',
    },
    generatedAt: '2027-03-01T12:00:00.000Z',
    tickets: [
      {
        id: 't1',
        code: 'T-7KQ2M9XD3P',
        fingerprint: 'unused-in-this-test',
        label: 'Front · Row A, Seat 1',
        tierName: 'Front',
        holderName: 'Alice',
        checkedInAt: null,
      },
    ],
  };

  it('keeps admitting from the door list when the server is unreachable, then syncs', async () => {
    let online = true;
    const synced: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/v1/orgs/o1')
          return json(200, { org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz' }, role: 'staff' });
        if (url === '/api/v1/orgs/o1/events/e1') return json(200, { event });
        if (url === '/api/v1/orgs/o1/events/e1/check-in') return json(200, fakeSocket.overview);
        if (url === '/api/v1/orgs/o1/events/e1/check-in/door-list') return json(200, doorList);
        if (!online) throw new TypeError('Failed to fetch');
        if (url === '/api/v1/orgs/o1/events/e1/check-in/sync') {
          const body = JSON.parse(init!.body as string);
          synced.push(...body.scans);
          return json(200, {
            // Another device let this ticket in first; only our admission is a conflict.
            results: body.scans.map((s: { clientId: string; admitted: boolean }) => ({
              clientId: s.clientId,
              result: 'already_checked_in',
              conflict: s.admitted,
              message: 'Let in, but the ticket was already used: it may have been copied',
              ticket: { id: 't1', label: 'Front · Row A, Seat 1', holderName: 'Alice' },
            })),
            stats: { total: 2, checkedIn: 1 },
          });
        }
        return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
      }),
    );
    render(
      <MemoryRouter initialEntries={['/orgs/o1/events/e1/check-in']}>
        <Routes>
          <Route path="/orgs/:orgId/events/:eventId/check-in" element={<CheckInPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/1 tickets on this device/)).toBeTruthy();

    // The connection drops; a typed code is decided on the device.
    online = false;
    typeCode('7kq2m9xd3p');
    expect(await screen.findByText('Offline · will sync when back online')).toBeTruthy();
    expect(screen.getByText('Admit')).toBeTruthy();
    expect(screen.getByText('1 scan waiting to sync')).toBeTruthy();

    // The same ticket again on this device: a repeat, not a second admission.
    typeCode('T-7KQ2M9XD3P');
    expect(await screen.findByText('Already checked in')).toBeTruthy();

    // Back online: the queue goes up, and the server's verdicts come back.
    online = true;
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText('Check these offline admissions:')).toBeTruthy();
    expect(screen.getByText(/may have been copied/)).toBeTruthy();
    expect(screen.queryByText(/waiting to sync/)).toBeNull();
    expect(synced).toHaveLength(2);
    expect(synced[0]).toMatchObject({ ticketId: 't1', admitted: true });
    expect(synced[1]).toMatchObject({ ticketId: 't1', admitted: false });
  });

  it('says plainly when there is no door list to fall back on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/orgs/o1')
          return json(200, { org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz' }, role: 'staff' });
        if (url === '/api/v1/orgs/o1/events/e1') return json(200, { event });
        if (url === '/api/v1/orgs/o1/events/e1/check-in') return json(200, fakeSocket.overview);
        throw new TypeError('Failed to fetch');
      }),
    );
    render(
      <MemoryRouter initialEntries={['/orgs/o1/events/e1/check-in']}>
        <Routes>
          <Route path="/orgs/:orgId/events/:eventId/check-in" element={<CheckInPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Ready to scan');
    typeCode('T-7KQ2M9XD3P');
    expect(await screen.findByText(/no door list for offline use yet/)).toBeTruthy();
  });
});
