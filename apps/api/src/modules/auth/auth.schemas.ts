import { z } from 'zod';
import { singleLine } from '../../lib/validation.js';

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
