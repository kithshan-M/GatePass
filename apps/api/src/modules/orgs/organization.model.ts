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
  },
  { timestamps: true },
);

export type Organization = InferSchemaType<typeof organizationSchema>;
export type OrganizationDocument = HydratedDocument<Organization>;
export const OrganizationModel = model('Organization', organizationSchema);

export function toPublicOrg(org: OrganizationDocument) {
  return {
    id: org._id.toString(),
    name: org.name,
    slug: org.slug,
    createdAt: org.createdAt,
  };
}
