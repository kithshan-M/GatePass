import { Schema, Types, model, type InferSchemaType } from 'mongoose';

/**
 * One document per issued refresh token. Tokens are stored only as SHA-256
 * hashes. Rotating a token revokes it and issues a new one in the same
 * `familyId`; presenting a revoked token again signals theft and revokes the
 * whole family (every device session descended from that login).
 */
const sessionSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    familyId: { type: String, required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    userAgent: { type: String, maxlength: 512 },
  },
  { timestamps: true },
);

// MongoDB deletes sessions automatically once they expire.
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type Session = InferSchemaType<typeof sessionSchema>;
export const SessionModel = model('Session', sessionSchema);
