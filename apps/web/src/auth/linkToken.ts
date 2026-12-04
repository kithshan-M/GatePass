import { useState } from 'react';

/**
 * Reads the one-time token from an emailed link (".../reset-password#token=…")
 * and removes it from the address bar, so it doesn't stay in the browser
 * history or get copied along with the URL. The fragment never reaches the
 * server, so it isn't in any access log either.
 */
export function useLinkToken(): string | null {
  const [token] = useState(() => {
    const match = /(?:^#|&)token=([A-Za-z0-9_-]+)/.exec(window.location.hash);
    if (match) {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );
    }
    return match?.[1] ?? null;
  });
  return token;
}
