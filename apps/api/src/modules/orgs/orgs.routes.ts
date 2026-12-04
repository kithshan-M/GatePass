import { Router, type RequestHandler } from 'express';
import { requireOrgRole } from '../../middleware/requireOrgRole.js';
import {
  addMemberSchema,
  changeRoleSchema,
  createOrgSchema,
  memberParamsSchema,
  updateOrgSchema,
} from './orgs.schemas.js';
import type { Actor, OrgsService } from './orgs.service.js';
import { auditRouter } from '../audit/audit.routes.js';
import type { AccountJobs } from '../account/account.service.js';
import type { Logger } from '../../lib/logger.js';
import { auditContext, type AuditLog } from '../audit/audit.service.js';
import { checkInRouter } from '../checkin/checkin.routes.js';
import type { CheckInService } from '../checkin/checkin.service.js';
import { orgEventsRouter } from '../events/events.routes.js';
import type { EventsService } from '../events/events.service.js';
import type { OrdersService } from '../orders/orders.service.js';
import { reportsRouter } from '../reports/reports.routes.js';
import { payoutsRouter } from '../payouts/payouts.routes.js';
import { promosRouter } from '../promos/promos.routes.js';
import { PromosService } from '../promos/promos.service.js';
import type { PayoutsService } from '../payouts/payouts.service.js';
import type { ReportsService } from '../reports/reports.service.js';
import { venuesRouter } from '../venues/venues.routes.js';
import { VenuesService } from '../venues/venues.service.js';

function actorOf(req: Parameters<RequestHandler>[0]): Actor {
  // requireOrgRole guarantees both are set on every route that calls this.
  return { userId: req.auth!.userId, orgId: req.tenant!.orgId, role: req.tenant!.role };
}

export function orgsRouter(
  orgs: OrgsService,
  authenticate: RequestHandler,
  deps: {
    checkIn: CheckInService;
    events: EventsService;
    reports: ReportsService;
    orders: OrdersService;
    payouts: PayoutsService;
    audit: AuditLog;
    /** Account emails (notices to owners). */
    mail: AccountJobs;
    logger: Logger;
  },
): Router {
  const { audit } = deps;
  const router = Router();
  router.use(authenticate);
  // Before the general /events mount, so the org lookup runs once.
  router.use(
    '/:orgId/events/:eventId/check-in',
    requireOrgRole('staff'),
    checkInRouter(deps.checkIn),
  );
  // Reports, order lists and refunds (admins), also ahead of the /events mount.
  router.use(reportsRouter(deps.reports, deps.orders, audit));
  router.use(auditRouter(audit));
  router.use(payoutsRouter(deps.payouts, { audit, mail: deps.mail, logger: deps.logger }));
  router.use(promosRouter(new PromosService()));

  router.post('/', async (req, res) => {
    const input = createOrgSchema.parse(req.body);
    res.status(201).json(await orgs.create(req.auth!.userId, input));
  });

  router.get('/:orgId', requireOrgRole('staff'), async (req, res) => {
    res.json({
      org: await orgs.get(req.tenant!.orgId),
      role: req.tenant!.role,
      // Set when two-step sign-in is required here and they haven't turned it on.
      ...(req.tenant!.restrictedFrom && { restrictedFrom: req.tenant!.restrictedFrom }),
    });
  });

  router.patch('/:orgId', requireOrgRole('admin'), async (req, res) => {
    const input = updateOrgSchema.parse(req.body);
    const { before, org } = await orgs.update(actorOf(req), input);
    const target = { type: 'org' as const, id: org.id, label: org.name };
    if (before.name !== org.name) {
      await audit.record({
        ...auditContext(req),
        action: 'org.renamed',
        target,
        details: { from: before.name, to: org.name },
      });
    }
    if (before.requireTwoFactor !== org.requireTwoFactor) {
      await audit.record({
        ...auditContext(req),
        action: org.requireTwoFactor ? 'org.two_factor_required' : 'org.two_factor_optional',
        target,
      });
    }
    res.json({ org });
  });

  router.get('/:orgId/members', requireOrgRole('admin'), async (req, res) => {
    res.json({ members: await orgs.listMembers(req.tenant!.orgId) });
  });

  router.post('/:orgId/members', requireOrgRole('admin'), async (req, res) => {
    const input = addMemberSchema.parse(req.body);
    const member = await orgs.addMember(actorOf(req), input);
    await audit.record({
      ...auditContext(req),
      action: 'member.added',
      target: { type: 'user', id: member.user.id },
      details: { role: member.role },
    });
    res.status(201).json({ member });
  });

  router.patch('/:orgId/members/:userId', requireOrgRole('admin'), async (req, res) => {
    const { userId } = memberParamsSchema.parse(req.params);
    const { role } = changeRoleSchema.parse(req.body);
    const { previousRole, ...member } = await orgs.changeRole(actorOf(req), userId, role);
    if (previousRole !== role) {
      await audit.record({
        ...auditContext(req),
        action: 'member.role_changed',
        target: { type: 'user', id: userId },
        details: { from: previousRole, to: role },
      });
    }
    res.json({ member });
  });

  // Staff may call this to leave; the service enforces who can remove whom.
  router.delete('/:orgId/members/:userId', requireOrgRole('staff'), async (req, res) => {
    const { userId } = memberParamsSchema.parse(req.params);
    const removed = await orgs.removeMember(actorOf(req), userId);
    const self = userId === req.auth!.userId;
    await audit.record({
      ...auditContext(req),
      action: self ? 'member.left' : 'member.removed',
      target: { type: 'user', id: userId },
      details: { role: removed.role },
    });
    res.status(204).end();
  });

  router.use('/:orgId/venues', requireOrgRole('staff'), venuesRouter(new VenuesService()));
  router.use('/:orgId/events', requireOrgRole('staff'), orgEventsRouter(deps.events, audit));

  return router;
}
