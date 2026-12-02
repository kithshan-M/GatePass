import { Router } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { minRole } from '../../middleware/requireOrgRole.js';
import type { CheckInService } from './checkin.service.js';

const params = z.object({ eventId: objectId });
const ticketParams = params.extend({ ticketId: objectId });
const scanBody = z
  .object({
    /** The QR contents, exactly as scanned. */
    qr: z.string().max(200).optional(),
    /** A ticket code typed in by hand. */
    code: z.string().trim().max(40).optional(),
  })
  .refine((b) => (b.qr === undefined) !== (b.code === undefined), 'send either qr or code');

/**
 * Mounted at /orgs/:orgId/events/:eventId/check-in behind requireOrgRole('staff'):
 *   GET  /                     counts and recent scans
 *   POST /scan                 check a ticket in (QR contents or a typed code)
 *   POST /:ticketId/undo       reverse a check-in (admins and owners)
 */
export function checkInRouter(checkIn: CheckInService): Router {
  const router = Router({ mergeParams: true });
  const actor = (req: { tenant?: { orgId: string }; auth?: { userId: string } }) => ({
    orgId: req.tenant!.orgId,
    userId: req.auth!.userId,
  });

  router.get('/', async (req, res) => {
    const { eventId } = params.parse(req.params);
    res.json(await checkIn.overview(req.tenant!.orgId, eventId));
  });

  router.post('/scan', async (req, res) => {
    const { eventId } = params.parse(req.params);
    const body = scanBody.parse(req.body);
    res.json(await checkIn.scan(actor(req), eventId, body));
  });

  router.post('/:ticketId/undo', minRole('admin'), async (req, res) => {
    const { eventId, ticketId } = ticketParams.parse(req.params);
    res.json(await checkIn.undo(actor(req), eventId, ticketId));
  });

  return router;
}
