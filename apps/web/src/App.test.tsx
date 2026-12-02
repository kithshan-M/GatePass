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
});

describe('App routing', () => {
  it('sends signed-out visitors from a protected page to sign in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(401, { error: { code: 'UNAUTHORIZED' } })),
    );
    renderAt('/orgs');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('shows a signed-in user their organizations', async () => {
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
