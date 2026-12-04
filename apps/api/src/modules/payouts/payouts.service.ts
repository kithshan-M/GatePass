import { Types } from 'mongoose';
import { AppError, ConflictError, NotFoundError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { NET_AMOUNT, OrderModel, REFUNDED_AMOUNT } from '../orders/order.model.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import type { PaymentProvider } from '../payments/provider.js';
import type { PayoutAccountStatus } from '../payments/payouts.js';
import { SimulatedPayoutAccounts } from '../payments/simulated.js';
import type { LedgerService } from './ledger.service.js';

type StoredPayouts = PayoutAccountStatus & {
  provider: 'stripe' | 'simulated';
  accountId: string;
  country: string;
  checkedAt: Date | null;
};

/**
 * Connecting an organization's payout account and reporting on it.
 *
 * `required` is true whenever real money moves (Stripe): paid events can't be
 * published or sold until the organization can receive transfers. With
 * simulated payments it's optional, so local data keeps working, but the whole
 * flow can still be tried.
 *
 * Two modes, by provider:
 * - 'connect' (Stripe Connect, simulated): each organization connects its own
 *   payout account, and the provider sends it each order's share.
 * - 'ledger' (PayHere): GatePass receives every payment and owes each
 *   organization its share, paid by bank transfer (see LedgerService).
 */
export class PayoutsService {
  constructor(
    private readonly deps: {
      provider: PaymentProvider;
      /** Public web app address, for Stripe's return links. */
      appUrl: string;
      /** The platform's cut of each paid order, in basis points. */
      feeBps: number;
      required: boolean;
      logger: Logger;
      /** Needed when the provider collects for organizers (ledger mode). */
      ledger?: LedgerService;
    },
  ) {}

  get mode(): 'connect' | 'ledger' {
    return this.deps.provider.collectsForOrganizers ? 'ledger' : 'connect';
  }

  get ledger(): LedgerService {
    if (!this.deps.ledger) throw new Error('Ledger payouts are not configured');
    return this.deps.ledger;
  }

  /** Connect-mode changes (onboarding, dashboards) make no sense in ledger mode. */
  private connectOnly() {
    if (this.mode === 'ledger') {
      throw new AppError(
        409,
        'PAYOUTS_BY_BANK_TRANSFER',
        'GatePass pays you by bank transfer: add your bank details instead.',
      );
    }
    return this.deps.provider.name as 'stripe' | 'simulated';
  }

  get required() {
    return this.deps.required;
  }

  get feeBps() {
    return this.deps.feeBps;
  }

  get providerName() {
    return this.deps.provider.name;
  }

  /** The organization's account, if it was made with the provider in use now. */
  private async account(orgId: string): Promise<StoredPayouts | null> {
    const org = await OrganizationModel.findById(orgId).select({ payouts: 1 }).lean();
    if (!org) throw new NotFoundError('Organization not found');
    const payouts = org.payouts as StoredPayouts | null | undefined;
    // An account from another provider (e.g. simulated, before Stripe keys
    // were added) can't receive real money: treat it as not set up.
    return payouts && payouts.provider === this.deps.provider.name ? payouts : null;
  }

  /** The account that should receive an order's money, when it can. */
  async destination(orgId: string): Promise<string | null> {
    if (this.mode === 'ledger') return null; // GatePass keeps it and pays out later
    const account = await this.account(orgId);
    return account?.transfersActive ? account.accountId : null;
  }

  /** Why this organization can't take payments yet, or null when it can (or doesn't have to). */
  async notReadyReason(orgId: string, currency?: string): Promise<string | null> {
    const { currencies } = this.deps.provider;
    if (currency && currencies && !currencies.includes(currency)) {
      return `Payments in ${currency} aren't available. Use ${currencies.join(' or ')}.`;
    }
    if (!this.deps.required) return null;
    if (this.mode === 'ledger') {
      return (await this.ledger.bankAccount(orgId))
        ? null
        : 'Add your bank details (Organization → Payouts) so GatePass can pay you.';
    }
    if (await this.destination(orgId)) return null;
    return 'Set up payouts (Organization → Payouts) so ticket money can reach you.';
  }

  /** Re-reads the account from the provider and stores what it says. */
  async refresh(orgId: string): Promise<StoredPayouts | null> {
    const account = await this.account(orgId);
    if (!account) return null;
    const status = await this.deps.provider.payouts.getAccount(account.accountId);
    const updated = { ...account, ...status, checkedAt: new Date() };
    await OrganizationModel.updateOne(
      { _id: orgId, 'payouts.accountId': account.accountId },
      { $set: { payouts: updated } },
    );
    return updated;
  }

  /** Everything the payouts page shows. */
  async overview(orgId: string) {
    if (this.mode === 'ledger') {
      const [bankAccount, balances, payouts, earnings] = await Promise.all([
        this.ledger.bankAccount(orgId),
        this.ledger.balances(orgId),
        this.ledger.history(orgId),
        this.earnings(orgId),
      ]);
      return {
        mode: 'ledger' as const,
        provider: this.deps.provider.name,
        required: this.deps.required,
        feeBps: this.deps.feeBps,
        payoutDelayDays: this.ledger.payoutDelayDays,
        bankAccount,
        balances,
        payouts,
        earnings,
      };
    }
    let account: StoredPayouts | null;
    try {
      account = await this.refresh(orgId);
    } catch (err) {
      // Show what we last knew rather than failing the page.
      this.deps.logger.warn({ err, orgId }, 'Could not refresh payout account');
      account = await this.account(orgId);
    }

    let balance = null;
    let recentPayouts: Awaited<ReturnType<PaymentProvider['payouts']['recentPayouts']>> = [];
    if (account?.detailsSubmitted) {
      const { payouts } = this.deps.provider;
      [balance, recentPayouts] = await Promise.all([
        payouts.balance(account.accountId).catch(() => null),
        payouts.recentPayouts(account.accountId).catch(() => []),
      ]);
    }

    return {
      mode: 'connect' as const,
      provider: this.deps.provider.name,
      required: this.deps.required,
      feeBps: this.deps.feeBps,
      account: account && {
        country: account.country,
        transfersActive: account.transfersActive,
        payoutsEnabled: account.payoutsEnabled,
        detailsSubmitted: account.detailsSubmitted,
        requirementsDue: account.requirementsDue,
        disabledReason: account.disabledReason,
        checkedAt: account.checkedAt,
      },
      balance,
      recentPayouts,
      earnings: await this.earnings(orgId),
    };
  }

  /**
   * Starts (or continues) onboarding: creates the account on first use, then
   * returns a one-time link to the provider's onboarding form.
   */
  async onboardingLink(orgId: string, input: { country: string; email: string }) {
    const providerName = this.connectOnly();
    const { provider } = this.deps;
    let account = await this.account(orgId);
    if (!account) {
      const org = await OrganizationModel.findById(orgId).lean();
      if (!org) throw new NotFoundError('Organization not found');
      const { accountId } = await provider.payouts.createAccount({
        orgId,
        orgName: org.name,
        country: input.country,
        email: input.email,
        // Two clicks at once get the same account from the provider.
        idempotencyKey: `payout-account-${orgId}-${provider.name}`,
      });
      const fresh: StoredPayouts = {
        provider: providerName,
        accountId,
        country: input.country,
        transfersActive: false,
        payoutsEnabled: false,
        detailsSubmitted: false,
        requirementsDue: [],
        disabledReason: null,
        checkedAt: null,
      };
      // Only if no account was saved meanwhile (or the saved one is from another provider).
      await OrganizationModel.updateOne(
        {
          _id: orgId,
          $or: [{ payouts: null }, { 'payouts.provider': { $ne: providerName } }],
        },
        { $set: { payouts: fresh } },
      );
      account = await this.account(orgId);
      if (!account) throw new ConflictError('The payout account changed meanwhile. Try again.');
    }
    const page = `${this.deps.appUrl.replace(/\/+$/, '')}/orgs/${orgId}/payouts`;
    return provider.payouts.onboardingLink(account.accountId, {
      returnUrl: `${page}?onboarding=return`,
      refreshUrl: `${page}?onboarding=refresh`,
    });
  }

  async dashboardLink(orgId: string): Promise<string> {
    this.connectOnly();
    const account = await this.account(orgId);
    const url = account && (await this.deps.provider.payouts.dashboardLink(account.accountId));
    if (!url) {
      throw new AppError(
        409,
        'PAYOUTS_NOT_SET_UP',
        this.deps.provider.name === 'simulated'
          ? 'Simulated payouts have no dashboard: no real money moves.'
          : 'Finish setting up payouts first.',
      );
    }
    return url;
  }

  /** Simulated payments only: completes (or abandons) the simulated onboarding form. */
  async simulateOnboarding(orgId: string, outcome: 'complete' | 'incomplete') {
    const { payouts } = this.deps.provider;
    if (!(payouts instanceof SimulatedPayoutAccounts)) {
      throw new NotFoundError('Simulated onboarding is only available with simulated payments');
    }
    const account = await this.account(orgId);
    if (!account) throw new AppError(409, 'PAYOUTS_NOT_SET_UP', 'Start setting up payouts first.');
    await payouts.simulateOnboarding(account.accountId, outcome);
    return this.refresh(orgId);
  }

  /** A provider told us an account changed (Connect webhook). */
  async accountUpdated(accountId: string): Promise<void> {
    const org = await OrganizationModel.findOne({ 'payouts.accountId': accountId })
      .select({ _id: 1 })
      .lean();
    if (!org) {
      this.deps.logger.warn({ accountId }, 'Account update for an unknown payout account');
      return;
    }
    await this.refresh(org._id.toString());
  }

  /**
   * Money per currency, from GatePass's own orders: what buyers paid, what was
   * refunded, the platform's fees, and what that leaves the organizer.
   */
  async earnings(orgId: string) {
    const rows = await OrderModel.aggregate<{
      _id: string;
      orders: number;
      gross: number;
      refunded: number;
      fees: number;
      withoutPayout: number;
    }>([
      {
        $match: {
          orgId: new Types.ObjectId(orgId),
          status: { $in: ['paid', 'refunded'] },
          total: { $gt: 0 },
        },
      },
      {
        $group: {
          _id: '$currency',
          orders: { $sum: 1 },
          gross: { $sum: '$total' },
          refunded: { $sum: REFUNDED_AMOUNT },
          // Refunds return the platform fee in proportion, so a fee is kept on
          // what wasn't refunded.
          fees: {
            $sum: {
              $floor: {
                $multiply: [
                  { $ifNull: ['$payment.platformFee', 0] },
                  { $divide: [NET_AMOUNT, '$total'] },
                ],
              },
            },
          },
          // Paid before payouts were set up: the platform holds this money.
          withoutPayout: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ['$status', 'paid'] }, { $not: ['$payment.destination'] }] },
                NET_AMOUNT,
                0,
              ],
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);
    return rows.map((r) => ({
      currency: r._id,
      orders: r.orders,
      gross: r.gross,
      refunded: r.refunded,
      fees: r.fees,
      net: r.gross - r.refunded - r.fees,
      withoutPayout: r.withoutPayout,
    }));
  }
}
