export type Role = 'owner' | 'admin' | 'staff';
export const ROLES: Role[] = ['owner', 'admin', 'staff'];

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Org {
  id: string;
  name: string;
  slug: string;
}

export interface Membership {
  org: Org;
  role: Role;
}

export interface Member {
  user: User;
  role: Role;
  joinedAt: string;
}

export interface Me {
  user: User;
  memberships: Membership[];
}
