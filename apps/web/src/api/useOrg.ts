import { useEffect, useState } from 'react';
import { ApiError, api } from './client';
import type { Org, Role } from './types';

type OrgState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; org: Org; role: Role };

/** Loads an org and the caller's role in it. */
export function useOrg(orgId: string): OrgState {
  const [state, setState] = useState<OrgState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api<{ org: Org; role: Role }>(`/orgs/${orgId}`)
      .then(
        ({ org, role }): OrgState => ({ status: 'ready', org, role }),
        (err: unknown): OrgState => ({
          status: 'error',
          message: err instanceof ApiError ? err.message : 'Could not load this organization.',
        }),
      )
      .then((next) => {
        if (!cancelled) setState(next);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  return state;
}

export const canManage = (role: Role) => role === 'owner' || role === 'admin';
