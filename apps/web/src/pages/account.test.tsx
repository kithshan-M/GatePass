import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { VerifyEmailBanner } from '../components/VerifyEmailBanner';
import { AccountPage } from './AccountPage';
import { ConfirmEmailPage, VerifyEmailPage } from './EmailLinkPages';
import { ForgotPasswordPage } from './ForgotPasswordPage';
import { ResetPasswordPage } from './ResetPasswordPage';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const user = (emailVerified: boolean) => ({
  id: 'u1',
  email: 'bea@example.com',
  name: 'Bea',
  emailVerified,
});

type Call = { url: string; method: string; body: unknown };
let calls: Call[];

/** Answers API calls by "METHOD /path"; records every call. */
function stubApi(routes: Record<string, () => Response>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input).replace('/api/v1', '');
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const route = routes[`${method} ${url}`];
      if (!route) return json(404, { error: { code: 'NOT_FOUND', message: `no stub: ${url}` } });
      return route();
    }),
  );
}

const signedIn = () => {
  document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
};
const signedOut = () => {
  document.cookie = 'gp_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
};

/** Renders at a URL; the real address bar (window.location) carries the link token. */
function renderAt(path: string, element: React.ReactNode, { strict = false } = {}) {
  window.history.replaceState(null, '', path);
  const tree = (
    <AuthProvider>
      <MemoryRouter initialEntries={[path.split('#')[0]!]}>
        <Routes>
          <Route path="*" element={element} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

const posts = (url: string) => calls.filter((c) => c.method === 'POST' && c.url === url);

beforeEach(signedOut);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('forgot password', () => {
  it('sends the email and answers the same way whether or not the account exists', async () => {
    stubApi({ 'POST /auth/password/forgot': () => json(202, { message: 'ok' }) });
    renderAt('/forgot-password', <ForgotPasswordPage />);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'bea@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));

    expect((await screen.findByRole('status')).textContent).toContain(
      "If an account uses bea@example.com, we've emailed it a link",
    );
    expect(posts('/auth/password/forgot')[0]!.body).toEqual({ email: 'bea@example.com' });
  });
});

describe('reset password', () => {
  it('reads the token from the link, hides it from the address bar, and sets the password', async () => {
    stubApi({
      'POST /auth/password/reset': () => json(200, { user: user(true) }),
      'GET /auth/me': () => json(200, { user: user(true), memberships: [] }),
    });
    renderAt(`/reset-password#token=${TOKEN}`, <ResetPasswordPage />);
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain(TOKEN);

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-brand-new-passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }));

    expect(await screen.findByRole('heading', { name: 'Password changed' })).toBeTruthy();
    expect(posts('/auth/password/reset')[0]!.body).toEqual({
      token: TOKEN,
      password: 'a-brand-new-passphrase',
    });
  });

  it('shows field errors without spending the link, and explains a dead link', async () => {
    let attempt = 0;
    stubApi({
      'POST /auth/password/reset': () =>
        ++attempt === 1
          ? json(422, {
              error: {
                code: 'VALIDATION_FAILED',
                message: 'Request validation failed',
                details: { fieldErrors: { password: ['must be at least 10 characters'] } },
              },
            })
          : json(400, { error: { code: 'INVALID_LINK', message: 'This link is invalid' } }),
    });
    renderAt(`/reset-password#token=${TOKEN}`, <ResetPasswordPage />);
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    expect(await screen.findByText('must be at least 10 characters')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    expect(await screen.findByRole('heading', { name: "This link doesn't work" })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send a new link' }).getAttribute('href')).toBe(
      '/forgot-password',
    );
  });

  it('without a token, offers a new link straight away', () => {
    stubApi({});
    renderAt('/reset-password', <ResetPasswordPage />);
    expect(screen.getByRole('heading', { name: "This link doesn't work" })).toBeTruthy();
  });
});

