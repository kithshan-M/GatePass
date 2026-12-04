import { Router } from 'express';
import { requireOrgRole } from '../../middleware/requireOrgRole.js';
import { createPromoSchema, promoParams, updatePromoSchema } from './promos.schemas.js';
import type { PromosService } from './promos.service.js';

/**
 * Mounted inside the orgs router (after authentication). Admins and owners:
 *   GET    /:orgId/promo-codes               every code, with how often it was used
 *   POST   /:orgId/promo-codes               create a code
 *   PATCH  /:orgId/promo-codes/:promoId      change limits, dates, events, or switch it off
 *   DELETE /:orgId/promo-codes/:promoId      delete a code that was never used
 */
export function promosRouter(promos: PromosService): Router {
  const router = Router();
  const admin = requireOrgRole('admin');

  router.get('/:orgId/promo-codes', admin, async (req, res) => {
    res.json({ promoCodes: await promos.list(req.tenant!.orgId) });
  });

  router.post('/:orgId/promo-codes', admin, async (req, res) => {
    const input = createPromoSchema.parse(req.body);
    res
      .status(201)
      .json({ promoCode: await promos.create(req.tenant!.orgId, req.auth!.userId, input) });
  });

  router.patch('/:orgId/promo-codes/:promoId', admin, async (req, res) => {
    const { promoId } = promoParams.parse(req.params);
    const input = updatePromoSchema.parse(req.body);
    res.json({ promoCode: await promos.update(req.tenant!.orgId, promoId, input) });
  });

  router.delete('/:orgId/promo-codes/:promoId', admin, async (req, res) => {
    const { promoId } = promoParams.parse(req.params);
    await promos.remove(req.tenant!.orgId, promoId);
    res.status(204).end();
  });

  return router;
}
