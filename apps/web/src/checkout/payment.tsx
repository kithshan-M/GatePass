import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useState, type FormEvent } from 'react';
import { ApiError, api } from '../api/client';
import type { Order } from '../api/types';
import { formatMoney } from '../lib/money';

/** Stripe.js is loaded from js.stripe.com once per publishable key (PCI requirement). */
const stripes = new Map<string, Promise<Stripe | null>>();
function getStripe(publishableKey: string) {
  let promise = stripes.get(publishableKey);
  if (!promise) {
    promise = loadStripe(publishableKey);
    stripes.set(publishableKey, promise);
  }
  return promise;
}

interface PaymentProps {
  order: Order;
  /** Called once the payer has submitted; the order is confirmed asynchronously. */
  onSubmitted: () => void;
}

/** Card details go straight to Stripe from the browser; they never touch our API. */
export function StripePayment({
  order,
  publishableKey,
  onSubmitted,
}: PaymentProps & { publishableKey: string }) {
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  return (
    <Elements
      stripe={getStripe(publishableKey)}
      options={{
        clientSecret: order.payment.clientSecret,
        appearance: { theme: dark ? 'night' : 'stripe' },
      }}
    >
      <StripeForm order={order} onSubmitted={onSubmitted} />
    </Elements>
  );
}

function StripeForm({ order, onSubmitted }: PaymentProps) {
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!stripe || !elements) return;
    setSubmitting(true);
    setError(null);
    const { error: stripeError } = await stripe.confirmPayment({
      elements,
      // Only some payment methods (e.g. bank redirects) leave the page; cards don't.
      confirmParams: { return_url: window.location.href },
      redirect: 'if_required',
    });
    setSubmitting(false);
    if (stripeError) setError(stripeError.message ?? 'The payment could not be completed.');
    else onSubmitted();
  }

  return (
    <form onSubmit={onSubmit}>
      <PaymentElement />
      {error && (
        <p className="alert payment-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="button pay-button" disabled={!stripe || submitting}>
        {submitting ? 'Processing…' : `Pay ${formatMoney(order.total, order.currency)}`}
      </button>
    </form>
  );
}

/** Development stand-in for Stripe. No money moves. */
export function SimulatedPayment({
  order,
  onUpdated,
}: {
  order: Order;
  onUpdated: (order: Order) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function simulate(outcome: 'succeed' | 'decline') {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ order: Order }>(`/orders/${order.id}/simulate`, {
        method: 'POST',
        body: { outcome },
      });
      onUpdated(res.order);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <p className="notice">
        <strong>Test mode.</strong> Payments are simulated and no card is needed. Add Stripe keys to
        the API to take real payments.
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void simulate('succeed')}
        >
          Pay {formatMoney(order.total, order.currency)} (simulated)
        </button>
        <button
          type="button"
          className="button button--ghost"
          disabled={busy}
          onClick={() => void simulate('decline')}
        >
          Simulate a declined card
        </button>
      </div>
    </div>
  );
}
