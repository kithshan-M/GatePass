import { Schema, Types, model } from 'mongoose';

/**
 * The step between a correct password and a session, for accounts with
 * two-step sign-in. The browser holds a random token (stored here only as a
 * hash) and trades it, plus a code, for a session. A challenge allows a few
 * tries and lasts five minutes; after that, sign in with the password again.
 */
const loginChallengeSchema = new Schema(
  {
    userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    attempts: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
loginChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const LoginChallengeModel = model('LoginChallenge', loginChallengeSchema);
