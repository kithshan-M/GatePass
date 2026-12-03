import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { ResendVerification } from '../components/VerifyEmailBanner';

export function AccountPage() {
  const { state } = useAuth();
  if (state.status !== 'authenticated') return null; // RequireAuth handles the rest
  const { user } = state;

  return (
    <>
      <h1>Your account</h1>

      <section className="card" aria-labelledby="profile-heading">
        <h2 id="profile-heading">Profile</h2>
        <dl className="details">
          <dt>Name</dt>
          <dd>{user.name}</dd>
          <dt>Email</dt>
          <dd>
            {user.email}{' '}
            {user.emailVerified ? (
              <span className="badge badge--ok">Confirmed</span>
            ) : (
              <>
                <span className="badge badge--warn">Not confirmed</span> <ResendVerification />
              </>
            )}
          </dd>
        </dl>
      </section>

      <ChangePassword />
      <ChangeEmail currentEmail={user.email} />
      <SignOutEverywhere />
    </>
  );
}

function ChangePassword() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setSaved(false);
    formError.clear();
    try {
      await api('/auth/password/change', {
        method: 'POST',
        body: { currentPassword, newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setSaved(true);
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-labelledby="password-heading">
      <h2 id="password-heading">Change password</h2>
      <form onSubmit={onSubmit} noValidate className="narrow-form">
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        {saved && (
          <p className="success-panel" role="status">
            Password changed. Your other devices were signed out; this one stays signed in.
          </p>
        )}
        <Field
          label="Current password"
          type="password"
          autoComplete="current-password"
          required
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          error={formError.field('currentPassword')}
        />
        <Field
          label="New password"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          error={formError.field('newPassword')}
        />
        <p className="hint">At least 10 characters.</p>
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Saving…' : 'Change password'}
        </button>
      </form>
    </section>
  );
}

function ChangeEmail({ currentEmail }: { currentEmail: string }) {
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const formError = useFormError();

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setPending(null);
    formError.clear();
    try {
      const res = await api<{ pendingEmail: string }>('/auth/email/change', {
        method: 'POST',
        body: { newEmail, password },
      });
      setPending(res.pendingEmail);
      setNewEmail('');
      setPassword('');
    } catch (err) {
      formError.setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-labelledby="email-heading">
      <h2 id="email-heading">Change email address</h2>
      <p className="muted">
        We&apos;ll send a confirmation link to the new address. Until you open it, sign-ins and
        tickets keep using {currentEmail}.
      </p>
      <form onSubmit={onSubmit} noValidate className="narrow-form">
        {formError.message && (
          <p className="alert" role="alert">
            {formError.message}
          </p>
        )}
        {pending && (
          <p className="success-panel" role="status">
            Almost done: open the link we sent to <strong>{pending}</strong> to make the switch.
          </p>
        )}
        <Field
          label="New email"
          type="email"
          autoComplete="email"
          required
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          error={formError.field('newEmail')}
        />
        <Field
          label="Your password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={formError.field('password')}
        />
        <button type="submit" className="button" disabled={submitting}>
          {submitting ? 'Sending…' : 'Send confirmation link'}
        </button>
      </form>
    </section>
  );
}

function SignOutEverywhere() {
  const { reload } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function signOutEverywhere() {
    if (
      !window.confirm(
        'Sign out on every device, including this one? You will need your password to sign back in.',
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api('/auth/logout-everywhere', { method: 'POST' });
    } finally {
      await reload().catch(() => undefined);
      navigate('/login', { replace: true });
    }
  }

  return (
    <section className="card" aria-labelledby="sessions-heading">
      <h2 id="sessions-heading">Devices</h2>
      <p className="muted">
        Lost a phone, or signed in on a shared computer? Sign out everywhere. Pages already open
        elsewhere stop working within 15 minutes.
      </p>
      <button
        type="button"
        className="button button--danger"
        onClick={signOutEverywhere}
        disabled={busy}
      >
        {busy ? 'Signing out…' : 'Sign out everywhere'}
      </button>
    </section>
  );
}
