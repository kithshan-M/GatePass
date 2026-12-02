import { Router, type RequestHandler } from 'express';
import { sectionIdSchema } from '@gatepass/seatmap';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import type { HoldsService } from './holds.service.js';

const seatId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,31}\/[A-Z0-9]{1,4}-\d{1,4}$/, 'invalid seat id');
const seatsBody = z.object({ seatIds: z.array(seatId).min(1).max(50) });
const params = z.object({ eventId: objectId });
const gaParams = params.extend({ sectionId: sectionIdSchema });
const gaBody = z.object({ quantity: z.number().int().min(0).max(50) });

/**
 * Mounted at /events/:eventId.
 *   GET    /seats                     public live seat state (no sign-in)
 *   GET    /hold                      your hold
 *   POST   /hold/seats                hold seats (all or nothing)
 *   POST   /hold/seats/release        release some of your seats
 *   PUT    /hold/standing/:sectionId  set how many standing tickets you hold
 *   DELETE /hold                      release everything
 */
export function holdsRouter(holds: HoldsService, authenticate: RequestHandler): Router {
  const router = Router({ mergeParams: true });
  const event = (p: unknown) => params.parse(p).eventId;

  router.get('/seats', async (req, res) => {
    res.json({ seats: await holds.seatState(event(req.params)) });
  });

  router.get('/hold', authenticate, async (req, res) => {
    res.json({ hold: await holds.myHold(event(req.params), req.auth!.userId) });
  });

  router.post('/hold/seats', authenticate, async (req, res) => {
    const { seatIds } = seatsBody.parse(req.body);
    res.json({ hold: await holds.holdSeats(event(req.params), req.auth!.userId, seatIds) });
  });

  router.post('/hold/seats/release', authenticate, async (req, res) => {
    const { seatIds } = seatsBody.parse(req.body);
    res.json({ hold: await holds.releaseSeats(event(req.params), req.auth!.userId, seatIds) });
  });

  router.put('/hold/standing/:sectionId', authenticate, async (req, res) => {
    const { eventId, sectionId } = gaParams.parse(req.params);
    const { quantity } = gaBody.parse(req.body);
    res.json({ hold: await holds.setStanding(eventId, req.auth!.userId, sectionId, quantity) });
  });

  router.delete('/hold', authenticate, async (req, res) => {
    res.json({ hold: await holds.releaseAll(event(req.params), req.auth!.userId) });
  });

  return router;
}
