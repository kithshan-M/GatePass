import type { Mail } from '../../lib/mailer.js';
import { accountEmail } from '../account/account.emails.js';

export function transferInviteMail(input: {
  to: string;
  fromName: string;
  eventTitle: string;
  when: string;
  seat: string;
  url: string;
  expiresOn: string;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: `${input.fromName} sent you a ticket to ${input.eventTitle}`,
    heading: `A ticket for you: ${input.eventTitle}`,
    greeting: 'Hi,',
    lines: [
      `${input.fromName} is giving you a ticket to ${input.eventTitle} (${input.when}): ${input.seat}.`,
      `Claim it with a GatePass account using this email address. The link works until ${input.expiresOn}.`,
    ],
    action: { label: 'Claim my ticket', url: input.url },
    footer: "If you don't know the sender, you can ignore this email: the ticket stays with them.",
  });
}

export function transferClaimedMail(input: {
  to: string;
  name: string;
  recipientName: string;
  eventTitle: string;
  seat: string;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: `${input.recipientName} claimed your ticket to ${input.eventTitle}`,
    heading: 'Your ticket was transferred',
    greeting: `Hi ${input.name},`,
    lines: [
      `${input.recipientName} claimed your ticket to ${input.eventTitle} (${input.seat}). It's theirs now: your copy of the QR code no longer works.`,
    ],
    footer: "If you didn't send this ticket, change your password straight away and contact us.",
  });
}
