import { Router } from 'express';
import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
import { requireOrgRole } from '../../middleware/requireOrgRole.js';
import { AUDIT_ACTIONS } from './audit.model.js';
import type { AuditLog } from './audit.service.js';

const auditQuery = z.object({
  action: z.enum(AUDIT_ACTIONS).optional(),
  before: objectId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * Mounted inside the orgs router (after authentication):
 *   GET /:orgId/audit?action=&before=&limit=    newest first; admins and owners
 */
export function auditRouter(audit: AuditLog): Router {
  const router = Router();

  router.get('/:orgId/audit', requireOrgRole('admin'), async (req, res) => {
    res
      .set('Cache-Control', 'private, no-store')
      .json(await audit.list(req.tenant!.orgId, auditQuery.parse(req.query)));
  });

  return router;
}
