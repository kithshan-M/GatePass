import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ticket } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { goTo } from '../lib/redirect';
import { ClaimTicketPage } from '../pages/ClaimTicketPage';
import { TransferTicket } from './TransferTicket';
import { WalletButtons } from './WalletButtons';

vi.mock('../lib/redirect', () => ({ goTo: vi.fn() }));

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

type Call = { url: string; method: string; body: unknown };
let calls: Call[];
function stubApi(routes: Record<string, () => Response>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input).replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const route = routes[`${method} ${url}`];
      return route ? route() : json(404, { error: { code: 'NOT_FOUND', message: url } });
    }),
  );
}

const ticket = {
  id: 't1',
  code: 'T-7KQ2M9XD3P',
  event: {
    title: 'Jazz Night',
    startsAt: '2027-01-10T13:00:00Z',
    endsAt: '2027-01-10T17:00:00Z',
    venue: 'Lotus Hall, Colombo',
    timezone: 'Asia/Colombo',
  },
} as Ticket;

const signedIn = () => (document.cookie = `gp_session=${Date.now() + 600_000}; path=/`);
const signedOut = () =>
  (document.cookie = 'gp_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/');

beforeEach(() => {
  vi.mocked(goTo).mockClear();
  try {
    sessionStorage.clear();
    localStorage.clear();
  } catch {
    // jsdom always has storage; this is just tidy-up.
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('sending a ticket', () => {
  it('sends it to an email, then can be cancelled', async () => {
    stubApi({
      'GET /tickets/t1/transfer': () => json(200, { transfer: null }),
      'POST /tickets/t1/transfer': () =>
        json(201, {
          transfer: {
            id: 'x1',
            toEmail: 'cal@example.com',
            expiresAt: '2027-01-08T00:00:00Z',
            createdAt: '2027-01-01T00:00:00Z',
          },
        }),
      'DELETE /tickets/t1/transfer': () => json(204, null),
    });
    render(<TransferTicket ticket={ticket} />);
    fireEvent.change(await screen.findByLabelText('Their email'), {
      target: { value: 'cal@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send ticket' }));
    expect((await screen.findByRole('status')).textContent).toContain(
      'On its way to cal@example.com',
    );
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'cal@example.com' });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel transfer' }));
    expect(await screen.findByText('Transfer cancelled. The ticket is still yours.')).toBeTruthy();
  });

  it('shows field errors from the API', async () => {
    stubApi({
      'GET /tickets/t1/transfer': () => json(200, { transfer: null }),
      'POST /tickets/t1/transfer': () =>
        json(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Request validation failed',
            details: { fieldErrors: { email: ["is your own address: it's already yours"] } },
          },
        }),
    });
    render(<TransferTicket ticket={ticket} />);
    fireEvent.change(await screen.findByLabelText('Their email'), {
      target: { value: 'me@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send ticket' }));
    expect(await screen.findByText("is your own address: it's already yours")).toBeTruthy();
  });
});

describe('claiming a ticket', () => {
  const preview = {
    fromName: 'Bea',
    toEmail: 'c***@example.com',
    expiresAt: '2027-01-08T00:00:00Z',
    ticket: { label: 'Front · Row A, Seat 1', tierName: 'Front', event: ticket.event },
  };
  const renderClaim = () => {
    window.history.replaceState(null, '', `/claim-ticket#token=${TOKEN}`);
    return render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/claim-ticket']}>
          <Routes>
            <Route path="/claim-ticket" element={<ClaimTicketPage />} />
            <Route path="/tickets/:id" element={<p>ticket page</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
  };

  it('shows what is offered and claims it for the signed-in recipient', async () => {
    signedIn();
    stubApi({
      'GET /auth/me': () =>
        json(200, {
          user: { id: 'u2', email: 'cal@example.com', name: 'Cal', emailVerified: true },
          memberships: [],
        }),
      'POST /transfers/preview': () => json(200, { transfer: preview }),
      'POST /transfers/claim': () => json(200, { ticketId: 't1' }),
    });
    renderClaim();
    expect(window.location.hash).toBe('');
    expect(await screen.findByText('Bea')).toBeTruthy();
    expect(screen.getByText('Jazz Night')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Claim ticket' }));
    expect(await screen.findByText('ticket page')).toBeTruthy();
    expect(calls.find((c) => c.url === '/transfers/claim')!.body).toEqual({ token: TOKEN });
  });

  it('asks a signed-out recipient to sign in, keeping the link for the way back', async () => {
    signedOut();
    stubApi({ 'POST /transfers/preview': () => json(200, { transfer: preview }) });
    renderClaim();
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    expect(sessionStorage.getItem('gp_claim_token')).toBe(TOKEN);
  });

  it('explains a dead link', async () => {
    signedOut();
    stubApi({
      'POST /transfers/preview': () =>
        json(400, { error: { code: 'INVALID_LINK', message: 'invalid' } }),
    });
    renderClaim();
    expect(
      await screen.findByText(/invalid, expired, already used, or was cancelled/),
    ).toBeTruthy();
  });
});

describe('wallet buttons', () => {
  it('show only the wallets the site has set up', async () => {
    stubApi({
      'GET /wallet': () => json(200, { google: true, apple: false }),
      'GET /tickets/t1/google-wallet': () =>
        json(200, { url: 'https://pay.google.com/gp/v/save/x' }),
    });
    render(<WalletButtons ticketId="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to Google Wallet' }));
    await waitFor(() => expect(goTo).toHaveBeenCalledWith('https://pay.google.com/gp/v/save/x'));
    expect(screen.queryByText('Add to Apple Wallet')).toBeNull();
  });

  it('render nothing when no wallet is set up', async () => {
    stubApi({ 'GET /wallet': () => json(200, { google: false, apple: false }) });
    const { container } = render(<WalletButtons ticketId="t1" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });
});
