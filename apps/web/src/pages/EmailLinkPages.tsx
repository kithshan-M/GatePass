import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import type { CurrentUser } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useLinkToken } from '../auth/linkToken';
import { ResendVerification } from '../components/VerifyEmailBanner';
import { useT } from '../i18n';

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
  const { t } = useT();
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
            message: err instanceof ApiError ? err.message : t('emailLink.error'),
          });
        }
      });
  }, [endpoint, token, reload, t]);

  return outcome;
}

export function VerifyEmailPage() {
  const outcome = useLinkAction('/auth/email/verify');
  const { state } = useAuth();
  const { t, rich } = useT();

  return (
    <section className="card narrow">
      <h1>{t('verify.title')}</h1>
      {outcome.status === 'working' && <p role="status">{t('verify.working')}</p>}
      {outcome.status === 'done' && (
        <>
          <p role="status" className="success-panel">
            {rich('verify.done', { email: <strong>{outcome.user.email}</strong> })}
          </p>
          <p>
            <Link to="/events" className="button">
              {t('common.browseEvents')}
            </Link>
          </p>
        </>
      )}
      {outcome.status === 'invalid' && (
        <>
          <p role="alert" className="alert">
            {t('verify.invalid')}
          </p>
          {state.status === 'authenticated' ? (
            state.user.emailVerified ? (
              <p>{t('verify.already')}</p>
            ) : (
              <ResendVerification />
            )
          ) : (
            <p>
              {rich('verify.signInForLink', {
                link: <Link to="/login">{t('common.signIn')}</Link>,
              })}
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
  const { t, rich } = useT();

  return (
    <section className="card narrow">
      <h1>{t('confirmEmail.title')}</h1>
      {outcome.status === 'working' && <p role="status">{t('confirmEmail.working')}</p>}
      {outcome.status === 'done' && (
        <>
          <p role="status" className="success-panel">
            {rich('confirmEmail.done', { email: <strong>{outcome.user.email}</strong> })}
          </p>
          <p>
            <Link to="/account">{t('confirmEmail.goAccount')}</Link>
          </p>
        </>
      )}
      {outcome.status === 'invalid' && (
        <>
          <p role="alert" className="alert">
            {t('confirmEmail.invalid')}
          </p>
          <p>
            {rich('confirmEmail.restart', {
              link: <Link to="/account">{t('confirmEmail.yourAccount')}</Link>,
            })}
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
