import { useState } from 'react';
import { ApiError, api } from '../api/client';
import { useAuth } from '../auth/AuthContext';

/** "Resend the email" with feedback; the API limits it to a few times an hour. */
export function ResendVerification() {
  const { reload } = useAuth();
  const [state, setState] = useState<
    { status: 'idle' | 'sending' | 'sent' } | { status: 'error'; message: string }
  >({ status: 'idle' });

  async function resend() {
    setState({ status: 'sending' });
    try {
      const res = await api<{ status: 'sent' | 'already_verified' }>('/auth/email/verify/resend', {
        method: 'POST',
      });
      if (res.status === 'already_verified') await reload();
      setState({ status: 'sent' });
    } catch (err) {
      setState({
        status: 'error',
        message: err instanceof ApiError ? err.message : 'Could not send the email. Try again.',
      });
    }
  }

  if (state.status === 'sent') {
    return (
      <span role="status">
        Sent. Check your inbox (and spam folder) for the newest email: earlier links stop working.
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        className="link-button"
        onClick={resend}
        disabled={state.status === 'sending'}
      >
        {state.status === 'sending' ? 'Sending…' : 'Resend the email'}
      </button>
      {state.status === 'error' && (
        <span role="alert" className="field-error">
          {' '}
          {state.message}
        </span>
      )}
    </>
  );
}

/**
 * Shown on every page while the signed-in user hasn't confirmed their email:
 * buying tickets and creating organizations need it.
 */
export function VerifyEmailBanner() {
  const { state } = useAuth();
  if (state.status !== 'authenticated' || state.user.emailVerified) return null;
  return (
    <div className="notice verify-banner">
      <p>
        <strong>Confirm your email address</strong> to buy tickets and create organizations. We sent
        a link to <strong>{state.user.email}</strong>.
      </p>
      <p>
        <ResendVerification />
      </p>
    </div>
  );
}
