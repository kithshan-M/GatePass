import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { useT } from '../i18n';

export function ForgotPasswordPage() {
  const { t, rich } = useT();
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      await api('/auth/password/forgot', { method: 'POST', body: { email } });
      setSentTo(email.trim());
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  if (sentTo) {
    return (
      <section className="card narrow">
        <h1>{t('forgot.sentTitle')}</h1>
        <p role="status">{rich('forgot.sent', { email: <strong>{sentTo}</strong> })}</p>
        <p className="muted">
          {rich('forgot.sentHint', {
            retry: (
              <button type="button" className="link-button" onClick={() => setSentTo(null)}>
                {t('forgot.tryAgain')}
              </button>
            ),
          })}
        </p>
        <p>
          <Link to="/login">{t('forgot.back')}</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1>{t('forgot.title')}</h1>
      <p className="muted">{t('forgot.lead')}</p>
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
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('common.sending') : t('forgot.submit')}
        </button>
      </form>
      <p className="muted">
        {rich('forgot.remembered', { link: <Link to="/login">{t('common.signIn')}</Link> })}
      </p>
    </section>
  );
}
