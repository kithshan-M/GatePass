import { z } from 'zod';
import { objectId, singleLine } from '../../lib/validation.js';
import { email } from '../auth/auth.schemas.js';
import { ROLES } from './roles.js';

const slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(48)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'use lowercase letters, numbers and single hyphens');

export const createOrgSchema = z.object({
  name: singleLine(2, 100),
  slug: slug.optional(),
});

export const updateOrgSchema = z
  .object({ name: singleLine(2, 100), requireTwoFactor: z.boolean() })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'provide at least one field');

export const addMemberSchema = z.object({
  email,
  role: z.enum(ROLES),
});

export const changeRoleSchema = z.object({ role: z.enum(ROLES) });

export const memberParamsSchema = z.object({ userId: objectId });
