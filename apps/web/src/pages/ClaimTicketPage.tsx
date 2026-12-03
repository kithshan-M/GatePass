import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, api } from '../api/client';
import type { TransferPreview } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useLinkToken } from '../auth/linkToken';
import { formatInZone } from '../lib/time';

/** Survives the sign-in or sign-up detour; this tab only. */
const STORAGE_KEY = 'gp_claim_token';

function rememberedToken(fresh: string | null): string | null {
  try {
    if (fresh) sessionStorage.setItem(STORAGE_KEY, fresh);
    return fresh ?? sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return fresh;
  }
}

function forgetToken() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** Where a transfer email's link lands: see the ticket, then claim it. */
export function ClaimTicketPage() {
  const linkToken = useLinkToken();
  const [token] = useState(() => rememberedToken(linkToken));
  const { state, reload } = useAuth();
  const navigate = useNavigate();
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [error, setError] = useState<string | null>(token ? null : 'invalid');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api<{ transfer: TransferPreview }>('/transfers/preview', { method: 'POST', body: { token } })
      .then((res) => !cancelled && setPreview(res.transfer))
      .catch((err: unknown) => {
        if (cancelled) return;
        forgetToken();
        setError(err instanceof ApiError && err.code === 'INVALID_LINK' ? 'invalid' : 'failed');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function claim() {
    setClaiming(true);
    setClaimError(null);
    try {
      const res = await api<{ ticketId: string }>('/transfers/claim', {
        method: 'POST',
        body: { token },
      });
      forgetToken();
      await reload().catch(() => undefined);
      navigate(`/tickets/${res.ticketId}`, { replace: true });
    } catch (err) {
      setClaimError(err instanceof ApiError ? err.message : 'Could not claim the ticket.');
      setClaiming(false);
    }
  }

  if (error) {
    return (
      <section className="card narrow">
        <h1>This link doesn&apos;t work</h1>
        <p role="alert" className="alert">
          {error === 'invalid'
            ? 'This transfer link is invalid, expired, already used, or was cancelled. Ask the sender to send the ticket again.'
            : 'Could not load this transfer. Try the link again.'}
        </p>
      </section>
    );
  }
  if (!preview) return <p className="muted">Loading…</p>;

  const { ticket } = preview;
  return (
    <section className="card narrow">
      <h1>A ticket for you</h1>
      <p>
        <strong>{preview.fromName}</strong> is giving you a ticket:
      </p>
      <div className="claim-ticket">
        <p className="ticket-seat">{ticket.event.title}</p>
        <p>{formatInZone(ticket.event.startsAt, ticket.event.timezone)}</p>
        <p className="muted">{ticket.event.venue}</p>
        <p>
          {ticket.label}
          {ticket.tierName ? ` · ${ticket.tierName}` : ''}
        </p>
      </div>
      {claimError && (
        <p className="alert" role="alert">
          {claimError}
        </p>
      )}
      {state.status === 'authenticated' ? (
        <>
          <button type="button" className="button" disabled={claiming} onClick={claim}>
            {claiming ? 'Claiming…' : 'Claim ticket'}
          </button>
          <p className="muted small">
            It was sent to {preview.toEmail}: claim it with that account.
          </p>
        </>
      ) : state.status === 'anonymous' ? (
        <p>
          It was sent to {preview.toEmail}.{' '}
          <Link to="/login" state={{ from: '/claim-ticket' }}>
            Sign in
          </Link>{' '}
          or{' '}
          <Link to="/register" state={{ from: '/claim-ticket' }}>
            create an account
          </Link>{' '}
          with that address to claim it.
        </p>
      ) : null}
    </section>
  );
}
