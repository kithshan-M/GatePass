export const ROLES = ['owner', 'admin', 'staff'] as const;
export type Role = (typeof ROLES)[number];

/**
 * - owner: everything, including managing other owners and deleting the org
 * - admin: manage events, venues and non-owner members
 * - staff: day-of-event work such as check-in
 */
const RANK: Record<Role, number> = { staff: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: Role, minimum: Role): boolean {
  return RANK[role] >= RANK[minimum];
}
