import { z } from 'zod';
import { objectId } from '../../lib/validation.js';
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
  name: z.string().trim().min(2).max(100),
  slug: slug.optional(),
});

export const updateOrgSchema = z
  .object({ name: z.string().trim().min(2).max(100) })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'provide at least one field');

export const addMemberSchema = z.object({
  email,
  role: z.enum(ROLES),
});

export const changeRoleSchema = z.object({ role: z.enum(ROLES) });

export const memberParamsSchema = z.object({ userId: objectId });
