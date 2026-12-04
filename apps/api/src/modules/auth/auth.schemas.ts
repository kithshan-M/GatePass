import { z } from 'zod';
import { singleLine } from '../../lib/validation.js';
import { LOCALES } from '../users/user.model.js';

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

// Length over composition rules (NIST SP 800-63B). Upper bound keeps hashing cheap.
export const newPassword = z.string().min(10, 'must be at least 10 characters').max(128);
/** A password being checked, not chosen: any non-empty value within the hashing bound. */
const existingPassword = z.string().min(1).max(128);
/** Account links carry 32 random bytes as base64url (43 characters). */
const linkToken = z.string().regex(/^[A-Za-z0-9_-]{20,128}$/, 'is not a valid link');

export const registerSchema = z.object({
  email,
  name: singleLine(1, 100),
  password: newPassword,
});

export const loginSchema = z.object({
  email,
  password: existingPassword,
});

export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ token: linkToken, password: newPassword });
export const linkSchema = z.object({ token: linkToken });
export const changePasswordSchema = z.object({
  currentPassword: existingPassword,
  newPassword,
});
export const changeEmailSchema = z.object({ password: existingPassword, newEmail: email });

/** An authenticator-app code (6 digits) or a recovery code ("k7m2q-x9p4w"). */
const secondFactorCode = z.string().trim().min(6).max(20);
export const challengeSchema = z.object({ challenge: linkToken, code: secondFactorCode });
export const passwordOnlySchema = z.object({ password: existingPassword });
export const enableTwoFactorSchema = z.object({ code: secondFactorCode });
export const passwordAndCodeSchema = z.object({
  password: existingPassword,
  code: secondFactorCode,
});
export const deleteAccountSchema = z.object({
  password: existingPassword,
  /** Required when two-step sign-in is on. */
  code: secondFactorCode.optional(),
});
export const updateMeSchema = z.object({ locale: z.enum(LOCALES).nullable() });
