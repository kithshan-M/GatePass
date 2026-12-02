import { Schema, Types, model, type InferSchemaType, type HydratedDocument } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';
import { ROLES, type Role } from './roles.js';

/** A user's role inside one organization. A user can belong to many orgs. */
const membershipSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    role: { type: String, enum: ROLES, required: true },
  },
  { timestamps: true },
);
membershipSchema.plugin(tenantScoped);
membershipSchema.index({ orgId: 1, userId: 1 }, { unique: true });

export type Membership = InferSchemaType<typeof membershipSchema> & {
  orgId: Types.ObjectId;
  role: Role;
};
export type MembershipDocument = HydratedDocument<Membership>;
export const MembershipModel = model<Membership>('Membership', membershipSchema);
