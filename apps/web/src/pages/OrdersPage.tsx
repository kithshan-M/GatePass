import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Order, OrderStatus } from '../api/types';
import { formatMoney } from '../lib/money';
import { formatInZone } from '../lib/time';

const STATUS_LABEL: Record<OrderStatus, string> = {
  pending_payment: 'Awaiting payment',
  paid: 'Paid',
  expired: 'Expired',
  cancelled: 'Cancelled',
  failed: 'Failed · refunded',
  refunded: 'Refunded',
};

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`badge order--${status}`}>{STATUS_LABEL[status]}</span>;
}

export function OrdersPage() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ orders: Order[] }>('/orders').then(
      (res) => !cancelled && setOrders(res.orders),
      (err: unknown) =>
        !cancelled &&
        setError(err instanceof ApiError ? err.message : 'Could not load your orders.'),
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <h1>Your orders</h1>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {orders === null && !error && <p className="muted">Loading…</p>}
      {orders?.length === 0 && (
        <p className="muted">
          No orders yet. <Link to="/events">Find an event</Link>.
        </p>
      )}
      {orders && orders.length > 0 && (
        <ul className="list">
          {orders.map((order) => (
            <li key={order.id}>
              <div>
                <Link to={`/orders/${order.id}`}>{order.event.title}</Link>
                <div className="muted small">
                  {formatInZone(order.event.startsAt, order.event.timezone)} · {order.ticketCount}{' '}
                  {order.ticketCount === 1 ? 'ticket' : 'tickets'} ·{' '}
                  {order.total === 0 ? 'Free' : formatMoney(order.total, order.currency)} ·{' '}
                  {order.reference}
                </div>
              </div>
              <OrderStatusBadge status={order.status} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
