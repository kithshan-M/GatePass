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

export type EventStatus = 'draft' | 'published' | 'cancelled';
export type EventPhase = 'draft' | 'published' | 'on_sale' | 'sales_closed' | 'ended' | 'cancelled';

export const CATEGORIES = {
  music: 'Music',
  theatre: 'Theatre',
  comedy: 'Comedy',
  sports: 'Sports',
  conference: 'Conference',
  festival: 'Festival',
  family: 'Family',
  other: 'Other',
} as const;
export type Category = keyof typeof CATEGORIES;

export interface Tier {
  id: string;
  name: string;
  description?: string;
  /** Minor units of the event currency. */
  price: number;
  sectionIds: string[];
  capacity: number;
}

export interface EventSummary {
  id: string;
  title: string;
  category: Category;
  status: EventStatus;
  phase: EventPhase;
  venue: { name: string; city: string; country: string; timezone: string };
  startsAt: string;
  endsAt: string;
  currency: string;
  capacity: Capacity;
  priceRange: { min: number; max: number } | null;
  tierCount?: number;
  organizer?: { name: string; slug: string } | null;
}

interface EventDetail extends EventSummary {
  description: string;
  salesStartAt: string | null;
  salesEndAt: string | null;
  maxTicketsPerOrder: number;
  seatMap: import('@gatepass/seatmap').SeatMap;
  tiers: Tier[];
  cancelReason: string | null;
}

export interface OrgEvent extends EventDetail {
  venueId: string;
  publishedAt: string | null;
  cancelledAt: string | null;
  publishIssues: string[];
  venueSeatMapChanged?: boolean;
}

export interface PublicEvent extends EventDetail {
  organizer: { name: string; slug: string };
}

export interface CatalogResult {
  events: EventSummary[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
