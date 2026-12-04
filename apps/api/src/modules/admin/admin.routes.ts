import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError, NotFoundError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { objectId, singleLine } from '../../lib/validation.js';
import { requirePlatformAdmin } from '../../middleware/requirePlatformAdmin.js';
import type { AccountJobs } from '../account/account.service.js';
import type { AuditLog } from '../audit/audit.service.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import { ownerEmails, payoutRecordedMail } from '../payouts/payout.emails.js';
import type { PayoutsService } from '../payouts/payouts.service.js';

const orgParams = z.object({ orgId: objectId });
const payoutBody = z.object({
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/),
  /** Minor units (cents). */
  amount: z.number().int().positive(),
  reference: singleLine(3, 100),
  paidAt: z.coerce.date().optional(),
  note: z.string().trim().max(500).optional(),
});

/** Major units with the currency, for the email: 123450 LKR → "LKR 1,234.50". */
const money = (minor: number, currency: string) =>
  `${currency} ${(minor / 100).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * GatePass's own staff (PLATFORM_ADMIN_EMAILS), mounted at /api/v1/admin:
 *   GET  /payouts                   every organization's balance and bank details
 *   POST /orgs/:orgId/payouts       record a bank transfer already made to them
 * Only when GatePass collects payments itself (PayHere); 404 otherwise.
 */
export function adminRouter(
  payouts: PayoutsService,
  authenticate: RequestHandler,
  deps: { adminEmails: readonly string[]; audit: AuditLog; mail: AccountJobs; logger: Logger },
): Router {
  const router = Router();
  router.use(authenticate, requirePlatformAdmin(deps.adminEmails));
  router.use((_req, _res, next) => {
    if (payouts.mode !== 'ledger') throw new NotFoundError();
    next();
  });

  router.get('/payouts', async (_req, res) => {
    res.set('Cache-Control', 'private, no-store').json({
      payoutDelayDays: payouts.ledger.payoutDelayDays,
      organizations: await payouts.ledger.adminOverview(),
    });
  });

  router.post('/orgs/:orgId/payouts', async (req, res) => {
    const { orgId } = orgParams.parse(req.params);
    const input = payoutBody.parse(req.body);
    const org = await OrganizationModel.findById(orgId).select({ name: 1, bankAccount: 1 }).lean();
    if (!org) throw new NotFoundError('Organization not found');
    if (input.paidAt && input.paidAt.getTime() > Date.now() + 60_000) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Record a payout once it has been made');
    }
    const payout = await payouts.ledger.recordPayout(orgId, req.auth!.userId, input);

    // In the organization's own audit log, so its owners see it too.
    await deps.audit.record({
      orgId,
      actorId: req.auth!.userId,
      ip: req.ip ?? null,
      action: 'payout.recorded',
      target: { type: 'org', id: orgId, label: org.name },
      details: {
        amount: payout.amount,
        currency: payout.currency,
        reference: payout.reference,
        last4: org.bankAccount?.last4 ?? null,
      },
    });
    for (const owner of await ownerEmails(orgId)) {
      await deps.mail
        .sendAccountEmail(
          payoutRecordedMail({
            to: owner.email,
            name: owner.name,
            orgName: org.name,
            amount: money(payout.amount, payout.currency),
            reference: payout.reference,
            last4: org.bankAccount?.last4 ?? '????',
          }),
        )
        .catch((err: unknown) =>
          deps.logger.error({ err, orgId }, 'Could not queue the payout notice'),
        );
    }
    res.status(201).json({ payout });
  });

  return router;
}
