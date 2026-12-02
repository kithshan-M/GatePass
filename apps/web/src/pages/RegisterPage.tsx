import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';

export function RegisterPage() {
  const { state, register } = useAuth();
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
      <h1>Create your account</h1>
      <form onSubmit={onSubmit} noValidate>
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        <Field
          label="Name"
          autoComplete="name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={formError.field('name')}
        />
        <Field
          label="Email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={formError.field('email')}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <p className="hint">At least 10 characters.</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <p className="muted">
        Already have an account?{' '}
        <Link to="/login" state={{ from }}>
          Sign in
        </Link>
      </p>
    </section>
  );
}
