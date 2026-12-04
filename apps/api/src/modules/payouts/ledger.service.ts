import { Types } from 'mongoose';
import { AppError, NotFoundError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { SecretBox } from '../../lib/secretBox.js';
import { NET_AMOUNT, OrderModel } from '../orders/order.model.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import { OrgPayoutModel } from './orgPayout.model.js';

const DAY = 86_400_000;
const ALL = { crossTenant: true } as const;

export interface BankAccountInput {
  bankName: string;
  branch: string;
  accountName: string;
  accountNumber: string;
}

/** Bank details as organizers see them: the account number masked. */
export interface MaskedBankAccount {
  bankName: string;
  branch: string;
  accountName: string;
  last4: string;
  updatedAt: Date;
}

export interface Balance {
  currency: string;
  /** Owed for events that started more than the payout delay ago, minus payouts made. */
  available: number;
  /** Owed for events still to come (or too recent): refunds may still come out of it. */
  pending: number;
  /** Paid out to the organizer's bank so far. */
  paidOut: number;
}

/**
 * The organizer's share of one order: what the buyer paid, less refunds and
 * the platform's fee on what wasn't refunded (the same rule as
 * PayoutsService.earnings). Orders charged back by the payer's bank are left
 * out: that money is gone.
 */
const ORGANIZER_SHARE = {
  $subtract: [
    NET_AMOUNT,
    {
      $floor: {
        $multiply: [{ $ifNull: ['$payment.platformFee', 0] }, { $divide: [NET_AMOUNT, '$total'] }],
      },
    },
  ],
};

/**
 * When GatePass collects payments itself (PayHere), it owes each organizer
 * their share and pays it by bank transfer. This is that ledger:
 *
 * - balance per currency = shares of paid orders − payouts recorded;
 * - money from an event becomes payable PAYOUT_DELAY_DAYS after it starts,
 *   so refunds before then still come out of money GatePass holds;
 * - bank details are stored encrypted; organizers see only the last digits,
 *   platform admins (who make the transfers) see them in full;
 * - a payout can't exceed what is available.
 */
export class LedgerService {
  constructor(private readonly deps: { box: SecretBox; payoutDelayDays: number; logger: Logger }) {}

  get payoutDelayDays() {
    return this.deps.payoutDelayDays;
  }

  // --- Bank details ----------------------------------------------------------------

  async bankAccount(orgId: string): Promise<MaskedBankAccount | null> {
    const org = await OrganizationModel.findById(orgId).select({ bankAccount: 1 }).lean();
    if (!org) throw new NotFoundError('Organization not found');
    return org.bankAccount ? mask(org.bankAccount) : null;
  }

  async setBankAccount(orgId: string, userId: string, input: BankAccountInput) {
    const digits = input.accountNumber.replace(/[\s-]/g, '');
    if (!/^\d{6,20}$/.test(digits)) {
      throw validationFailed([
        { path: 'accountNumber', message: 'use the 6–20 digits of the account number' },
      ]);
    }
    const bankAccount = {
      bankName: input.bankName,
      branch: input.branch,
      accountName: input.accountName,
      accountNumberSealed: this.deps.box.seal(digits),
      last4: digits.slice(-4),
      updatedAt: new Date(),
      updatedBy: new Types.ObjectId(userId),
    };
    const before = await OrganizationModel.findByIdAndUpdate(
      orgId,
      { $set: { bankAccount } },
      { returnDocument: 'before' },
    )
      .select({ bankAccount: 1 })
      .lean();
    if (!before) throw new NotFoundError('Organization not found');
    return {
      account: mask(bankAccount),
      previousLast4: before.bankAccount?.last4 ?? null,
    };
  }

  // --- Balances --------------------------------------------------------------------

  /** Shares owed per organization and currency, split into payable now and later. */
  private async owed(orgId?: string) {
    const cutoff = new Date(Date.now() - this.deps.payoutDelayDays * DAY);
    return OrderModel.aggregate<{
      _id: { orgId: Types.ObjectId; currency: string };
      payable: number;
      later: number;
    }>([
      {
        $match: {
          ...(orgId && { orgId: new Types.ObjectId(orgId) }),
          status: { $in: ['paid', 'refunded'] },
          total: { $gt: 0 },
          'payment.chargedBackAt': { $exists: false },
        },
      },
      { $addFields: { share: ORGANIZER_SHARE } },
      {
        $group: {
          _id: { orgId: '$orgId', currency: '$currency' },
          payable: { $sum: { $cond: [{ $lte: ['$event.startsAt', cutoff] }, '$share', 0] } },
          later: { $sum: { $cond: [{ $gt: ['$event.startsAt', cutoff] }, '$share', 0] } },
        },
      },
    ]).option(ALL);
  }

  private async paid(orgId?: string) {
    return OrgPayoutModel.aggregate<{
      _id: { orgId: Types.ObjectId; currency: string };
      total: number;
    }>([
      { $match: orgId ? { orgId: new Types.ObjectId(orgId) } : {} },
      {
        $group: { _id: { orgId: '$orgId', currency: '$currency' }, total: { $sum: '$amount' } },
      },
    ]).option(ALL);
  }

  /** Balances per organization id, then per currency. */
  private async balancesByOrg(orgId?: string): Promise<Map<string, Balance[]>> {
    const [owed, paid] = await Promise.all([this.owed(orgId), this.paid(orgId)]);
    const rows = new Map<string, Balance>();
    const row = (org: Types.ObjectId, currency: string) => {
      const key = `${org.toString()}|${currency}`;
      let balance = rows.get(key);
      if (!balance) {
        balance = { currency, available: 0, pending: 0, paidOut: 0 };
        rows.set(key, balance);
      }
      return balance;
    };
    for (const o of owed) {
      const b = row(o._id.orgId, o._id.currency);
      b.available += o.payable;
      b.pending += o.later;
    }
    for (const p of paid) {
      const b = row(p._id.orgId, p._id.currency);
      b.paidOut += p.total;
      b.available -= p.total;
    }
    const byOrg = new Map<string, Balance[]>();
    for (const [key, balance] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
      const org = key.split('|')[0]!;
      byOrg.set(org, [...(byOrg.get(org) ?? []), balance]);
    }
    return byOrg;
  }

  async balances(orgId: string): Promise<Balance[]> {
    return (await this.balancesByOrg(orgId)).get(orgId) ?? [];
  }

  async history(orgId: string, limit = 50) {
    const rows = await OrgPayoutModel.find({ orgId })
      .sort({ paidAt: -1, _id: -1 })
      .limit(limit)
      .lean();
    return rows.map((p) => ({
      id: p._id.toString(),
      currency: p.currency,
      amount: p.amount,
      reference: p.reference,
      paidAt: p.paidAt,
      note: p.note,
    }));
  }

  // --- Platform admins -------------------------------------------------------------

  /** Every organization owed money or with bank details, for the admins who pay them. */
  async adminOverview() {
    const byOrg = await this.balancesByOrg();
    const withBank = await OrganizationModel.find({ bankAccount: { $ne: null } })
      .select({ _id: 1 })
      .lean();
    const ids = new Set([...byOrg.keys(), ...withBank.map((o) => o._id.toString())]);
    const orgs = await OrganizationModel.find({ _id: { $in: [...ids] } })
      .select({ name: 1, slug: 1, bankAccount: 1 })
      .lean();
    return orgs
      .map((org) => {
        const bank = org.bankAccount;
        return {
          org: { id: org._id.toString(), name: org.name, slug: org.slug },
          bankAccount: bank
            ? {
                bankName: bank.bankName,
                branch: bank.branch,
                accountName: bank.accountName,
                accountNumber: this.deps.box.open(bank.accountNumberSealed),
                updatedAt: bank.updatedAt,
              }
            : null,
          balances: byOrg.get(org._id.toString()) ?? [],
        };
      })
      .sort(
        (a, b) =>
          Math.max(0, ...b.balances.map((x) => x.available)) -
            Math.max(0, ...a.balances.map((x) => x.available)) ||
          a.org.name.localeCompare(b.org.name),
      );
  }

  /**
   * Records a bank transfer already made. Refused above the available
   * balance. Two admins recording at once could each pass the check, so it is
   * checked again after saving and the later record undone if it overdraws.
   */
  async recordPayout(
    orgId: string,
    adminId: string,
    input: { currency: string; amount: number; reference: string; paidAt?: Date; note?: string },
  ) {
    const org = await OrganizationModel.findById(orgId).select({ bankAccount: 1 }).lean();
    if (!org) throw new NotFoundError('Organization not found');
    if (!org.bankAccount) {
      throw new AppError(409, 'NO_BANK_ACCOUNT', 'This organization has no bank details yet.');
    }
    const available = () =>
      this.balances(orgId).then(
        (b) => b.find((x) => x.currency === input.currency)?.available ?? 0,
      );
    const tooMuch = (left: number) =>
      validationFailed(
        [{ path: 'amount', message: `is more than the ${left} available` }],
        'That is more than this organization is owed right now',
      );
    const before = await available();
    if (input.amount > before) throw tooMuch(before);

    const payout = await OrgPayoutModel.create({
      orgId,
      currency: input.currency,
      amount: input.amount,
      reference: input.reference,
      paidAt: input.paidAt ?? new Date(),
      note: input.note ?? null,
      recordedBy: adminId,
    });
    if ((await available()) < 0) {
      await OrgPayoutModel.deleteOne({ orgId, _id: payout._id });
      throw tooMuch(before);
    }
    this.deps.logger.info(
      { orgId, amount: input.amount, currency: input.currency, reference: input.reference },
      'Payout recorded',
    );
    return {
      id: payout._id.toString(),
      currency: payout.currency,
      amount: payout.amount,
      reference: payout.reference,
      paidAt: payout.paidAt,
      note: payout.note,
    };
  }
}

function mask(bank: {
  bankName: string;
  branch: string;
  accountName: string;
  last4: string;
  updatedAt: Date;
}): MaskedBankAccount {
  return {
    bankName: bank.bankName,
    branch: bank.branch,
    accountName: bank.accountName,
    last4: bank.last4,
    updatedAt: bank.updatedAt,
  };
}
