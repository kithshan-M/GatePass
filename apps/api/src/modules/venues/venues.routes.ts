import { Router } from 'express';
import { minRole } from '../../middleware/requireOrgRole.js';
import {
  createVenueSchema,
  saveSeatMapSchema,
  updateVenueSchema,
  venueParamsSchema,
} from './venues.schemas.js';
import type { VenuesService } from './venues.service.js';

/**
 * Mounted at /orgs/:orgId/venues behind requireOrgRole('staff'):
 * every member can view venues; admins and owners can change them.
 */
export function venuesRouter(venues: VenuesService): Router {
  const router = Router({ mergeParams: true });

  router.get('/', async (req, res) => {
    res.json({ venues: await venues.list(req.tenant!.orgId) });
  });

  router.post('/', minRole('admin'), async (req, res) => {
    const input = createVenueSchema.parse(req.body);
    res
      .status(201)
      .json({ venue: await venues.create(req.tenant!.orgId, req.auth!.userId, input) });
  });

  router.get('/:venueId', async (req, res) => {
    const { venueId } = venueParamsSchema.parse(req.params);
    res.json({ venue: await venues.get(req.tenant!.orgId, venueId) });
  });

  router.patch('/:venueId', minRole('admin'), async (req, res) => {
    const { venueId } = venueParamsSchema.parse(req.params);
    const input = updateVenueSchema.parse(req.body);
    res.json({ venue: await venues.update(req.tenant!.orgId, venueId, input) });
  });

  router.put('/:venueId/seat-map', minRole('admin'), async (req, res) => {
    const { venueId } = venueParamsSchema.parse(req.params);
    const { seatMap, expectedVersion } = saveSeatMapSchema.parse(req.body);
    res.json({
      venue: await venues.saveSeatMap(req.tenant!.orgId, venueId, seatMap, expectedVersion),
    });
  });

  router.delete('/:venueId', minRole('admin'), async (req, res) => {
    const { venueId } = venueParamsSchema.parse(req.params);
    await venues.remove(req.tenant!.orgId, venueId);
    res.status(204).end();
  });

  return router;
}
