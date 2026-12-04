import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { email } from '../auth/auth.schemas.js';
import type { TransfersService } from './transfers.service.js';

const ticketParams = z.object({ ticketId: objectId });
const startBody = z.object({ email });
const linkBody = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/, 'is not a valid link'),
});

/**
 * Mounted at /api/v1:
 *   GET    /tickets/:ticketId/transfer      your ticket's pending transfer, or null
 *   POST   /tickets/:ticketId/transfer      send it to { email }
 *   DELETE /tickets/:ticketId/transfer      cancel before it's claimed
 *   POST   /transfers/preview               what a claim link offers ({ token }; no sign-in)
 *   POST   /transfers/claim                 take the ticket ({ token }; signed in as the recipient)
 */
export function transfersRouter(transfers: TransfersService, authenticate: RequestHandler): Router {
  const router = Router();

  router.get('/tickets/:ticketId/transfer', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    res.json({ transfer: await transfers.current(req.auth!.userId, ticketId) });
  });

  router.post('/tickets/:ticketId/transfer', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    const body = startBody.parse(req.body);
    res
      .status(201)
      .json({ transfer: await transfers.start(req.auth!.userId, ticketId, body.email) });
  });

  router.delete('/tickets/:ticketId/transfer', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    await transfers.cancel(req.auth!.userId, ticketId);
    res.status(204).end();
  });

  router.post('/transfers/preview', async (req, res) => {
    const { token } = linkBody.parse(req.body);
    res.json({ transfer: await transfers.preview(token) });
  });

  router.post('/transfers/claim', authenticate, async (req, res) => {
    const { token } = linkBody.parse(req.body);
    res.json(await transfers.claim(req.auth!.userId, token));
  });

  return router;
}
