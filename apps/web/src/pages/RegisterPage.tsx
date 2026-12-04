import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { useT } from '../i18n';

export function RegisterPage() {
  const { state, register } = useAuth();
  const { t, rich } = useT();
  const navigate = useNavigate();
  // Back to where the visitor came from, e.g. an event they were booking.
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/orgs';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  if (state.status === 'authenticated') return <Navigate to={from} replace />;

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      await register(name, email, password);
      navigate(from, { replace: true });
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card narrow">
      <h1>{t('register.title')}</h1>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label={t('common.name')}
          autoComplete="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={formError.field('name')}
        />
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
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <p className="hint">{t('common.passwordHint')}</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? t('register.submitting') : t('register.submit')}
        </button>
      </form>
      <p className="muted">
        {rich('register.haveAccount', {
          link: (
            <Link to="/login" state={{ from }}>
              {t('common.signIn')}
            </Link>
          ),
        })}
      </p>
    </section>
  );
}
