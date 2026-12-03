import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Order, OrderStatus } from '../api/types';
import { formatMoney } from '../lib/money';
import { useT } from '../i18n';
import { formatInZone } from '../lib/time';

export function OrderStatusBadge({ status }: { status: OrderStatus }) {
  const { t } = useT();
  return <span className={`badge order--${status}`}>{t(`orderStatus.${status}`)}</span>;
}

export function OrdersPage() {
  const { t, tn, rich, intlLocale } = useT();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ orders: Order[] }>('/orders').then(
      (res) => !cancelled && setOrders(res.orders),
      (err: unknown) =>
        !cancelled && setError(err instanceof ApiError ? err.message : t('orders.loadError')),
    );
    return () => {
      cancelled = true;
    };
  }, [t]);

  return (
    <>
      <h1>{t('orders.title')}</h1>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {orders === null && !error && <p className="muted">{t('common.loading')}</p>}
      {orders?.length === 0 && (
        <p className="muted">
          {rich('orders.none', { link: <Link to="/events">{t('common.findEvent')}</Link> })}
        </p>
      )}
      {orders && orders.length > 0 && (
        <ul className="list">
          {orders.map((order) => (
            <li key={order.id}>
              <div>
                <Link to={`/orders/${order.id}`}>{order.event.title}</Link>
                <div className="muted small">
                  {formatInZone(order.event.startsAt, order.event.timezone, intlLocale)} ·{' '}
                  {tn('orders.tickets', order.ticketCount)} ·{' '}
                  {order.total === 0
                    ? t('common.free')
                    : formatMoney(order.total, order.currency, intlLocale)}{' '}
                  · {order.reference}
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
