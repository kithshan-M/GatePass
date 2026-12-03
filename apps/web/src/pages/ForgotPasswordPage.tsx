import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';

export function ForgotPasswordPage() {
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
        <h1>Check your inbox</h1>
        <p role="status">
          If an account uses <strong>{sentTo}</strong>, we&apos;ve emailed it a link to choose a new
          password.
        </p>
        <p className="muted">
          The link works once and expires in 1 hour. Nothing arrived after a few minutes? Check your
          spam folder, or{' '}
          <button type="button" className="link-button" onClick={() => setSentTo(null)}>
            try again
          </button>
          .
        </p>
        <p>
          <Link to="/login">Back to sign in</Link>
        </p>
      </section>
    );
  }

  return (
    <section className="card narrow">
      <h1>Forgot your password?</h1>
      <p className="muted">Enter your email and we&apos;ll send you a link to choose a new one.</p>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={formError.field('email')}
        />
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Sending…' : 'Send reset link'}
        </button>
      </form>
      <p className="muted">
        Remembered it? <Link to="/login">Sign in</Link>
      </p>
    </section>
  );
}
