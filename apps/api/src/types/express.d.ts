import type { Role } from '../modules/orgs/roles.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by `authenticate` once the access token is verified. */
      auth?: { userId: string };
      /** Set by `requireOrgRole` for routes under /orgs/:orgId. */
      tenant?: {
        orgId: string;
        /** What they may do here: their role, or staff while two-step sign-in is missing. */
        role: Role;
        /** Their actual role, when the organization's two-step rule holds it back. */
        restrictedFrom?: Role;
      };
    }
  }
}

export {};
