import { Schema, Types, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

/** The tenant. Every tenant-owned document references one by `orgId`. */
const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    createdBy: { type: Types.ObjectId, ref: 'User', required: true },
    /**
     * How many owners the organization has. Losing an owner first decrements
     * this, conditionally on it staying at least 1, which is atomic, so two
     * owners demoting each other at the same instant can't leave none.
     * Missing on organizations created before it existed; filled in lazily.
     */
    ownerCount: { type: Number, min: 0 },
    /**
     * Owners and admins must use two-step sign-in. Until they turn it on,
     * they can only do what staff can (see requireOrgRole).
     */
    requireTwoFactor: { type: Boolean, default: false },
    /**
     * Where GatePass sends the organizer's money when it collects payments
     * itself (PayHere). The account number is encrypted (lib/secretBox);
     * `last4` shows which account it is without decrypting.
     */
    bankAccount: {
      type: new Schema(
        {
          bankName: { type: String, required: true, maxlength: 100 },
          branch: { type: String, required: true, maxlength: 100 },
          accountName: { type: String, required: true, maxlength: 100 },
          accountNumberSealed: { type: String, required: true },
          last4: { type: String, required: true },
          updatedAt: { type: Date, required: true },
          updatedBy: { type: Types.ObjectId, ref: 'User', required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    /**
     * Where the organization's share of ticket sales goes (Stripe Connect, or
     * simulated). The status fields mirror the provider's account, refreshed
     * when the payouts page is opened or an account webhook arrives.
     */
    payouts: {
      type: new Schema(
        {
          provider: { type: String, enum: ['stripe', 'simulated'], required: true },
          accountId: { type: String, required: true },
          country: { type: String, required: true },
          transfersActive: { type: Boolean, default: false },
          payoutsEnabled: { type: Boolean, default: false },
          detailsSubmitted: { type: Boolean, default: false },
          requirementsDue: { type: [String], default: [] },
          disabledReason: { type: String, default: null },
          checkedAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  { timestamps: true },
);

// Account webhooks find the organization by its payout account.
organizationSchema.index({ 'payouts.accountId': 1 }, { sparse: true });

export type Organization = InferSchemaType<typeof organizationSchema>;
export type OrganizationDocument = HydratedDocument<Organization>;
export const OrganizationModel = model('Organization', organizationSchema);

export function toPublicOrg(org: OrganizationDocument) {
  return {
    id: org._id.toString(),
    name: org.name,
    slug: org.slug,
    requireTwoFactor: org.requireTwoFactor ?? false,
    createdAt: org.createdAt,
  };
}
