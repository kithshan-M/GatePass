import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import type { CurrentUser } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useLinkToken } from '../auth/linkToken';
import { ResendVerification } from '../components/VerifyEmailBanner';

type Outcome =
  | { status: 'working' }
  | { status: 'done'; user: CurrentUser }
  | { status: 'invalid' }
  | { status: 'error'; message: string };

/**
 * Opens a one-time link from an email: posts its token once, then shows the
 * result. Works signed in or not (links are often opened on another device).
 */
function useLinkAction(endpoint: string): Outcome {
  const token = useLinkToken();
  const { reload } = useAuth();
  const [outcome, setOutcome] = useState<Outcome>(
    token ? { status: 'working' } : { status: 'invalid' },
  );
  // Links work once: never post twice (React runs effects twice in development).
  const sent = useRef(false);

  useEffect(() => {
    if (!token || sent.current) return;
    sent.current = true;
    api<{ user: CurrentUser }>(endpoint, { method: 'POST', body: { token } })
      .then(async ({ user }) => {
        setOutcome({ status: 'done', user });
        // Refresh the header and banners (free when this browser isn't signed in).
        await reload().catch(() => undefined);
      })
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === 'INVALID_LINK') {
          setOutcome({ status: 'invalid' });
        } else {
          setOutcome({
            status: 'error',
            message:
              err instanceof ApiError ? err.message : 'Something went wrong. Try the link again.',
          });
        }
      });
  }, [endpoint, token, reload]);

  return outcome;
}

export function VerifyEmailPage() {
  const outcome = useLinkAction('/auth/email/verify');
  const { state } = useAuth();

  return (
    <section className="card narrow">
      <h1>Confirm your email</h1>
      {outcome.status === 'working' && <p role="status">Confirming your email address…</p>}
      {outcome.status === 'done' && (
        <>
          <p role="status" className="success-panel">
            <strong>{outcome.user.email}</strong> is confirmed. You can buy tickets and create
            organizations now.
          </p>
          <p>
            <Link to="/events" className="button">
              Browse events
            </Link>
          </p>
        </>
      )}
      {outcome.status === 'invalid' && (
        <>
          <p role="alert" className="alert">
            This link is invalid or has expired. Links work once, for 48 hours, and only the newest
            one we sent.
          </p>
          {state.status === 'authenticated' ? (
            state.user.emailVerified ? (
              <p>Your email address is already confirmed: you&apos;re all set.</p>
            ) : (
              <ResendVerification />
            )
          ) : (
            <p>
              <Link to="/login">Sign in</Link> to get a new link.
            </p>
          )}
        </>
      )}
      {outcome.status === 'error' && (
        <p role="alert" className="alert">
          {outcome.message}
        </p>
      )}
    </section>
  );
}

export function ConfirmEmailPage() {
  const outcome = useLinkAction('/auth/email/change/confirm');

  return (
    <section className="card narrow">
      <h1>Confirm your new email</h1>
      {outcome.status === 'working' && <p role="status">Switching your email address…</p>}
      {outcome.status === 'done' && (
        <>
          <p role="status" className="success-panel">
            Your account now uses <strong>{outcome.user.email}</strong>. Sign in with it from now
            on.
          </p>
          <p>
            <Link to="/account">Go to your account</Link>
          </p>
        </>
      )}
      {outcome.status === 'invalid' && (
        <>
          <p role="alert" className="alert">
            This link is invalid or has expired. Links work once, for 24 hours, and only the newest
            one you asked for.
          </p>
          <p>
            You can start the change again from <Link to="/account">your account</Link>.
          </p>
        </>
      )}
      {outcome.status === 'error' && (
        <p role="alert" className="alert">
          {outcome.message}
        </p>
      )}
    </section>
  );
}
