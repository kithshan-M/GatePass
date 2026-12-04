import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

/** Languages the web app is translated into. */
export const LOCALES = ['en', 'si', 'ta'] as const;
export type Locale = (typeof LOCALES)[number];

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    passwordHash: { type: String, required: true, select: false },
    /** When the user proved they own `email`; null until then. Reset on email change. */
    emailVerifiedAt: { type: Date, default: null },
    /** The language they chose for the web app; null means "follow the browser". */
    locale: { type: String, enum: LOCALES, default: null },

    // --- Two-step sign-in (an authenticator app) ---------------------------------
    /** When two-step sign-in was turned on; null while it is off. */
    twoFactorEnabledAt: { type: Date, default: null },
    /** The authenticator key, encrypted (see lib/secretBox). */
    twoFactorSecret: { type: String, default: null, select: false },
    /** A key being set up, until the first code from it confirms the app has it. */
    twoFactorPendingSecret: { type: String, default: null, select: false },
    twoFactorPendingAt: { type: Date, default: null, select: false },
    /** The last time step whose code was accepted: each code works once. */
    twoFactorLastStep: { type: Number, default: 0, select: false },
    /** SHA-256 hashes of unused recovery codes. */
    recoveryCodeHashes: { type: [String], default: [], select: false },

    /** Set when the account was deleted; its personal details are gone by then. */
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export type User = InferSchemaType<typeof userSchema>;
export type UserDocument = HydratedDocument<User>;
export const UserModel = model('User', userSchema);

export function toPublicUser(user: UserDocument) {
  return {
    id: user._id.toString(),
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerifiedAt != null,
    twoFactorEnabled: user.twoFactorEnabledAt != null,
    locale: (user.locale ?? null) as Locale | null,
    createdAt: user.createdAt,
  };
}
export type PublicUser = ReturnType<typeof toPublicUser>;

/**
 * Accounts created before email verification existed (no `emailVerifiedAt`
 * field at all) count as verified from their sign-up date, so existing users
 * aren't suddenly blocked from buying. Idempotent; runs at startup.
 */
export async function backfillEmailVerification(): Promise<number> {
  const result = await UserModel.updateMany(
    { emailVerifiedAt: { $exists: false } },
    [{ $set: { emailVerifiedAt: { $ifNull: ['$createdAt', '$$NOW'] } } }],
    { updatePipeline: true },
  );
  return result.modifiedCount;
}
