import { Router } from 'express';
import { minRole } from '../../middleware/requireOrgRole.js';
import { auditContext, type AuditLog } from '../audit/audit.service.js';
import type { CatalogService } from './catalog.service.js';
import {
  cancelEventSchema,
  catalogQuerySchema,
  createEventSchema,
  eventParamsSchema,
  orgEventsQuerySchema,
  updateEventSchema,
} from './events.schemas.js';
import type { EventsService } from './events.service.js';

/**
 * Mounted at /orgs/:orgId/events behind requireOrgRole('staff'):
 * every member can view events; admins and owners manage them.
 */
export function orgEventsRouter(events: EventsService, audit: AuditLog): Router {
  const router = Router({ mergeParams: true });
  const id = (params: unknown) => eventParamsSchema.parse(params).eventId;

  router.get('/', async (req, res) => {
    const { status } = orgEventsQuerySchema.parse(req.query);
    res.json({ events: await events.list(req.tenant!.orgId, { status }) });
  });

  router.post('/', minRole('admin'), async (req, res) => {
    const input = createEventSchema.parse(req.body);
    res
      .status(201)
      .json({ event: await events.create(req.tenant!.orgId, req.auth!.userId, input) });
  });

  router.get('/:eventId', async (req, res) => {
    res.json({ event: await events.get(req.tenant!.orgId, id(req.params)) });
  });

  router.patch('/:eventId', minRole('admin'), async (req, res) => {
    const input = updateEventSchema.parse(req.body);
    res.json({ event: await events.update(req.tenant!.orgId, id(req.params), input) });
  });

  router.post('/:eventId/sync-seat-map', minRole('admin'), async (req, res) => {
    res.json(await events.syncSeatMap(req.tenant!.orgId, id(req.params)));
  });

  router.post('/:eventId/publish', minRole('admin'), async (req, res) => {
    res.json({ event: await events.publish(req.tenant!.orgId, id(req.params)) });
  });

  router.post('/:eventId/cancel', minRole('admin'), async (req, res) => {
    const { reason } = cancelEventSchema.parse(req.body);
    const event = await events.cancel(req.tenant!.orgId, id(req.params), reason);
    await audit.record({
      ...auditContext(req),
      action: 'event.cancelled',
      target: { type: 'event', id: event.id, label: event.title },
      details: { reason },
    });
    res.json({ event });
  });

  router.delete('/:eventId', minRole('admin'), async (req, res) => {
    await events.remove(req.tenant!.orgId, id(req.params));
    res.status(204).end();
  });

  return router;
}

/** Public, no authentication: mounted at /events. */
export function catalogRouter(catalog: CatalogService): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    res.json(await catalog.list(catalogQuerySchema.parse(req.query)));
  });

  router.get('/:eventId', async (req, res) => {
    res.json({ event: await catalog.get(eventParamsSchema.parse(req.params).eventId) });
  });

  return router;
}
