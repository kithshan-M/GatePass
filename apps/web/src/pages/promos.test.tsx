import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PromoCode, Role } from '../api/types';
import { PromoCodesPage, discountText } from './PromoCodesPage';

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const code = (extra: Partial<PromoCode> = {}): PromoCode => ({
  id: 'p1',
  code: 'EARLY10',
  description: '',
  kind: 'percent',
  percentBps: 1000,
  amount: null,
  currency: null,
  eventIds: [],
  maxUses: 100,
  usedCount: 3,
  startsAt: null,
  endsAt: null,
  active: true,
  createdAt: '2026-12-01T00:00:00Z',
  ...extra,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[];

function stub(role: Role, codes: PromoCode[], extra: Record<string, () => Response> = {}) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input).replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const routes: Record<string, () => Response> = {
        'GET /orgs/o1': () => json(200, { org: { id: 'o1', name: 'Lotus', slug: 'lotus' }, role }),
        'GET /orgs/o1/promo-codes': () => json(200, { promoCodes: codes }),
        'GET /orgs/o1/events': () =>
          json(200, {
            events: [
              { id: 'e1', title: 'Jazz Night', status: 'published', currency: 'USD' },
              { id: 'e2', title: 'Old Gig', status: 'cancelled', currency: 'USD' },
            ],
          }),
        ...extra,
      };
      const route = routes[`${method} ${url}`];
      return route ? route() : json(404, { error: { code: 'NOT_FOUND', message: url } });
    }),
  );
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/orgs/o1/promo-codes']}>
      <Routes>
        <Route path="/orgs/:orgId/promo-codes" element={<PromoCodesPage />} />
      </Routes>
    </MemoryRouter>,
  );

const posts = (url: string) => calls.filter((c) => c.method !== 'GET' && c.url === url);

beforeEach(() => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('discountText', () => {
  it('reads naturally', () => {
    expect(discountText(code())).toBe('10% off');
    expect(
      discountText(code({ kind: 'amount', percentBps: null, amount: 550, currency: 'USD' })),
    ).toBe('$5.50 off');
  });
});

describe('promo codes page', () => {
  it('lists codes with their uses, and switches one off', async () => {
    stub('owner', [code()], {
      'PATCH /orgs/o1/promo-codes/p1': () => json(200, { promoCode: code({ active: false }) }),
    });
    renderPage();
    const row = await screen.findByRole('row', { name: /EARLY10/ });
    expect(row.textContent).toContain('10% off');
    expect(row.textContent).toContain('3 of 100');
    expect(row.textContent).toContain('All events');
    // Used codes can only be switched off, not deleted.
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Switch off' }));
    await waitFor(() =>
      expect(posts('/orgs/o1/promo-codes/p1')[0]!.body).toEqual({ active: false }),
    );
  });

  it('creates a percentage code for chosen events', async () => {
    stub('admin', [], {
      'POST /orgs/o1/promo-codes': () =>
        json(201, { promoCode: code({ code: 'VIP20', percentBps: 2000, usedCount: 0 }) }),
    });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'vip20' } });
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('Maximum uses (optional)'), {
      target: { value: '50' },
    });
    // Cancelled events aren't offered.
    expect(screen.queryByRole('button', { name: 'Old Gig' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Jazz Night' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));

    expect(await screen.findByText('VIP20 is ready: 20% off.')).toBeTruthy();
    expect(posts('/orgs/o1/promo-codes')[0]!.body).toMatchObject({
      code: 'VIP20',
      kind: 'percent',
      percentBps: 2000,
      eventIds: ['e1'],
      maxUses: 50,
      startsAt: null,
      endsAt: null,
    });
  });

  it('checks the discount before sending, and shows API field errors', async () => {
    stub('owner', [], {
      'POST /orgs/o1/promo-codes': () =>
        json(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Request validation failed',
            details: { fieldErrors: { code: ['is already used by another code'] } },
          },
        }),
    });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'DUP' } });
    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    expect(screen.getByRole('alert').textContent).toMatch(/percentage from 0 to 100/);
    expect(posts('/orgs/o1/promo-codes')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Percent off'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create code' }));
    expect(await screen.findByText('is already used by another code')).toBeTruthy();
  });

  it('is for admins and owners only', async () => {
    stub('staff', []);
    renderPage();
    expect(await screen.findByText('Promo codes are available to admins and owners.')).toBeTruthy();
    expect(calls.map((c) => c.url)).not.toContain('/orgs/o1/promo-codes');
  });
});
