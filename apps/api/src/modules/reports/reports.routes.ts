import { Router } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { requireOrgRole } from '../../middleware/requireOrgRole.js';
import { ORDER_STATUSES } from '../orders/order.model.js';
import type { OrdersService } from '../orders/orders.service.js';
import { auditContext, type AuditLog } from '../audit/audit.service.js';
import type { ReportsService } from './reports.service.js';

const eventParams = z.object({ orgId: objectId, eventId: objectId });
const orderParams = z.object({ orgId: objectId, orderId: objectId });
const ordersQuery = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
const refundBody = z.object({
  reason: z.string().trim().min(1, 'tell the buyer why').max(500),
  /** Refund only these tickets; omit to refund everything not refunded yet. */
  ticketIds: z.array(objectId).min(1).max(50).optional(),
});

/**
 * Money and attendee data: admins and owners only. Mounted inside the orgs
 * router (after authentication):
 *   GET  /:orgId/reports                            every event's headline numbers
 *   GET  /:orgId/events/:eventId/report             one event: sales, tiers, attendance
 *   GET  /:orgId/events/:eventId/orders             the event's orders (filter, search, pages)
 *   GET  /:orgId/events/:eventId/attendees.csv      valid tickets as CSV
 *   GET  /:orgId/orders/:orderId                    one order with its tickets and each one's refundable amount
 *   POST /:orgId/orders/:orderId/refund             refund some tickets ({ ticketIds }) or the rest of the order
 */
export function reportsRouter(
  reports: ReportsService,
  orders: OrdersService,
  audit: AuditLog,
): Router {
  const router = Router();
  const admin = requireOrgRole('admin');

  router.get('/:orgId/reports', admin, async (req, res) => {
    res.json(await reports.orgSummary(req.tenant!.orgId));
  });

  router.get('/:orgId/events/:eventId/report', admin, async (req, res) => {
    const { eventId } = eventParams.parse(req.params);
    res.json(await reports.eventReport(req.tenant!.orgId, eventId));
  });

  router.get('/:orgId/events/:eventId/orders', admin, async (req, res) => {
    const { eventId } = eventParams.parse(req.params);
    res.json(await reports.eventOrders(req.tenant!.orgId, eventId, ordersQuery.parse(req.query)));
  });

  router.get('/:orgId/events/:eventId/attendees.csv', admin, async (req, res) => {
    const { eventId } = eventParams.parse(req.params);
    const { filename, csv } = await reports.attendeesCsv(req.tenant!.orgId, eventId);
    res
      .set('Content-Disposition', `attachment; filename="${filename}"`)
      .set('Cache-Control', 'private, no-store')
      .type('text/csv; charset=utf-8')
      .send(csv);
  });

  router.get('/:orgId/orders/:orderId', admin, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    res.json(await orders.orgOrder(req.tenant!.orgId, orderId));
  });

  router.post('/:orgId/orders/:orderId/refund', admin, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    const { reason, ticketIds } = refundBody.parse(req.body);
    const order = await orders.refund(req.tenant!.orgId, orderId, reason, {
      ticketIds,
      // Only when money actually moved: a repeated request records nothing.
      onRefunded: (refund) =>
        audit.record({
          ...auditContext(req),
          action: 'order.refunded',
          target: { type: 'order', id: orderId, label: refund.reference },
          details: {
            amount: refund.amount,
            currency: refund.currency,
            tickets: refund.tickets,
            whole: refund.full,
            reason,
          },
        }),
    });
    res.json({ order });
  });

  return router;
}
