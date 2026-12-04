import type { Mail } from '../../lib/mailer.js';
import { accountEmail } from '../account/account.emails.js';
import { MembershipModel } from '../orgs/membership.model.js';
import { UserModel } from '../users/user.model.js';

/** Every owner of the organization: money matters go to all of them. */
export async function ownerEmails(orgId: string): Promise<{ email: string; name: string }[]> {
  const owners = await MembershipModel.find({ orgId, role: 'owner' }).select({ userId: 1 }).lean();
  const users = await UserModel.find({
    _id: { $in: owners.map((o) => o.userId) },
    deletedAt: null,
  })
    .select({ email: 1, name: 1 })
    .lean();
  return users.map((u) => ({ email: u.email, name: u.name }));
}

export function bankAccountChangedMail(input: {
  to: string;
  name: string;
  orgName: string;
  changedBy: string;
  last4: string;
  previousLast4: string | null;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: `Bank details for ${input.orgName} were changed`,
    heading: 'Bank details changed',
    greeting: `Hi ${input.name},`,
    lines: [
      input.previousLast4
        ? `${input.changedBy} changed where GatePass pays ${input.orgName}: from the account ending ${input.previousLast4} to the account ending ${input.last4}.`
        : `${input.changedBy} added bank details for ${input.orgName}: GatePass will pay the account ending ${input.last4}.`,
      'Every owner of the organization gets this email.',
    ],
    footer:
      "If you don't recognise this change, check the organization's audit log and contact us straight away, before the next payout.",
  });
}

export function payoutRecordedMail(input: {
  to: string;
  name: string;
  orgName: string;
  amount: string;
  reference: string;
  last4: string;
}): Mail {
  return accountEmail({
    to: input.to,
    subject: `GatePass paid ${input.amount} to ${input.orgName}`,
    heading: 'A payout is on its way',
    greeting: `Hi ${input.name},`,
    lines: [
      `GatePass transferred ${input.amount} for ${input.orgName} to the account ending ${input.last4}.`,
      `Bank reference: ${input.reference}. Transfers usually arrive within 1–2 working days.`,
    ],
    footer: 'Your payouts page shows every payout and what is still owed to you.',
  });
}
