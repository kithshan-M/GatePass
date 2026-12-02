import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    MONGO_URI: z
      .url({ protocol: /^mongodb(\+srv)?$/ })
      .default('mongodb://localhost:27017/gatepass'),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://localhost:6380'),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      ),

    /** HMAC secret for signing access tokens. Generate with `openssl rand -base64 48`. */
    JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    /** How long seats stay reserved for a shopper, from their first pick. */
    HOLD_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
    /** Defaults to true in production. Must be false for plain-HTTP local setups. */
    COOKIE_SECURE: booleanString.optional(),
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
  }));

export type Config = z.infer<typeof envSchema>;

/**
 * Parses and validates environment variables. Throws with a readable
 * message listing every invalid variable so the process fails fast at boot.
 */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return result.data;
}
