import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import type { TicketsService } from './tickets.service.js';

const ticketParams = z.object({ ticketId: objectId });
const orderParams = z.object({ orderId: objectId });
const listQuery = z.object({ orderId: objectId.optional() });

/**
 * Mounted at /api/v1, all signed in:
 *   GET  /tickets?orderId=               your tickets (optionally for one order)
 *   GET  /tickets/:ticketId              one ticket, with its QR payload
 *   GET  /tickets/:ticketId/qr.svg       the QR code as an image
 *   POST /orders/:orderId/resend-tickets email the tickets again (once a minute)
 */
export function ticketsRouter(tickets: TicketsService, authenticate: RequestHandler): Router {
  const router = Router();

  router.get('/tickets', authenticate, async (req, res) => {
    const { orderId } = listQuery.parse(req.query);
    res.json({ tickets: await tickets.listMine(req.auth!.userId, { orderId }) });
  });

  router.get('/tickets/:ticketId', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    res.json({ ticket: await tickets.getMine(ticketId, req.auth!.userId) });
  });

  router.get('/tickets/:ticketId/qr.svg', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    const svg = await tickets.qrSvg(ticketId, req.auth!.userId);
    // Private: it's an entry pass. Fine to reuse within the browser for a while.
    res.set('Cache-Control', 'private, max-age=3600').type('image/svg+xml').send(svg);
  });

  router.post('/orders/:orderId/resend-tickets', authenticate, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    await tickets.resend(orderId, req.auth!.userId);
    res.status(202).json({ queued: true });
  });

  return router;
}
