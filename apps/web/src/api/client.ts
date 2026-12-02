export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: {
      fieldErrors?: Record<string, string[]>;
      issues?: { path: string; message: string }[];
    },
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** First validation message for a field, if the API returned one. */
  fieldError(field: string): string | undefined {
    return this.details?.fieldErrors?.[field]?.[0];
  }

  /** First message for an exact nested path, e.g. "address.city". */
  issue(path: string): string | undefined {
    return this.details?.issues?.find((issue) => issue.path === path)?.message;
  }
}

const BASE = '/api/v1';
const NO_REFRESH = new Set(['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout']);

/**
 * The API sets a readable `gp_session` cookie alongside the httpOnly auth
 * cookies. Without it there is no session to check or refresh, so we skip
 * those requests (and their 401s) entirely.
 */
export function hasSessionHint(): boolean {
  return document.cookie.split(';').some((c) => c.trim().startsWith('gp_session='));
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * Refresh tokens rotate and are single-use, so concurrent 401s must share one
 * refresh call; two parallel refreshes would look like token theft to the API.
 */
function refreshSession(): Promise<boolean> {
  refreshInFlight ??= fetch(`${BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function send(path: string, init: RequestInit): Promise<Response> {
  return fetch(`${BASE}${path}`, { credentials: 'same-origin', ...init });
}

export async function api<T>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  };

  let res = await send(path, init);
  if (res.status === 401 && !NO_REFRESH.has(path) && hasSessionHint() && (await refreshSession())) {
    res = await send(path, init);
  }

  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = (data as { error?: { code?: string; message?: string; details?: never } } | null)
      ?.error;
    throw new ApiError(
      res.status,
      error?.code ?? 'UNKNOWN',
      error?.message ?? `Request failed (${res.status})`,
      error?.details,
    );
  }
  return data as T;
}
