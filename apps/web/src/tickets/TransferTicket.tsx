import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../api/client';
import type { Ticket, TicketTransfer } from '../api/types';
import { Field } from '../components/Field';
import { useFormError } from '../components/useFormError';
import { formatInZone } from '../lib/time';

/**
 * Give a ticket to someone: they get an email with a link, and claim it with
 * an account using that address. Until then it stays yours and can be taken
 * back. Once claimed, your copy of the QR code stops working.
 */
export function TransferTicket({ ticket }: { ticket: Ticket }) {
  const [transfer, setTransfer] = useState<TicketTransfer | null | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const formError = useFormError();

  useEffect(() => {
    let cancelled = false;
    api<{ transfer: TicketTransfer | null }>(`/tickets/${ticket.id}/transfer`).then(
      (res) => !cancelled && setTransfer(res.transfer),
      () => !cancelled && setTransfer(null),
    );
    return () => {
      cancelled = true;
    };
  }, [ticket.id]);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    formError.clear();
    try {
      const res = await api<{ transfer: TicketTransfer }>(`/tickets/${ticket.id}/transfer`, {
        method: 'POST',
        body: { email },
      });
      setTransfer(res.transfer);
      setEmail('');
    } catch (err) {
      formError.setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true);
    setNotice(null);
    try {
      await api(`/tickets/${ticket.id}/transfer`, { method: 'DELETE' });
      setTransfer(null);
      setNotice('Transfer cancelled. The ticket is still yours.');
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : 'Could not cancel the transfer.');
    } finally {
      setBusy(false);
    }
  }

  if (transfer === undefined) return null;

  return (
    <section className="card narrow transfer-card" aria-labelledby="transfer-heading">
      <h2 id="transfer-heading">Give this ticket to someone</h2>
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
      {transfer ? (
        <>
          <p role="status">
            On its way to <strong>{transfer.toEmail}</strong>. It stays yours until they claim it
            (link valid until {formatInZone(transfer.expiresAt, ticket.event.timezone)}).
          </p>
          <button type="button" className="button button--ghost" disabled={busy} onClick={cancel}>
            {busy ? 'Cancelling…' : 'Cancel transfer'}
          </button>
        </>
      ) : (
        <form onSubmit={send} noValidate>
          <p className="muted small">
            They&apos;ll get an email to claim it. Once they do, this QR code stops working and they
            get a new one.
          </p>
          {formError.message && (
            <p className="alert" role="alert">
              {formError.message}
            </p>
          )}
          <Field
            label="Their email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={formError.field('email')}
          />
          <button type="submit" className="button" disabled={busy || !email.trim()}>
            {busy ? 'Sending…' : 'Send ticket'}
          </button>
        </form>
      )}
    </section>
  );
}
