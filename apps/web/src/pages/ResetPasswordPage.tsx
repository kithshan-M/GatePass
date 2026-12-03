import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useLinkToken } from '../auth/linkToken';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { useT } from '../i18n';

export function ResetPasswordPage() {
  const token = useLinkToken();
  const { reload } = useAuth();
  const { t } = useT();
  const [password, setPassword] = useState('');
  /** Done; `signedIn` is false when two-step sign-in means they sign in with a code. */
  const [done, setDone] = useState<{ signedIn: boolean } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();
  const [linkInvalid, setLinkInvalid] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      const res = await api<{ twoFactorRequired?: boolean }>('/auth/password/reset', {
        method: 'POST',
        body: { token, password },
      });
      // Without two-step sign-in, the API signed this browser in with the new password.
      if (!res.twoFactorRequired) await reload();
      setDone({ signedIn: !res.twoFactorRequired });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_LINK') setLinkInvalid(true);
      else formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  if (!token || linkInvalid) {
    return (
      <section className="card narrow">
        <h1>{t('reset.invalidTitle')}</h1>
        <p role="alert" className="alert">
          {t('reset.invalid')}
        </p>
        <p>
          <Link to="/forgot-password" className="button">
            {t('reset.newLink')}
          </Link>
        </p>
      </section>
    );
  }

  if (done) {
    return (
      <section className="card narrow">
        <h1>{t('reset.doneTitle')}</h1>
        <p role="status" className="success-panel">
          {done.signedIn ? t('reset.done') : t('reset.doneTwoFactor')}
        </p>
        <p>
          {done.signedIn ? (
            <Link to="/events" className="button">
              {t('common.browseEvents')}
            </Link>
          ) : (
            <Link to="/login" className="button">
              {t('common.signIn')}
            </Link>
          )}
        </p>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1>{t('reset.title')}</h1>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label={t('reset.label')}
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <p className="hint">{t('reset.hint')}</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('common.saving') : t('reset.submit')}
        </button>
      </form>
    </section>
  );
}
