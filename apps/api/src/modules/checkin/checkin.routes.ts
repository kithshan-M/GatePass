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
const syncBody = z.object({
  scans: z
    .array(
      z.object({
        /** Made by the device for each scan; a re-sent scan with the same id counts once. */
        clientId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
        ticketId: objectId,
        scannedAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
        /** Whether the device let the person in. */
        admitted: z.boolean(),
        fingerprint: z.string().max(64).optional(),
      }),
    )
    .min(1)
    .max(500),
});

/**
 * Mounted at /orgs/:orgId/events/:eventId/check-in behind requireOrgRole('staff'):
 *   GET  /                     counts and recent scans
 *   POST /scan                 check a ticket in (QR contents or a typed code)
 *   POST /:ticketId/undo       reverse a check-in (admins and owners)
 *   GET  /door-list            every valid ticket, for scanning offline
 *   POST /sync                 scans a device made offline ({ scans }; idempotent)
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

  router.get('/door-list', async (req, res) => {
    const { eventId } = params.parse(req.params);
    // Names and codes of every attendee: never cached by browsers or proxies.
    res.set('Cache-Control', 'private, no-store');
    res.json(await checkIn.doorList(req.tenant!.orgId, eventId));
  });

  router.post('/sync', async (req, res) => {
    const { eventId } = params.parse(req.params);
    const { scans } = syncBody.parse(req.body);
    res.json(await checkIn.sync(actor(req), eventId, scans));
  });

  router.post('/:ticketId/undo', minRole('admin'), async (req, res) => {
    const { eventId, ticketId } = ticketParams.parse(req.params);
    res.json(await checkIn.undo(actor(req), eventId, ticketId));
  });

  return router;
}
