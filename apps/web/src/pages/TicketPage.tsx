import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api/client';
import type { Ticket } from '../api/types';
import { useT } from '../i18n';
import { formatInZone } from '../lib/time';
import { TicketStatus } from './TicketsPage';
import { TransferTicket } from '../tickets/TransferTicket';
import { WalletButtons } from '../tickets/WalletButtons';

/** One ticket, with a large QR code to show at the entrance. */
export function TicketPage() {
  const { ticketId = '' } = useParams();
  const { t, intlLocale } = useT();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [error, setError] = useState<string | null>(null);
  // When the page opened: transfers close at the event's start.
  const [openedAt] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    api<{ ticket: Ticket }>(`/tickets/${ticketId}`).then(
      (res) => !cancelled && setTicket(res.ticket),
      (err: unknown) =>
        !cancelled &&
        setError(
          err instanceof ApiError && err.status === 404
            ? t('ticket.notFound')
            : t('ticket.loadError'),
        ),
    );
    return () => {
      cancelled = true;
    };
  }, [ticketId, t]);

  if (error)
    return (
      <p className="alert" role="alert">
        {error}
      </p>
    );
  if (!ticket) return <p className="muted">{t('common.loading')}</p>;

  const usable = ticket.status === 'valid' && !ticket.checkedInAt;

  return (
    <>
      <p className="breadcrumb">
        <Link to="/tickets">{t('ticket.back')}</Link>
      </p>
      <article className="ticket-pass" aria-labelledby="ticket-title">
        <p className="muted small">{ticket.event.venue}</p>
        <h1 id="ticket-title">{ticket.event.title}</h1>
        <p>{formatInZone(ticket.event.startsAt, ticket.event.timezone, intlLocale)}</p>

        <div className={`ticket-qr${usable ? '' : ' is-unusable'}`}>
          <img
            src={`/api/v1/tickets/${ticket.id}/qr.svg`}
            alt={t('ticket.qrAlt', { code: ticket.code })}
            width={280}
            height={280}
          />
        </div>

        <p className="ticket-seat">{ticket.label}</p>
        <p className="muted">
          {ticket.tierName ? `${ticket.tierName} · ` : ''}
          <span className="ticket-code">{ticket.code}</span>
        </p>
        <p>
          <TicketStatus ticket={ticket} />
        </p>
        {ticket.status === 'void' && <p className="alert">{t('ticket.void')}</p>}
        {ticket.checkedInAt && (
          <p className="notice">
            {t('ticket.checkedIn', {
              when: formatInZone(ticket.checkedInAt, ticket.event.timezone, intlLocale),
            })}
          </p>
        )}
        {usable && <p className="muted small">{t('ticket.show')}</p>}
        {usable && <WalletButtons ticketId={ticket.id} />}
        <dl className="ticket-meta">
          <dt>{t('ticket.holder')}</dt>
          <dd>{ticket.holderName}</dd>
          {!ticket.transferred && (
            <>
              <dt>{t('ticket.order')}</dt>
              <dd>
                <Link to={`/orders/${ticket.orderId}`}>{ticket.orderReference}</Link>
              </dd>
            </>
          )}
        </dl>
      </article>
      {usable && Date.parse(ticket.event.startsAt) > openedAt && <TransferTicket ticket={ticket} />}
    </>
  );
}
