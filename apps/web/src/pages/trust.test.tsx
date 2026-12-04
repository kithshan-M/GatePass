import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../auth/AuthContext';
import { RequireAuth } from '../auth/RequireAuth';
import { Layout } from '../components/Layout';
import { CATALOGS, I18nProvider, LOCALES, defaultI18n, translate } from '../i18n';
import { en } from '../i18n/en';
import { AccountPage } from './AccountPage';
import { AuditLogPage } from './AuditLogPage';
import { HomePage } from './HomePage';
import { LoginPage } from './LoginPage';
import { ResetPasswordPage } from './ResetPasswordPage';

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
      const route = routes[`${method} ${url}`] ?? routes[`${method} ${url.split('?')[0]}`];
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

const bea = (extra: Record<string, unknown> = {}) => ({
  id: 'u1',
  email: 'bea@example.com',
  name: 'Bea',
  emailVerified: true,
  twoFactorEnabled: false,
  locale: null,
  ...extra,
});

function renderApp(path: string, routes: React.ReactNode) {
  window.history.replaceState(null, '', path);
  return render(
    <AuthProvider>
      <I18nProvider>
        <MemoryRouter initialEntries={[path.split('#')[0]!]}>
          <Routes>
            <Route element={<Layout />}>{routes}</Route>
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </AuthProvider>,
  );
}

const posts = (url: string) => calls.filter((c) => c.method === 'POST' && c.url === url);

beforeEach(() => {
  signedOut();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
  document.documentElement.lang = '';
});

// ---------------------------------------------------------------------------

describe('translations', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it.each(LOCALES.filter((l) => l !== 'en'))(
    '%s has every message, with the same placeholders, and none left empty',
    (locale) => {
      const catalog = CATALOGS[locale];
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
      for (const [key, english] of Object.entries(en)) {
        const text = catalog[key as keyof typeof en];
        expect(text.trim(), `${locale} ${key}`).not.toBe('');
        expect(placeholders(text), `${locale} ${key}`).toEqual(placeholders(english));
      }
    },
  );

  it('counted messages have both forms', () => {
    const counted = Object.keys(en).filter((k) => k.endsWith('.one'));
    expect(counted.length).toBeGreaterThan(0);
    for (const key of counted) expect(en).toHaveProperty(key.replace(/\.one$/, '.other'));
  });

  it('fills placeholders and picks the plural form', () => {
    expect(translate('en', 'catalog.pageOf', { page: 2, pages: 5 })).toBe('Page 2 of 5');
    expect(defaultI18n.tn('catalog.count', 1)).toBe('1 event');
    expect(defaultI18n.tn('catalog.count', 1200)).toBe('1,200 events');
    expect(translate('si', 'catalog.pageOf', { page: 2, pages: 5 })).toBe('පිටුව 2 / 5');
  });
});

