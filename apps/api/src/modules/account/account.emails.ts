import type { Mail } from '../../lib/mailer.js';
import { escapeHtml } from '../tickets/email.js';

/**
 * Account emails share one layout: a heading, a few lines of text, and
 * optionally one button. Every link is also printed as plain text, because
 * some mail clients strip or rewrite buttons.
 */
export function accountEmail(input: {
  to: string;
  subject: string;
  heading: string;
  greeting: string;
  lines: string[];
  action?: { label: string; url: string };
  footer: string;
}): Mail {
  const paragraphs = input.lines
    .map((line) => `<p style="margin:16px 0 0;color:#374151">${escapeHtml(line)}</p>`)
    .join('');
  const button = input.action
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:6px">${escapeHtml(input.action.label)}</a></p>
        <p style="margin:16px 0 0;color:#6b7280;font-size:13px;word-break:break-all">Or paste this link into your browser:<br>${escapeHtml(input.action.url)}</p>`
    : '';

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;background:#f7f7f8;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#111827">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:8px;padding:24px">
      <tr><td>
        <p style="margin:0;color:#4f46e5;font-weight:700">GatePass</p>
        <h1 style="margin:12px 0 4px;font-size:22px">${escapeHtml(input.heading)}</h1>
        <p style="margin:0;color:#374151">${escapeHtml(input.greeting)}</p>
        ${paragraphs}
        ${button}
        <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:13px">${escapeHtml(input.footer)}</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;

  const text = [
    input.heading,
    '',
    input.greeting,
    '',
    ...input.lines.flatMap((line) => [line, '']),
    ...(input.action ? [`${input.action.label}: ${input.action.url}`, ''] : []),
    input.footer,
  ].join('\n');

  return { to: input.to, subject: input.subject, html, text };
}

const NOT_YOU = "If this wasn't you, change your password straight away and contact us.";

export function verifyEmailMail(input: { to: string; name: string; url: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Confirm your email address',
    heading: 'Confirm your email address',
    greeting: `Hi ${input.name},`,
    lines: [
      'Thanks for signing up to GatePass. Confirm this is your email address so we can send you your tickets.',
      'The link works once and expires in 48 hours.',
    ],
    action: { label: 'Confirm my email', url: input.url },
    footer: "If you didn't create a GatePass account, you can ignore this email.",
  });
}

export function resetPasswordMail(input: { to: string; name: string; url: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Reset your GatePass password',
    heading: 'Reset your password',
    greeting: `Hi ${input.name},`,
    lines: [
      'Someone asked to reset the password for your GatePass account. Choose a new one with the button below.',
      'The link works once and expires in 1 hour. Resetting signs you out on every device.',
    ],
    action: { label: 'Choose a new password', url: input.url },
    footer:
      "If you didn't ask for this, ignore this email: your password stays the same and nobody can use this link without access to your inbox.",
  });
}

export function confirmNewEmailMail(input: {
  to: string;
  name: string;
  url: string;
  oldEmail: string;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Confirm your new email address',
    heading: 'Confirm your new email address',
    greeting: `Hi ${input.name},`,
    lines: [
      `You asked to change the email address on your GatePass account from ${input.oldEmail} to this one.`,
      'Confirm to make the switch. Until then, nothing changes. The link works once and expires in 24 hours.',
    ],
    action: { label: 'Confirm my new email', url: input.url },
    footer: "If you didn't ask for this, you can ignore this email.",
  });
}

export function emailChangeRequestedMail(input: {
  to: string;
  name: string;
  newEmail: string;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Email change requested on your GatePass account',
    heading: 'Email change requested',
    greeting: `Hi ${input.name},`,
    lines: [
      `Someone signed in to your GatePass account asked to change its email address to ${input.newEmail}.`,
      'Nothing changes until the new address is confirmed from its inbox.',
    ],
    footer: NOT_YOU,
  });
}

export function emailChangedMail(input: { to: string; name: string; newEmail: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Your GatePass email address was changed',
    heading: 'Your email address was changed',
    greeting: `Hi ${input.name},`,
    lines: [
      `Your GatePass account now uses ${input.newEmail}. Sign-ins, tickets and receipts go there from now on.`,
    ],
    footer: NOT_YOU,
  });
}

export function passwordChangedMail(input: {
  to: string;
  name: string;
  how: 'reset' | 'changed';
}): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Your GatePass password was changed',
    heading: 'Your password was changed',
    greeting: `Hi ${input.name},`,
    lines: [
      input.how === 'reset'
        ? 'Your GatePass password was just reset using a link sent to this address, and every device was signed out.'
        : 'Your GatePass password was just changed from your account settings, and your other devices were signed out.',
    ],
    footer: NOT_YOU,
  });
}

export function twoFactorEnabledMail(input: { to: string; name: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Two-step sign-in is on',
    heading: 'Two-step sign-in is on',
    greeting: `Hi ${input.name},`,
    lines: [
      'Signing in to GatePass now needs a code from your authenticator app as well as your password. Every other device was signed out.',
      'Keep your recovery codes somewhere safe: they are the way back in if you lose your phone.',
    ],
    footer: NOT_YOU,
  });
}

export function twoFactorDisabledMail(input: { to: string; name: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Two-step sign-in was turned off',
    heading: 'Two-step sign-in was turned off',
    greeting: `Hi ${input.name},`,
    lines: ['Signing in to GatePass now needs only your password.'],
    footer: NOT_YOU,
  });
}

export function recoveryCodeUsedMail(input: { to: string; name: string; left: number }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'A recovery code was used to sign in',
    heading: 'A recovery code was used',
    greeting: `Hi ${input.name},`,
    lines: [
      `Someone signed in to your GatePass account with one of your recovery codes. ${input.left === 1 ? '1 code is' : `${input.left} codes are`} left.`,
      input.left <= 3
        ? 'You are running low: make new codes from your account settings.'
        : 'Each code works only once.',
    ],
    footer: NOT_YOU,
  });
}

export function accountDeletedMail(input: { to: string; name: string }): Mail {
  return accountEmail({
    to: input.to,
    subject: 'Your GatePass account was deleted',
    heading: 'Your account was deleted',
    greeting: `Hi ${input.name},`,
    lines: [
      'Your GatePass account and your personal details have been deleted, and every device was signed out.',
      'Organizers keep the records of orders you paid for (amounts and dates, without your name or email), as tax and accounting rules require.',
    ],
    footer: 'If you did not ask for this, contact us straight away.',
  });
}
