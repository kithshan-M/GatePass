import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError, BadRequestError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { PaymentProvider } from '../payments/provider.js';
import { WebhookSignatureError } from '../payments/provider.js';
import { requireOrgRole } from '../../middleware/requireOrgRole.js';
import { UserModel } from '../users/user.model.js';
import type { PayoutsService } from './payouts.service.js';
import { singleLine } from '../../lib/validation.js';
import type { AccountJobs } from '../account/account.service.js';
import { auditContext, type AuditLog } from '../audit/audit.service.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import { bankAccountChangedMail, ownerEmails } from './payout.emails.js';

/**
 * Countries where Stripe Connect Express accounts can receive payouts.
 * Simulated payments accept any country, so the flow can be tried anywhere.
 */
export const STRIPE_PAYOUT_COUNTRIES = [
  'AE',
  'AT',
  'AU',
  'BE',
  'BG',
  'BR',
  'CA',
  'CH',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'ES',
  'FI',
  'FR',
  'GB',
  'GI',
  'GR',
  'HK',
  'HR',
  'HU',
  'IE',
  'IT',
  'JP',
  'LI',
  'LT',
  'LU',
  'LV',
  'MT',
  'MX',
  'MY',
  'NL',
  'NO',
  'NZ',
  'PL',
  'PT',
  'RO',
  'SE',
  'SG',
  'SI',
  'SK',
  'TH',
  'US',
] as const;

const onboardingBody = z.object({
  country: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/, 'must be a two-letter country code'),
});
const simulateBody = z.object({ outcome: z.enum(['complete', 'incomplete']) });
const bankAccountBody = z.object({
  bankName: singleLine(2, 100),
  branch: singleLine(2, 100),
  accountName: singleLine(2, 100),
  accountNumber: z.string().trim().max(40),
});

/**
 * Mounted inside the orgs router (after authentication):
 *   GET  /:orgId/payouts                          status, balance, recent payouts, earnings (admin+)
 *   POST /:orgId/payouts/onboarding               owner: start or continue setup; returns { url }
 *   POST /:orgId/payouts/dashboard                owner: one-time link to the Stripe dashboard
 *   POST /:orgId/payouts/simulated-onboarding     owner, simulated payments only
 *   PUT  /:orgId/payouts/bank-account             owner, when GatePass collects payments (PayHere):
 *                                                 where to send the money; every owner is emailed
 *
 * Owners only for changes: where the money goes is the most sensitive
 * setting an organization has.
 */
export function payoutsRouter(
  payouts: PayoutsService,
  deps: { audit: AuditLog; mail: AccountJobs; logger: Logger },
) {
  const router = Router();
  const admin = requireOrgRole('admin');
  const owner = requireOrgRole('owner');

  router.get('/:orgId/payouts', admin, async (req, res) => {
    res.json(await payouts.overview(req.tenant!.orgId));
  });

  router.post('/:orgId/payouts/onboarding', owner, async (req, res) => {
    const { country } = onboardingBody.parse(req.body);
    if (
      payouts.providerName === 'stripe' &&
      !(STRIPE_PAYOUT_COUNTRIES as readonly string[]).includes(country)
    ) {
      throw validationFailed([
        { path: 'country', message: "Stripe can't pay out to bank accounts in this country" },
      ]);
    }
    const user = await UserModel.findById(req.auth!.userId).select({ email: 1 }).lean();
    const url = await payouts.onboardingLink(req.tenant!.orgId, {
      country,
      email: user!.email,
    });
    res.json({ url });
  });

  router.post('/:orgId/payouts/dashboard', owner, async (req, res) => {
    res.json({ url: await payouts.dashboardLink(req.tenant!.orgId) });
  });

  router.put('/:orgId/payouts/bank-account', owner, async (req, res) => {
    if (payouts.mode !== 'ledger') {
      throw new AppError(409, 'PAYOUTS_BY_PROVIDER', 'Payouts go through your payout account.');
    }
    const input = bankAccountBody.parse(req.body);
    const orgId = req.tenant!.orgId;
    const { account, previousLast4 } = await payouts.ledger.setBankAccount(
      orgId,
      req.auth!.userId,
      input,
    );
    await deps.audit.record({
      ...auditContext(req),
      action: 'payout.bank_account_changed',
      target: { type: 'org', id: orgId, label: `${account.bankName} ••••${account.last4}` },
      details: { last4: account.last4, previousLast4, bankName: account.bankName },
    });
    // A changed bank account is how money gets stolen: every owner hears about it.
    const [org, actor, owners] = await Promise.all([
      OrganizationModel.findById(orgId).select({ name: 1 }).lean(),
      UserModel.findById(req.auth!.userId).select({ name: 1 }).lean(),
      ownerEmails(orgId),
    ]);
    for (const owner of owners) {
      await deps.mail
        .sendAccountEmail(
          bankAccountChangedMail({
            to: owner.email,
            name: owner.name,
            orgName: org?.name ?? 'your organization',
            changedBy: actor?.name ?? 'Someone',
            last4: account.last4,
            previousLast4,
          }),
        )
        .catch((err: unknown) =>
          deps.logger.error({ err, orgId }, 'Could not queue the bank-details notice'),
        );
    }
    res.json({ bankAccount: account });
  });

  router.post('/:orgId/payouts/simulated-onboarding', owner, async (req, res) => {
    const { outcome } = simulateBody.parse(req.body);
    await payouts.simulateOnboarding(req.tenant!.orgId, outcome);
    res.json(await payouts.overview(req.tenant!.orgId));
  });

  return router;
}

/**
 * POST /payments/connect-webhook: Stripe Connect events from organizers'
 * accounts. On account.updated the organization's payout status is re-read,
 * so a newly verified (or newly restricted) account takes effect at once.
 * Optional: without it, status refreshes when the payouts page is opened.
 */
export function connectWebhook(
  provider: PaymentProvider,
  payouts: PayoutsService,
  logger: Logger,
): RequestHandler[] {
  return [
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res) => {
      const parse = provider.payouts.parseAccountWebhook?.bind(provider.payouts);
      if (!parse) throw new AppError(404, 'NOT_FOUND', 'Connect webhooks are not enabled');
      if (!Buffer.isBuffer(req.body)) throw new BadRequestError('Expected a JSON body');
      let update;
      try {
        update = parse(req.body, req.get('stripe-signature'));
      } catch (err) {
        if (err instanceof WebhookSignatureError) {
          logger.warn({ reason: err.message }, 'Rejected Connect webhook');
          throw new BadRequestError(err.message);
        }
        throw err;
      }
      if (update) await payouts.accountUpdated(update.accountId);
      res.json({ received: true });
    },
  ];
}