describe('email links', () => {
  it('confirms the email once, even though StrictMode runs effects twice', async () => {
    stubApi({ 'POST /auth/email/verify': () => json(200, { user: user(true) }) });
    renderAt(`/verify-email#token=${TOKEN}`, <VerifyEmailPage />, { strict: true });
    expect((await screen.findByText(/is confirmed/)).textContent).toContain(
      'bea@example.com is confirmed',
    );
    expect(posts('/auth/email/verify')).toHaveLength(1);
    expect(posts('/auth/email/verify')[0]!.body).toEqual({ token: TOKEN });
  });

  it('offers a fresh link to a signed-in user whose link expired', async () => {
    signedIn();
    stubApi({
      'GET /auth/me': () => json(200, { user: user(false), memberships: [] }),
      'POST /auth/email/verify': () =>
        json(400, { error: { code: 'INVALID_LINK', message: 'invalid' } }),
      'POST /auth/email/verify/resend': () => json(202, { status: 'sent' }),
    });
    renderAt(`/verify-email#token=${TOKEN}`, <VerifyEmailPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Resend the email' }));
    expect(await screen.findByText(/Sent\. Check your inbox/)).toBeTruthy();
  });

  it('confirms an email change', async () => {
    stubApi({
      'POST /auth/email/change/confirm': () =>
        json(200, { user: { ...user(true), email: 'bea.new@example.com' } }),
    });
    renderAt(`/confirm-email#token=${TOKEN}`, <ConfirmEmailPage />);
    expect((await screen.findByText(/Your account now uses/)).textContent).toContain(
      'Your account now uses bea.new@example.com',
    );
  });
});

describe('verification banner', () => {
  it('shows only while the email is unconfirmed, and resends', async () => {
    signedIn();
    stubApi({
      'GET /auth/me': () => json(200, { user: user(false), memberships: [] }),
      'POST /auth/email/verify/resend': () => json(202, { status: 'sent' }),
    });
    renderAt('/', <VerifyEmailBanner />);
    expect(await screen.findByText('Confirm your email address')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resend the email' }));
    expect((await screen.findByRole('status')).textContent).toContain('Sent.');
    expect(posts('/auth/email/verify/resend')).toHaveLength(1);
  });

  it('is hidden once confirmed', async () => {
    signedIn();
    stubApi({ 'GET /auth/me': () => json(200, { user: user(true), memberships: [] }) });
    renderAt('/', <VerifyEmailBanner />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(screen.queryByText('Confirm your email address')).toBeNull();
  });
});

describe('account page', () => {
  beforeEach(signedIn);

  it('shows a wrong current password next to the field', async () => {
    stubApi({
      'GET /auth/me': () => json(200, { user: user(true), memberships: [] }),
      'POST /auth/password/change': () =>
        json(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Your password is incorrect',
            details: { fieldErrors: { currentPassword: ['is incorrect'] } },
          },
        }),
    });
    renderAt('/account', <AccountPage />);
    fireEvent.change(await screen.findByLabelText('Current password'), {
      target: { value: 'nope-nope-nope' },
    });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-brand-new-passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('is incorrect')).toBeTruthy();
    expect(screen.getByLabelText('Current password').getAttribute('aria-invalid')).toBe('true');
  });

  it('starts an email change and says where the link went', async () => {
    stubApi({
      'GET /auth/me': () => json(200, { user: user(true), memberships: [] }),
      'POST /auth/email/change': () => json(202, { pendingEmail: 'bea.new@example.com' }),
    });
    renderAt('/account', <AccountPage />);
    expect(await screen.findByText('Confirmed')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('New email'), {
      target: { value: 'bea.new@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Your password'), {
      target: { value: 'correct-horse-battery' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send confirmation link' }));
    expect((await screen.findByText(/open the link we sent to/)).textContent).toContain(
      'bea.new@example.com',
    );
    expect(posts('/auth/email/change')[0]!.body).toEqual({
      newEmail: 'bea.new@example.com',
      password: 'correct-horse-battery',
    });
  });
});
