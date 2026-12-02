import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from './client';

const json = (status: number, body: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const clearHint = () => {
  document.cookie = 'gp_session=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
};

// Most tests act as a browser that has (or had) a session.
beforeEach(() => {
  document.cookie = 'gp_session=1; path=/';
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearHint();
});

describe('api client', () => {
  it('does not try to refresh when there is no session hint', async () => {
    clearHint();
    const fetchMock = vi.fn(async () => json(401, { error: { code: 'UNAUTHORIZED' } }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/orgs')).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes the session once on 401 and retries', async () => {
    let authed = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/v1/auth/refresh') {
        authed = true;
        return json(200, {});
      }
      return authed ? json(200, { ok: true }) : json(401, { error: { code: 'UNAUTHORIZED' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/orgs')).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/orgs',
      '/api/v1/auth/refresh',
      '/api/v1/orgs',
    ]);
  });

  it('shares one refresh between concurrent 401s', async () => {
    let authed = false;
    let refreshes = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/v1/auth/refresh') {
          refreshes++;
          await new Promise((resolve) => setTimeout(resolve, 10));
          authed = true;
          return json(200, {});
        }
        return authed ? json(200, {}) : json(401, {});
      }),
    );

    await Promise.all([api('/a'), api('/b'), api('/c')]);
    expect(refreshes).toBe(1);
  });

  it('does not try to refresh on a failed login', async () => {
    const fetchMock = vi.fn(async () =>
      json(401, { error: { code: 'UNAUTHORIZED', message: 'Invalid email or password' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(api('/auth/login', { method: 'POST', body: {} })).rejects.toThrow(
      'Invalid email or password',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('exposes validation errors per field', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(422, {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Request validation failed',
            details: { fieldErrors: { email: ['Invalid email address'] } },
          },
        }),
      ),
    );
    const error = await api('/auth/register', { method: 'POST', body: {} }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).fieldError('email')).toBe('Invalid email address');
  });

  it('returns undefined for 204 responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(api('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});
