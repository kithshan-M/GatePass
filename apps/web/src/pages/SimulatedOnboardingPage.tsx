import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api/client';

/**
 * Stands in for Stripe's hosted onboarding when payments are simulated, so
 * the payouts flow can be tried without a Stripe account. Nothing real is
 * collected; the API refuses this outside simulated payments.
 */
export function SimulatedOnboardingPage() {
  const { orgId = '' } = useParams();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function finish(outcome: 'complete' | 'incomplete') {
    setBusy(true);
    setError(null);
    try {
      await api(`/orgs/${orgId}/payouts/simulated-onboarding`, {
        method: 'POST',
        body: { outcome },
      });
      navigate(`/orgs/${orgId}/payouts?onboarding=return`, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      setBusy(false);
    }
  }

  return (
    <section className="card narrow">
      <p className="badge">Simulated</p>
      <h1>Payout account set-up</h1>
      <p>
        With real payments, this is where Stripe asks for the organizer&apos;s identity and bank
        details. Payments are simulated here, so nothing is collected.
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void finish('complete')}
        >
          Complete set-up
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => void finish('incomplete')}
        >
          Leave it unfinished
        </button>
      </div>
    </section>
  );
}
