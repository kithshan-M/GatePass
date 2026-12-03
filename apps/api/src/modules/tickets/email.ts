import QRCode from 'qrcode';
import type { Mail } from '../../lib/mailer.js';
import { seatLabel, type Ticket } from './ticket.model.js';

/** Event titles, names and venues come from users: always escape them in HTML. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatWhen(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(date);
}

export interface TicketForEmail extends Pick<
  Ticket,
  'code' | 'kind' | 'section' | 'row' | 'number' | 'tierName'
> {
  id: string;
  qr: string;
}

/**
 * One email per order with a QR image per ticket. Images are inline
 * attachments (cid:), which mail clients display far more reliably than
 * data: URLs or SVG.
 */
export async function renderTicketsEmail(input: {
  to: string;
  holderName: string;
  orderReference: string;
  event: Ticket['event'];
  tickets: TicketForEmail[];
  ticketsUrl: string;
}): Promise<Mail> {
  const { event, tickets } = input;
  const when = formatWhen(event.startsAt, event.timezone);
  const count = `${tickets.length} ${tickets.length === 1 ? 'ticket' : 'tickets'}`;

  const attachments = await Promise.all(
    tickets.map(async (t) => ({
      filename: `ticket-${t.code}.png`,
      contentType: 'image/png',
      cid: `qr-${t.id}@gatepass`,
      content: await QRCode.toBuffer(t.qr, {
        type: 'png',
        width: 260,
        margin: 1,
        errorCorrectionLevel: 'M',
      }),
    })),
  );

  const ticketBlocks = tickets
    .map(
      (t) => `
      <tr><td style="padding:16px 0;border-top:1px solid #e5e7eb;text-align:center">
        <img src="cid:qr-${t.id}@gatepass" width="200" height="200" alt="QR code for ticket ${escapeHtml(t.code)}" style="display:block;margin:0 auto">
        <p style="margin:8px 0 0;font-size:16px;font-weight:600">${escapeHtml(seatLabel(t))}</p>
        <p style="margin:4px 0 0;color:#6b7280;font-size:14px">${t.tierName ? `${escapeHtml(t.tierName)} · ` : ''}${escapeHtml(t.code)}</p>
      </td></tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#f7f7f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#111827">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:8px;padding:24px">
      <tr><td>
        <p style="margin:0;color:#4f46e5;font-weight:700">GatePass</p>
        <h1 style="margin:12px 0 4px;font-size:22px">Your ${count} for ${escapeHtml(event.title)}</h1>
        <p style="margin:0;color:#374151">Hi ${escapeHtml(input.holderName)}, you're all set.</p>
        <p style="margin:16px 0 0"><strong>${escapeHtml(when)}</strong><br>${escapeHtml(event.venue)}</p>
        <p style="margin:8px 0 0;color:#6b7280;font-size:14px">Order ${escapeHtml(input.orderReference)}</p>
      </td></tr>
      ${ticketBlocks}
      <tr><td style="padding-top:16px;border-top:1px solid #e5e7eb">
        <p style="margin:0;font-size:14px;color:#374151">Show a ticket's QR code at the entrance. Each code admits one person, once.</p>
        <p style="margin:16px 0 0"><a href="${escapeHtml(input.ticketsUrl)}" style="color:#4f46e5">View your tickets online</a></p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  const text = [
    `Your ${count} for ${event.title}`,
    '',
    when,
    event.venue,
    `Order ${input.orderReference}`,
    '',
    ...tickets.map((t) => `- ${seatLabel(t)}${t.tierName ? ` (${t.tierName})` : ''}: ${t.code}`),
    '',
    "Show a ticket's QR code at the entrance. Each code admits one person, once.",
    `View your tickets: ${input.ticketsUrl}`,
  ].join('\n');

  return {
    to: input.to,
    subject: `Your tickets for ${event.title}`,
    html,
    text,
    attachments,
  };
}

/** 500050 in LKR → "LKR 5,000.50"; amounts are in the currency's minor unit. */
export function formatAmount(minor: number, currency: string): string {
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(
    minor / 10 ** digits,
  );
}

/** Tells the buyer their order was refunded and their tickets no longer admit. */
export function renderRefundEmail(input: {
  to: string;
  holderName: string;
  orderReference: string;
  eventTitle: string;
  amount: number;
  currency: string;
  reason: string;
  ordersUrl: string;
  /** Set for a partial refund: how many of the order's tickets it covers. */
  ticketsRefunded?: number;
}): Mail {
  const partial = input.ticketsRefunded !== undefined;
  const which = partial
    ? `${input.ticketsRefunded} ${input.ticketsRefunded === 1 ? 'ticket' : 'tickets'} from your order`
    : 'Your order';
  const admitLine = partial
    ? `The refunded ${input.ticketsRefunded === 1 ? 'ticket no longer admits' : 'tickets no longer admit'} entry. Your other tickets still work.`
    : 'The tickets from this order no longer admit entry.';
  const amount = input.amount > 0 ? formatAmount(input.amount, input.currency) : null;
  const refundLine = amount
    ? `We've refunded ${amount} to your original payment method. Depending on your bank, it can take 5–10 business days to appear.`
    : 'Your order was free, so there is nothing to pay back.';

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#f7f7f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#111827">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:8px;padding:24px">
      <tr><td>
        <p style="margin:0;color:#4f46e5;font-weight:700">GatePass</p>
        <h1 style="margin:12px 0 4px;font-size:22px">${escapeHtml(which)} for ${escapeHtml(input.eventTitle)} ${partial ? (input.ticketsRefunded === 1 ? 'was' : 'were') : 'was'} refunded</h1>
        <p style="margin:0;color:#374151">Hi ${escapeHtml(input.holderName)},</p>
        <p style="margin:16px 0 0">${escapeHtml(refundLine)}</p>
        <p style="margin:16px 0 0"><strong>Reason:</strong> ${escapeHtml(input.reason)}</p>
        <p style="margin:16px 0 0;color:#374151">${escapeHtml(admitLine)}</p>
        <p style="margin:8px 0 0;color:#6b7280;font-size:14px">Order ${escapeHtml(input.orderReference)}</p>
        <p style="margin:16px 0 0"><a href="${escapeHtml(input.ordersUrl)}" style="color:#4f46e5">See your orders</a></p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  const text = [
    `${which} for ${input.eventTitle} ${partial && input.ticketsRefunded !== 1 ? 'were' : 'was'} refunded`,
    '',
    `Hi ${input.holderName},`,
    '',
    refundLine,
    '',
    `Reason: ${input.reason}`,
    '',
    admitLine,
    `Order ${input.orderReference}`,
    '',
    `See your orders: ${input.ordersUrl}`,
  ].join('\n');

  return {
    to: input.to,
    subject: partial ? `Partial refund for ${input.eventTitle}` : `Refund for ${input.eventTitle}`,
    html,
    text,
  };
}
