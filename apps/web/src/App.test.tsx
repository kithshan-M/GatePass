import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = 'gp_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
});

describe('App routing', () => {
  it('treats visitors without a session as signed out, without calling the API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    renderAt('/orgs');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    // Only the public site settings (for the demo banner): nothing that needs a session.
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.filter((url) => url !== '/api/v1/payments/config')).toEqual([]);
  });

  it('sends visitors with an expired session to sign in', async () => {
    document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(401, { error: { code: 'UNAUTHORIZED' } })),
    );
    renderAt('/orgs');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('shows a signed-in user their organizations', async () => {
    document.cookie = `gp_session=${Date.now() + 600_000}; path=/`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(200, {
          user: { id: 'u1', email: 'ada@example.com', name: 'Ada' },
          memberships: [{ org: { id: 'o1', name: 'Jazz Fest', slug: 'jazz-fest' }, role: 'owner' }],
        }),
      ),
    );
    renderAt('/orgs');
    expect(await screen.findByRole('link', { name: 'Jazz Fest' })).toBeTruthy();
    expect(screen.getByText('Ada')).toBeTruthy();
  });
});
