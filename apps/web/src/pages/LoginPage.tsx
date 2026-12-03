import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { useT } from '../i18n';

export function LoginPage() {
  const { state, login, completeTwoFactor } = useAuth();
  const { t, rich } = useT();
  const navigate = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/orgs';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  /** Set once the password was right and the account wants a code too. */
  const [challenge, setChallenge] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  if (state.status === 'authenticated') return <Navigate to={from} replace />;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      const next = await login(email, password);
      if (next) {
        setPassword('');
        setChallenge(next.challenge);
      } else {
        navigate(from, { replace: true });
      }
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  if (challenge) {
    return (
      <SecondStep
        onSubmit={async (code) => {
          await completeTwoFactor(challenge, code);
          navigate(from, { replace: true });
        }}
        onRestart={() => setChallenge(null)}
      />
    );
  }

  return (
    <section className="card narrow">
      <h1>{t('login.title')}</h1>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label={t('common.email')}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={formError.field('email')}
        />
        <Field
          label={t('common.password')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('login.submitting') : t('login.title')}
        </button>
      </form>
      <p>
        <Link to="/forgot-password">{t('login.forgot')}</Link>
      </p>
      <p className="muted">
        {rich('login.new', {
          link: (
            <Link to="/register" state={{ from }}>
              {t('login.createAccount')}
            </Link>
          ),
        })}
      </p>
    </section>
  );
}

/** A code from the authenticator app, or a recovery code. */
function SecondStep({
  onSubmit,
  onRestart,
}: {
  onSubmit: (code: string) => Promise<void>;
  onRestart: () => void;
}) {
  const { t } = useT();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [expired, setExpired] = useState(false);
  const formError = useFormError();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      await onSubmit(code.trim());
    } catch (err) {
      // Too many tries, or too slow: back to the password.
      if (err instanceof ApiError && err.code === 'CHALLENGE_EXPIRED') setExpired(true);
      formError.setError(err);
      setCode('');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card narrow">
      <h1>{t('login.codeTitle')}</h1>
      <p className="muted">{recovery ? t('login.recoveryLead') : t('login.codeLead')}</p>
      <form onSubmit={submit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        {formError.field('code') && !formError.message && (
          <p className="alert" role="alert">
            {formError.field('code')}
          </p>
        )}
        {!expired && (
          <>
            <Field
              key={recovery ? 'recovery' : 'app'}
              label={recovery ? t('login.recoveryLabel') : t('login.codeLabel')}
              autoComplete="one-time-code"
              inputMode={recovery ? 'text' : 'numeric'}
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
              maxLength={recovery ? 20 : 6}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button type="submit" className="button" disabled={submitting || !code.trim()}>
              {submitting ? t('login.verifying') : t('login.verify')}
            </button>
          </>
        )}
      </form>
      {!expired && (
        <p>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setRecovery(!recovery);
              setCode('');
              formError.clear();
            }}
          >
            {recovery ? t('login.useApp') : t('login.useRecovery')}
          </button>
        </p>
      )}
      <p>
        <button type="button" className="link-button" onClick={onRestart}>
          {t('login.startOver')}
        </button>
      </p>
    </section>
  );
}
