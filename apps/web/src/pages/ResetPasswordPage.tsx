import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { useLinkToken } from '../auth/linkToken';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';

export function ResetPasswordPage() {
  const token = useLinkToken();
  const { reload } = useAuth();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();
  const [linkInvalid, setLinkInvalid] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    formError.clear();
    try {
      await api('/auth/password/reset', { method: 'POST', body: { token, password } });
      // The API signed this browser in with the new password.
      await reload();
      setDone(true);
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
        <h1>This link doesn&apos;t work</h1>
        <p role="alert" className="alert">
          This reset link is invalid or has expired. Links work once, for 1 hour, and only the
          newest one you asked for.
        </p>
        <p>
          <Link to="/forgot-password" className="button">
            Send a new link
          </Link>
        </p>
      </section>
    );
  }

  if (done) {
    return (
      <section className="card narrow">
        <h1>Password changed</h1>
        <p role="status" className="success-panel">
          Your new password is set and you&apos;re signed in. Every other device was signed out.
        </p>
        <p>
          <Link to="/events" className="button">
            Browse events
          </Link>
        </p>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1>Choose a new password</h1>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <p className="hint">At least 10 characters. A few unrelated words work well.</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Saving…' : 'Set new password'}
        </button>
      </form>
    </section>
  );
}
