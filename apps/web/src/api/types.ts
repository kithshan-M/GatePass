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
  /** Owners and admins must use two-step sign-in. */
  requireTwoFactor?: boolean;
}

export interface Membership {
  org: Org;
  role: Role;
}

export interface Member {
  user: User;
  role: Role;
  /** Whether they use two-step sign-in. */
  twoFactor?: boolean;
  joinedAt: string;
}

/** The signed-in user, as /auth/me and the account endpoints return them. */
export interface CurrentUser extends User {
  /** False until they open the link we email on sign-up; required to buy or create an org. */
  emailVerified: boolean;
  twoFactorEnabled?: boolean;
  /** The web app language saved to the account, if they picked one. */
  locale?: 'en' | 'si' | 'ta' | null;
}

export interface Me {
  user: CurrentUser;
  /** GatePass's own staff (PLATFORM_ADMIN_EMAILS): sees the admin pages. */
  platformAdmin?: boolean;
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
  /** A lower price until `endsAt`. */
  earlyBird?: { price: number; endsAt: string } | null;
  /** What a ticket costs right now: the early-bird price while it lasts. */
  currentPrice?: number;
}

export interface TaxSettings {
  name: string;
  /** Basis points: 1500 = 15%. */
  rateBps: number;
  /** Prices already include it (shown, not added). */
  inclusive: boolean;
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
  /** Added to each paid ticket at checkout. */
  bookingFee?: number;
  tax?: TaxSettings | null;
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

export type OrderStatus =
  'pending_payment' | 'paid' | 'expired' | 'cancelled' | 'failed' | 'refunded';

export type OrderItem =
  | {
      kind: 'seat';
      seatId: string;
      section: string;
      row: string;
      number: number;
      tierName: string | null;
      price: number;
    }
  | {
      kind: 'standing';
      sectionId: string;
      section: string;
      quantity: number;
      tierName: string | null;
      unitPrice: number;
      price: number;
    };

export interface Order {
  id: string;
  reference: string;
  status: OrderStatus;
  eventId: string;
  event: { title: string; startsAt: string; venue: string; timezone: string };
  items: OrderItem[];
  ticketCount: number;
  total: number;
  currency: string;
  pricing: OrderPricing;
  promoCode: string | null;
  /** Sum of refunds so far; equals `total` once fully refunded. */
  refundedAmount: number;
  refunds: { id: string; amount: number; tickets: number; reason: string; createdAt: string }[];
  payment: {
    provider: 'stripe' | 'payhere' | 'simulated' | 'none';
    clientSecret?: string;
    lastError?: string;
  };
  expiresAt: string;
  paidAt: string | null;
  failureReason: string | null;
  refundedAt: string | null;
  refundReason: string | null;
  ticketsIssuedAt: string | null;
  ticketsEmailedAt: string | null;
  createdAt: string;
}

export interface PaymentConfig {
  provider: 'stripe' | 'payhere' | 'simulated';
  publishableKey: string | null;
  /** A demo site: payments are test-only (DEMO_MODE on the API). */
  demo?: boolean;
}

export interface Ticket {
  id: string;
  code: string;
  /** Signed payload encoded in the QR code. */
  qr: string;
  status: 'valid' | 'void';
  checkedInAt: string | null;
  kind: 'seat' | 'standing';
  label: string;
  tierName: string | null;
  price: number;
  currency: string;
  holderName: string;
  orderId: string;
  orderReference: string;
  eventId: string;
  event: { title: string; startsAt: string; endsAt: string; venue: string; timezone: string };
  /** Received from someone else: the order isn't the holder's. */
  transferred?: boolean;
}

export interface TicketTransfer {
  id: string;
  toEmail: string;
  expiresAt: string;
  createdAt: string;
}

/** POST /transfers/preview */
export interface TransferPreview {
  fromName: string;
  /** Masked, e.g. "c***@example.com". */
  toEmail: string;
  expiresAt: string;
  ticket: {
    label: string;
    tierName: string | null;
    event: { title: string; startsAt: string; endsAt: string; venue: string; timezone: string };
  };
}

export interface CheckInStats {
  total: number;
  checkedIn: number;
}

export type ScanResult =
  'admitted' | 'already_checked_in' | 'void' | 'wrong_event' | 'not_found' | 'invalid' | 'undone';

export interface ScanEntry {
  id: string;
  result: ScanResult;
  at: string;
  by: string;
  ticket: { id: string; code: string; label: string } | null;
}

export interface ScanOutcome {
  result: Exclude<ScanResult, 'undone'>;
  message: string;
  ticket: {
    id: string;
    code: string;
    label: string;
    tierName: string | null;
    holderName: string;
    checkedInAt: string | null;
    checkedInBy: string | null;
  } | null;
  stats: CheckInStats;
}

export interface EventReport {
  event: {
    id: string;
    title: string;
    status: EventStatus;
    phase: EventPhase;
    startsAt: string;
    endsAt: string;
    timezone: string;
    currency: string;
  };
  totals: {
    revenue: number;
    orders: number;
    ticketsSold: number;
    capacity: number;
    checkedIn: number;
    refundedOrders: number;
    /** Paid orders with some tickets refunded. */
    partlyRefundedOrders?: number;
    refundedAmount: number;
  };
  tiers: {
    id: string;
    name: string;
    price: number;
    capacity: number;
    sold: number;
    checkedIn: number;
    revenue: number;
  }[];
  /** YYYY-MM-DD in the venue's time zone. */
  salesByDay: { date: string; tickets: number; revenue: number }[];
  checkIns: { start: string; count: number }[];
  checkInBucketMinutes: number;
}

export interface OrgReport {
  totals: {
    events: number;
    ticketsSold: number;
    orders: number;
    revenue: { currency: string; amount: number }[];
  };
  events: {
    id: string;
    title: string;
    status: EventStatus;
    phase: EventPhase;
    startsAt: string;
    timezone: string;
    venue: string;
    currency: string;
    capacity: number;
    ticketsSold: number;
    checkedIn: number;
    orders: number;
    revenue: number;
  }[];
}

export interface OrganizerOrder {
  id: string;
  reference: string;
  status: OrderStatus;
  buyer: { name: string; email: string };
  ticketCount: number;
  checkedIn: number;
  total: number;
  currency: string;
  /** Refunded so far: part of `total` for partial refunds. */
  refundedAmount: number;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
  refundReason: string | null;
}

export interface OrganizerOrderPage {
  orders: OrganizerOrder[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PayoutMoney {
  amount: number;
  currency: string;
}

/** GET /orgs/:orgId/payouts */
/** Each organization's own payout account (Stripe Connect, or simulated). */
export interface ConnectPayoutsOverview {
  mode?: 'connect';
  provider: 'stripe' | 'simulated';
  /** Paid events can't be published or sold until the account can receive transfers. */
  required: boolean;
  /** The platform's cut of each paid order, in basis points (250 = 2.5%). */
  feeBps: number;
  account: {
    country: string;
    transfersActive: boolean;
    payoutsEnabled: boolean;
    detailsSubmitted: boolean;
    requirementsDue: string[];
    disabledReason: string | null;
    checkedAt: string | null;
  } | null;
  balance: { available: PayoutMoney[]; pending: PayoutMoney[] } | null;
  recentPayouts: (PayoutMoney & { id: string; status: string; arrivalDate: string })[];
  earnings: {
    currency: string;
    orders: number;
    gross: number;
    refunded: number;
    fees: number;
    net: number;
    /** Paid before payouts were set up: the platform holds this money. */
    withoutPayout: number;
  }[];
}

/** GatePass collects the money (PayHere) and pays the organizer by bank transfer. */
export interface LedgerPayoutsOverview {
  mode: 'ledger';
  provider: 'payhere' | 'simulated';
  required: boolean;
  feeBps: number;
  /** Days after an event starts before its money can be paid out. */
  payoutDelayDays: number;
  bankAccount: BankAccount | null;
  balances: LedgerBalance[];
  payouts: OrgPayout[];
  earnings: ConnectPayoutsOverview['earnings'];
}

export type PayoutsOverview = ConnectPayoutsOverview | LedgerPayoutsOverview;

/** How an order's total was built. */
export interface OrderPricing {
  subtotal: number;
  discount: number;
  fees: number;
  tax: number;
  taxInclusive: boolean;
  taxName: string | null;
  taxRateBps: number;
}

/** GET /events/:eventId/quote */
export interface Quote {
  currency: string;
  ticketCount: number;
  pricing: OrderPricing;
  total: number;
  promo: { code: string; description: string } | null;
}

export interface PromoCode {
  id: string;
  code: string;
  description: string;
  kind: 'percent' | 'amount';
  percentBps: number | null;
  amount: number | null;
  currency: string | null;
  eventIds: string[];
  maxUses: number | null;
  usedCount: number;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  createdAt: string;
}

/** GET /orgs/:orgId/orders/:orderId */
export interface OrgOrderDetail {
  order: Order;
  tickets: {
    id: string;
    code: string;
    label: string;
    tierName: string | null;
    status: 'valid' | 'void';
    checkedInAt: string | null;
    /** This ticket's share of what the buyer paid. */
    amount: number;
    refunded: boolean;
    refundable: boolean;
  }[];
}

// --- Two-step sign-in, audit log, personal data -------------------------------

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
}

export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  qrSvg: string;
  expiresAt: string;
}

export type AuditAction =
  | 'order.refunded'
  | 'event.cancelled'
  | 'member.added'
  | 'member.role_changed'
  | 'member.removed'
  | 'member.left'
  | 'org.renamed'
  | 'org.two_factor_required'
  | 'org.two_factor_optional'
  | 'payout.bank_account_changed'
  | 'payout.recorded';

export interface AuditPerson {
  id: string;
  name: string;
  email: string | null;
  deleted: boolean;
}

export interface AuditEntry {
  id: string;
  action: AuditAction;
  actor: AuditPerson;
  target: {
    type: 'order' | 'event' | 'user' | 'org';
    id: string;
    label: string | null;
    email?: string | null;
  };
  details: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
}

export interface DeletionCheck {
  soleOwnerOf: { id: string; name: string }[];
  upcomingTickets: number;
  canDelete: boolean;
}

// --- Bank payouts (when GatePass collects payments, e.g. PayHere) -------------------

export interface BankAccount {
  bankName: string;
  branch: string;
  accountName: string;
  last4: string;
  updatedAt: string;
}

export interface LedgerBalance {
  currency: string;
  available: number;
  pending: number;
  paidOut: number;
}

export interface OrgPayout {
  id: string;
  currency: string;
  amount: number;
  reference: string;
  paidAt: string;
  note: string | null;
}

export interface AdminPayoutRow {
  org: { id: string; name: string; slug: string };
  bankAccount: {
    bankName: string;
    branch: string;
    accountName: string;
    accountNumber: string | null;
    updatedAt: string;
  } | null;
  balances: LedgerBalance[];
}
