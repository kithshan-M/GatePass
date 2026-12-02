import { z } from 'zod';
import { singleLine } from '../../lib/validation.js';

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const registerSchema = z.object({
  email,
  name: singleLine(1, 100),
  // Length over composition rules (NIST SP 800-63B). Upper bound keeps hashing cheap.
  password: z.string().min(10, 'must be at least 10 characters').max(128),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1).max(128),
});
