import type { Role } from '../modules/orgs/roles.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by `authenticate` once the access token is verified. */
      auth?: { userId: string };
      /** Set by `requireOrgRole` for routes under /orgs/:orgId. */
      tenant?: { orgId: string; role: Role };
    }
  }
}

export {};
