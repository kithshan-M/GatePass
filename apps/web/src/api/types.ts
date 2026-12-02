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

export interface Address {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postalCode?: string;
  country: string;
}

export interface Capacity {
  seated: number;
  standing: number;
  total: number;
}

export interface VenueSummary {
  id: string;
  name: string;
  city: string;
  country: string;
  timezone: string;
  capacity: Capacity;
  sectionCount: number;
  updatedAt: string;
}

export interface Venue {
  id: string;
  name: string;
  address: Address;
  timezone: string;
  seatMap: import('@gatepass/seatmap').SeatMap;
  seatMapVersion: number;
  capacity: Capacity;
  updatedAt: string;
}
