import { useEffect, useState } from 'react';
import { ApiError, api } from '../api/client';
import { goTo } from '../lib/redirect';

/** "Add to Google Wallet" / "Add to Apple Wallet", for the wallets this site has set up. */
export function WalletButtons({ ticketId }: { ticketId: string }) {
  const [wallets, setWallets] = useState<{ google: boolean; apple: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<{ google: boolean; apple: boolean }>('/wallet').then(
      (w) => !cancelled && setWallets(w),
      () => !cancelled && setWallets({ google: false, apple: false }),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!wallets || (!wallets.google && !wallets.apple)) return null;

  async function google() {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>(`/tickets/${ticketId}/google-wallet`);
      goTo(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not open Google Wallet.');
      setBusy(false);
    }
  }

  return (
    <div className="wallet-buttons">
      {wallets.apple && (
        <a className="button button--ghost" href={`/api/v1/tickets/${ticketId}/wallet.pkpass`}>
          Add to Apple Wallet
        </a>
      )}
      {wallets.google && (
        <button type="button" className="button button--ghost" disabled={busy} onClick={google}>
          Add to Google Wallet
        </button>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
