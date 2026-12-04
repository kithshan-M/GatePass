import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import type { WalletService } from './wallet.service.js';

const ticketParams = z.object({ ticketId: objectId });

/**
 * Mounted at /api/v1, signed in, for the ticket's holder:
 *   GET /wallet                              which wallets are set up on this site
 *   GET /tickets/:ticketId/google-wallet     { url } to save the ticket to Google Wallet
 *   GET /tickets/:ticketId/wallet.pkpass     the ticket as an Apple Wallet pass
 */
export function walletRouter(wallet: WalletService, authenticate: RequestHandler): Router {
  const router = Router();

  router.get('/wallet', (_req, res) => {
    res.json(wallet.available);
  });

  router.get('/tickets/:ticketId/google-wallet', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    res.json({ url: await wallet.googleSaveUrl(req.auth!.userId, ticketId) });
  });

  router.get('/tickets/:ticketId/wallet.pkpass', authenticate, async (req, res) => {
    const { ticketId } = ticketParams.parse(req.params);
    const { filename, pass } = await wallet.applePass(req.auth!.userId, ticketId);
    res
      .set('Content-Disposition', `attachment; filename="${filename}"`)
      .set('Cache-Control', 'private, no-store')
      .type('application/vnd.apple.pkpass')
      .send(pass);
  });

  return router;
}