describe('choosing a language', () => {
  it('switches the whole page, remembers it, and saves it to the account', async () => {
    signedIn();
    stubApi({
      'GET /auth/me': () => json(200, { user: bea(), memberships: [] }),
      'PATCH /auth/me': () => json(200, { user: bea({ locale: 'si' }) }),
    });
    renderApp('/', <Route index element={<HomePage />} />);
    expect(await screen.findByRole('link', { name: 'Events' })).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'si' },
    });
    expect(await screen.findByRole('link', { name: 'උත්සව' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'ඔබේ ඊළඟ උත්සවයේ සියලු ටිකට්පත් විකුණන්න.',
    );
    expect(document.documentElement.lang).toBe('si');
    expect(localStorage.getItem('gp_lang')).toBe('si');
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ locale: 'si' }),
    );
  });

  it("uses the account's saved language when signed in", async () => {
    signedIn();
    stubApi({ 'GET /auth/me': () => json(200, { user: bea({ locale: 'ta' }), memberships: [] }) });
    renderApp('/', <Route index element={<HomePage />} />);
    expect(await screen.findByRole('link', { name: 'நிகழ்வுகள்' })).toBeTruthy();
    expect(document.documentElement.lang).toBe('ta');
  });

  it('remembers a choice made signed out, without calling the API', async () => {
    stubApi({});
    localStorage.setItem('gp_lang', 'ta');
    renderApp('/', <Route index element={<HomePage />} />);
    expect(await screen.findByRole('link', { name: 'உள்நுழை' })).toBeTruthy();
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe('two-step sign-in', () => {
  it('asks for a code after the password, then signs in', async () => {
    stubApi({
      'POST /auth/login': () => {
        return json(200, { twoFactorRequired: true, challenge: 'c'.repeat(43) });
      },
      'POST /auth/login/two-factor': () => {
        signedIn();
        return json(200, { user: bea({ twoFactorEnabled: true }) });
      },
      'GET /auth/me': () => json(200, { user: bea({ twoFactorEnabled: true }), memberships: [] }),
    });
    renderApp(
      '/login',
      <>
        <Route path="login" element={<LoginPage />} />
        <Route path="orgs" element={<h1>Organizations page</h1>} />
      </>,
    );
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'bea@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('heading', { name: 'Two-step sign-in' })).toBeTruthy();
    // Recovery codes are one click away, with their own label.
    fireEvent.click(screen.getByRole('button', { name: /Use a recovery code/ }));
    expect(screen.getByLabelText('Recovery code')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Use a code from your app/ }));

    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    expect(await screen.findByRole('heading', { name: 'Organizations page' })).toBeTruthy();
    expect(posts('/auth/login/two-factor')[0]!.body).toEqual({
      challenge: 'c'.repeat(43),
      code: '123456',
    });
  });

  it('sends them back to the password when the sign-in timed out', async () => {
    stubApi({
      'POST /auth/login': () => json(200, { twoFactorRequired: true, challenge: 'c'.repeat(43) }),
      'POST /auth/login/two-factor': () =>
        json(401, { error: { code: 'CHALLENGE_EXPIRED', message: 'This sign-in timed out.' } }),
    });
    renderApp('/login', <Route path="login" element={<LoginPage />} />);
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'b@e.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    expect((await screen.findByRole('alert')).textContent).toBe('This sign-in timed out.');
    expect(screen.queryByLabelText('Code')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });

  it('a reset link does not sign in when the account uses two-step sign-in', async () => {
    stubApi({
      'POST /auth/password/reset': () => json(200, { user: bea(), twoFactorRequired: true }),
    });
    renderApp(
      `/reset-password#token=${'t'.repeat(43)}`,
      <Route path="reset-password" element={<ResetPasswordPage />} />,
    );
    fireEvent.change(await screen.findByLabelText('New password'), {
      target: { value: 'a-brand-new-passphrase' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set new password' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/code from your authenticator/);
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    expect(calls.some((c) => c.url === '/auth/me')).toBe(false);
  });

  it('is turned on from the account page, and shows the recovery codes once', async () => {
    signedIn();
    let enabled = false;
    const codes = Array.from({ length: 10 }, (_, i) => `abcd${i}-efgh${i}`);
    stubApi({
      'GET /auth/me': () =>
        json(200, { user: bea({ twoFactorEnabled: enabled }), memberships: [] }),
      'GET /auth/two-factor': () =>
        json(200, {
          enabled,
          enabledAt: enabled ? '2026-12-01T10:00:00.000Z' : null,
          recoveryCodesLeft: enabled ? 10 : 0,
        }),
      'POST /auth/two-factor/setup': () =>
        json(200, {
          secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
          otpauthUrl: 'otpauth://totp/GatePass:bea',
          qrSvg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
          expiresAt: '2026-12-01T10:15:00.000Z',
        }),
      'POST /auth/two-factor/enable': () => {
        enabled = true;
        return json(200, { user: bea({ twoFactorEnabled: true }), recoveryCodes: codes });
      },
    });
    renderApp('/account', <Route path="account" element={<AccountPage />} />);

    await screen.findByText('Off'); // status loaded: the button is enabled
    fireEvent.click(screen.getByRole('button', { name: 'Turn on two-step sign-in' }));
    // The setup form has its own password field (the email form has another).
    const setupForm = screen.getByRole('button', { name: 'Continue' }).closest('form')!;
    fireEvent.change(setupForm.querySelector('input[type="password"]')!, {
      target: { value: 'secret-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const qr = await screen.findByRole('img', { name: /QR code to add GatePass/ });
    expect(qr.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));

    expect(await screen.findByRole('heading', { name: 'Save your recovery codes' })).toBeTruthy();
    for (const code of codes) expect(screen.getByText(code)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: "I've saved them" }));
    expect(screen.queryByText(codes[0]!)).toBeNull();
    expect(await screen.findByText(/10 recovery codes left/)).toBeTruthy();
    expect(posts('/auth/two-factor/enable')[0]!.body).toEqual({ code: '654321' });
  });
});

// ---------------------------------------------------------------------------

describe('deleting the account', () => {
  it('explains what blocks it', async () => {
    signedIn();
    stubApi({
      'GET /auth/me': () => json(200, { user: bea(), memberships: [] }),
      'GET /auth/two-factor': () =>
        json(200, { enabled: false, enabledAt: null, recoveryCodesLeft: 0 }),
      'GET /auth/account/deletion': () =>
        json(200, {
          soleOwnerOf: [{ id: 'o1', name: 'Jazz Fest' }],
          upcomingTickets: 0,
          canDelete: false,
        }),
    });
    renderApp('/account', <Route path="account" element={<AccountPage />} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete your account' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /only owner of Jazz Fest\. Make someone else an owner/,
    );
  });

  it('asks for the password and a code, then goes home signed out', async () => {
    signedIn();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    stubApi({
      'GET /auth/me': () => json(200, { user: bea({ twoFactorEnabled: true }), memberships: [] }),
      'GET /auth/two-factor': () =>
        json(200, { enabled: true, enabledAt: '2026-12-01T10:00:00.000Z', recoveryCodesLeft: 10 }),
      'GET /auth/account/deletion': () =>
        json(200, { soleOwnerOf: [], upcomingTickets: 2, canDelete: true }),
      'POST /auth/account/delete': () => {
        signedOut();
        return json(204, null);
      },
    });
    renderApp(
      '/account',
      <>
        {/* As in the app: the account page needs a signed-in user. */}
        <Route
          path="account"
          element={
            <RequireAuth>
              <AccountPage />
            </RequireAuth>
          }
        />
        <Route index element={<HomePage />} />
        <Route path="login" element={<h1>Sign-in page</h1>} />
      </>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete your account' }));
    expect(await screen.findByText(/You have 2 tickets for upcoming events/)).toBeTruthy();

    const form = screen.getByRole('button', { name: 'Delete my account' }).closest('form')!;
    const [password] = form.querySelectorAll('input[type="password"]');
    fireEvent.change(password!, { target: { value: 'secret-password' } });
    fireEvent.change(screen.getByLabelText('Code from your authenticator app'), {
      target: { value: '123456' },
    });
    expect(
      (screen.getByRole('button', { name: 'Delete my account' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByLabelText('I understand this cannot be undone'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));

    expect(await screen.findByText(/Your account was deleted/)).toBeTruthy();
    expect(posts('/auth/account/delete')[0]!.body).toEqual({
      password: 'secret-password',
      code: '123456',
    });
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------

describe('audit log page', () => {
  it('describes each entry, and filters by kind', async () => {
    signedIn();
    const entry = (action: string, extra: Record<string, unknown>) => ({
      id: `${action}-id`,
      action,
      actor: { id: 'u1', name: 'Olivia Owner', email: 'olivia@example.com', deleted: false },
      ip: '203.0.113.9',
      createdAt: '2026-12-01T10:00:00.000Z',
      details: {},
      ...extra,
    });
    stubApi({
      'GET /auth/me': () => json(200, { user: bea(), memberships: [] }),
      'GET /orgs/o1': () =>
        json(200, { org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz' }, role: 'owner' }),
      'GET /orgs/o1/audit': () =>
        json(200, {
          entries: [
            entry('order.refunded', {
              target: { type: 'order', id: 'ord1', label: 'GP-7Q2X' },
              details: { amount: 2500, currency: 'USD', tickets: 1, whole: false, reason: 'Ill' },
            }),
            entry('member.role_changed', {
              target: { type: 'user', id: 'u2', label: 'Sam Staff', email: 'sam@example.com' },
              details: { from: 'staff', to: 'admin' },
            }),
            entry('member.removed', {
              target: { type: 'user', id: 'u3', label: 'Deleted user', email: null },
              details: { role: 'staff' },
            }),
          ],
          nextBefore: null,
        }),
    });
    renderApp('/orgs/o1/audit', <Route path="orgs/:orgId/audit" element={<AuditLogPage />} />);

    const rows = await screen.findAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[1]!.textContent).toMatch(/Refunded \$25 \(1 ticket\) on order GP-7Q2X · “Ill”/);
    expect(rows[1]!.textContent).toMatch(/Olivia Owner.*from 203\.0\.113\.9/);
    expect(rows[2]!.textContent).toMatch(
      /Changed Sam Staff \(sam@example\.com\) from staff to admin/,
    );
    expect(rows[3]!.textContent).toMatch(/Removed Deleted user \(staff\)/);

    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'order.refunded' } });
    await waitFor(() =>
      expect(calls.at(-1)!.url).toBe('/orgs/o1/audit?limit=50&action=order.refunded'),
    );
  });
});
