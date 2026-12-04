import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Order, OrderStatus, PaymentConfig, Ticket } from '../api/types';
import { PayHerePayment, SimulatedPayment, StripePayment } from '../checkout/payment';
import { formatMoney } from '../lib/money';
import { formatInZone } from '../lib/time';
import { PriceBreakdown } from '../components/PriceBreakdown';
import { Countdown } from '../seatmap/SeatPicker';

const FAILURE: Record<string, string> = {
  seats_unavailable:
    'Some of your seats were taken before your payment completed, so we could not issue tickets.',
  event_cancelled: 'The event was cancelled before your payment completed.',
  payment_setup_failed: 'We could not start the payment.',
};

const POLL_MS = 1500;
const POLL_LIMIT_MS = 30_000;

/** Checkout while payment is pending; the order's details and outcome afterwards. */
export function OrderPage() {
  const { orderId = '' } = useParams();
  const [params] = useSearchParams();
  const [order, setOrder] = useState<Order | null>(null);
  const [config, setConfig] = useState<PaymentConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Back from paying elsewhere: Stripe adds redirect_status, PayHere returns to
  // ?payment=returned. Either way the API confirms the outcome, not the URL.
  const [confirming, setConfirming] = useState(
    params.has('redirect_status') || params.get('payment') === 'returned',
  );
  const leftPayHere = params.get('payment') === 'cancelled';
  const pollStarted = useRef(0);

  const fetchOrder = useCallback(
    () => api<{ order: Order }>(`/orders/${orderId}`).then((res) => res.order),
    [orderId],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchOrder(), api<PaymentConfig>('/payments/config')]).then(
      ([o, c]) => {
        if (cancelled) return;
        setOrder(o);
        setConfig(c);
      },
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load this order.'),
    );
    return () => {
      cancelled = true;
    };
  }, [fetchOrder]);

  // After paying, wait for the API to confirm (webhook, or its own check with the provider).
  useEffect(() => {
    if (!confirming) return;
    pollStarted.current ||= Date.now();
    const timer = setInterval(() => {
      void fetchOrder().then((o) => {
        setOrder(o);
        if (o.status !== 'pending_payment' || Date.now() - pollStarted.current > POLL_LIMIT_MS) {
          setConfirming(false);
        }
      });
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [confirming, fetchOrder]);

  if (error)
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  if (!order || !config) return <p className="muted">Loading…</p>;

  const pending = order.status === 'pending_payment';

  async function cancel() {
    if (!window.confirm('Cancel this order? Your seats stay reserved until your hold runs out.'))
      return;
    try {
      setOrder(
        (await api<{ order: Order }>(`/orders/${orderId}/cancel`, { method: 'POST' })).order,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not cancel the order.');
    }
  }

  return (
    <div className="checkout">
      <p className="breadcrumb">
        <Link to={`/events/${order.eventId}`}>← {order.event.title}</Link>
      </p>
      <Outcome order={order} confirming={confirming} />

      <div className="checkout-grid">
        <section className="card" aria-labelledby="summary-heading">
          <h2 id="summary-heading">Order {order.reference}</h2>
          <p className="muted">
            {order.event.title} · {formatInZone(order.event.startsAt, order.event.timezone)}
            <br />
            {order.event.venue}
          </p>
          <ul className="hold-lines">
            {order.items.map((item) =>
              item.kind === 'seat' ? (
                <li key={item.seatId}>
                  <span>
                    {item.section} · Row {item.row}, Seat {item.number}
                  </span>
                  <span>{formatMoney(item.price, order.currency)}</span>
                  <span />
                </li>
              ) : (
                <li key={item.sectionId}>
                  <span>
                    {item.quantity} × {item.section}
                  </span>
                  <span>{formatMoney(item.price, order.currency)}</span>
                  <span />
                </li>
              ),
            )}
          </ul>
          {order.total === 0 && order.pricing.subtotal === 0 ? (
            <p className="hold-total">
              <span>
                {order.ticketCount} {order.ticketCount === 1 ? 'ticket' : 'tickets'}
              </span>
              <strong>Free</strong>
            </p>
          ) : (
            <PriceBreakdown
              pricing={order.pricing}
              total={order.total}
              currency={order.currency}
              promoCode={order.promoCode}
              ticketCount={order.ticketCount}
            />
          )}
          {order.refunds.length > 0 && (
            <div className="refund-list">
              <h3>Refunds</h3>
              <ul>
                {order.refunds.map((r) => (
                  <li key={r.id}>
                    <strong>{formatMoney(r.amount, order.currency)}</strong> for {r.tickets}{' '}
                    {r.tickets === 1 ? 'ticket' : 'tickets'} · {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {pending && !confirming && (
          <section className="card" aria-labelledby="payment-heading">
            <h2 id="payment-heading">Payment</h2>
            <Countdown expiresAt={order.expiresAt} label="Complete payment within" />
            {leftPayHere && !order.payment.lastError && (
              <p className="notice" role="status">
                You left PayHere without paying. You can try again.
              </p>
            )}
            {order.payment.lastError && (
              <p className="alert" role="alert">
                {order.payment.lastError} Please try again.
              </p>
            )}
            {config.provider === 'payhere' ? (
              <PayHerePayment order={order} demo={config.demo} />
            ) : config.provider === 'stripe' &&
              config.publishableKey &&
              order.payment.clientSecret ? (
              <StripePayment
                order={order}
                publishableKey={config.publishableKey}
                onSubmitted={() => setConfirming(true)}
              />
            ) : (
              <SimulatedPayment order={order} onUpdated={setOrder} />
            )}
            <button
              type="button"
              className="link-button cancel-order"
              onClick={() => void cancel()}
            >
              Cancel order
            </button>
          </section>
        )}

        {order.status === 'paid' && order.ticketCount > 0 && <OrderTickets orderId={order.id} />}
      </div>
    </div>
  );
}

/** A paid order's tickets, with a way to get the email again. */
function OrderTickets({ orderId }: { orderId: string }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api<{ tickets: Ticket[] }>(`/tickets?orderId=${orderId}`).then(
      (res) => !cancelled && setTickets(res.tickets),
      () => !cancelled && setTickets([]),
    );
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  async function resend() {
    setSending(true);
    setMessage(null);
    try {
      await api(`/orders/${orderId}/resend-tickets`, { method: 'POST' });
      setMessage({ text: 'Sent. Check your inbox in a minute.', error: false });
    } catch (err) {
      setMessage({
        text: err instanceof ApiError ? err.message : 'Could not send the email.',
        error: true,
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card" aria-labelledby="tickets-heading">
      <h2 id="tickets-heading">Your tickets</h2>
      {tickets === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <ul className="list compact">
          {tickets.map((t) => (
            <li key={t.id}>
              <Link to={`/tickets/${t.id}`}>{t.label}</Link>
              <span className="muted small ticket-code">{t.code}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="muted small">We also emailed them to you.</p>
      <div className="form-actions">
        <Link to="/tickets" className="button">
          Open my tickets
        </Link>
        <button
          type="button"
          className="link-button"
          disabled={sending}
          onClick={() => void resend()}
        >
          {sending ? 'Sending…' : 'Email my tickets again'}
        </button>
      </div>
      {message && (
        <p
          className={message.error ? 'alert' : 'success'}
          role={message.error ? 'alert' : 'status'}
        >
          {message.text}
        </p>
      )}
    </section>
  );
}

const HEADINGS: Record<Exclude<OrderStatus, 'pending_payment'>, string> = {
  paid: "You're going!",
  failed: 'Payment refunded',
  expired: 'This order expired',
  cancelled: 'Order cancelled',
  refunded: 'Order refunded',
};

function Outcome({ order, confirming }: { order: Order; confirming: boolean }) {
  if (order.status === 'pending_payment') {
    return (
      <>
        <h1>{confirming ? 'Confirming your payment…' : 'Checkout'}</h1>
        {confirming && (
          <p className="notice" role="status">
            This usually takes a few seconds. Please keep this page open.
          </p>
        )}
      </>
    );
  }
  return (
    <>
      <h1>{HEADINGS[order.status]}</h1>
      <p className={order.status === 'paid' ? 'success-panel' : 'notice'} role="status">
        {order.status === 'paid' && (
          <>
            Payment received. Your order reference is <strong>{order.reference}</strong>. Your
            tickets are below, and on their way to your inbox.
          </>
        )}
        {order.status === 'failed' && (
          <>
            {FAILURE[order.failureReason ?? ''] ?? 'The order could not be completed.'}{' '}
            {order.refundedAt && 'Your payment has been refunded in full.'}
          </>
        )}
        {order.status === 'refunded' && (
          <>
            {order.total > 0
              ? 'The organizer refunded this order in full; it can take 5–10 business days to reach your account.'
              : 'The organizer cancelled this order.'}{' '}
            {order.refundReason && <>Reason: {order.refundReason}. </>}
            The tickets no longer admit entry.{' '}
          </>
        )}
        {order.status === 'expired' && 'Payment was not completed in time. No money was taken.'}
        {order.status === 'cancelled' && 'No money was taken.'}{' '}
        {order.status !== 'paid' && <Link to={`/events/${order.eventId}`}>Back to the event</Link>}
      </p>
    </>
  );
}
