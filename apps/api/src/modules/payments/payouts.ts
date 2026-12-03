/**
 * Organizer payout accounts (Stripe Connect Express, or simulated). Each
 * organization connects one account; paid orders send the organizer's share
 * to it, and refunds pull it back.
 */
export interface PayoutAccounts {
  /** Creates the organizer's account. Retrying with the same key returns the same account. */
  createAccount(input: {
    orgId: string;
    orgName: string;
    /** Two-letter country of the organizer's business and bank account. */
    country: string;
    email: string;
    idempotencyKey: string;
  }): Promise<{ accountId: string }>;

  /** A one-time page where the organizer provides identity and bank details. */
  onboardingLink(
    accountId: string,
    urls: { returnUrl: string; refreshUrl: string },
  ): Promise<string>;

  getAccount(accountId: string): Promise<PayoutAccountStatus>;

  /** A one-time link to the organizer's own dashboard (balances, payouts, tax forms). */
  dashboardLink(accountId: string): Promise<string | null>;

  /** Money in the organizer's account, per currency. Null when not applicable (simulated). */
  balance(accountId: string): Promise<{ available: Money[]; pending: Money[] } | null>;

  /** The most recent payouts to the organizer's bank. */
  recentPayouts(accountId: string): Promise<Payout[]>;

  /**
   * Verifies a Connect webhook and returns the account it concerns, for
   * account updates. Null for events we ignore; throws on a bad signature.
   */
  parseAccountWebhook?(
    rawBody: Buffer,
    signature: string | undefined,
  ): { accountId: string } | null;
}

export interface PayoutAccountStatus {
  /** The account can receive the organizer's share of payments. Selling needs this. */
  transfersActive: boolean;
  /** Money can be paid out to the organizer's bank. */
  payoutsEnabled: boolean;
  /** The organizer finished the onboarding form (Stripe may still be reviewing it). */
  detailsSubmitted: boolean;
  /** What Stripe still needs, e.g. "external_account" or "individual.verification.document". */
  requirementsDue: string[];
  /** Why the account is restricted, when it is. */
  disabledReason: string | null;
}

export interface Money {
  /** Minor units (cents). */
  amount: number;
  /** Upper-case ISO code. */
  currency: string;
}

export interface Payout extends Money {
  id: string;
  status: string;
  /** When the money reaches (or reached) the bank. */
  arrivalDate: Date;
}

/** The platform's cut of an order: basis points of the total, rounded down. */
export function platformFee(total: number, feeBps: number): number {
  return Math.floor((total * feeBps) / 10_000);
}
