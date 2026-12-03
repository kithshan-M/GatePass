import { Schema, Types, model, type InferSchemaType } from 'mongoose';

export const TOKEN_PURPOSES = ['verify_email', 'reset_password', 'change_email'] as const;
export type TokenPurpose = (typeof TOKEN_PURPOSES)[number];

/**
 * Single-use links sent by email (verify, reset password, confirm a new email).
 * Only a SHA-256 hash of each token is stored, so a database leak reveals no
 * usable links. Using a token deletes it; MongoDB deletes expired ones.
 */
const accountTokenSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true },
    purpose: { type: String, enum: TOKEN_PURPOSES, required: true },
    tokenHash: { type: String, required: true, unique: true },
    /**
     * The address the link was sent to. A link only works while it still
     * matches the account (or, for change_email, is the address to switch to).
     */
    email: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// One live link per user and purpose: issuing a new one deletes the old.
accountTokenSchema.index({ userId: 1, purpose: 1 });
accountTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type AccountToken = InferSchemaType<typeof accountTokenSchema>;
export const AccountTokenModel = model('AccountToken', accountTokenSchema);
