import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');
/** A PEM block, with literal "\n" escapes turned back into line breaks. */
const pem = z
  .string()
  .transform((v) => v.replace(/\\n/g, '\n'))
  .refine((v) => v.includes('-----BEGIN '), 'must be a PEM block (-----BEGIN ...)');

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
    /**
     * HMAC secret for signing ticket QR codes. Changing it invalidates every
     * issued ticket, so keep it stable. Generate with `openssl rand -base64 48`.
     */
    TICKET_SIGNING_SECRET: z.string().min(32, 'must be at least 32 characters'),
    /**
     * Encrypts secrets stored in the database (two-step sign-in keys). Keep it
     * stable: changing it turns two-step sign-in off in practice (only recovery
     * codes would still work). Optional: without it a key is derived from
     * JWT_ACCESS_SECRET, which then must not change either.
     * Generate with `openssl rand -base64 48`.
     */
    DATA_ENCRYPTION_KEY: z.string().min(32, 'must be at least 32 characters').optional(),

    /** Public address of the web app, for links in emails. */
    APP_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:5173'),
    /**
     * Where to send email, e.g. smtp://user:pass@smtp.example.com:587. When
     * unset outside production, emails are only logged.
     */
    SMTP_URL: z.url({ protocol: /^smtps?$/ }).optional(),
    MAIL_FROM: z.string().min(3).default('GatePass <tickets@gatepass.local>'),
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    /** How long seats stay reserved for a shopper, from their first pick. */
    HOLD_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
    /** Extra time a hold gets, once, when its shopper starts checkout. */
    CHECKOUT_GRACE_SECONDS: z.coerce.number().int().min(60).max(1800).default(300),
    /** Defaults to true in production. Must be false for plain-HTTP local setups. */
    COOKIE_SECURE: booleanString.optional(),

    /**
     * 'stripe' needs the STRIPE_* keys. 'simulated' takes no money and is for
     * development only. 'auto' (default) uses Stripe when a secret key is set.
     */
    PAYMENT_PROVIDER: z.enum(['auto', 'stripe', 'payhere', 'simulated']).default('auto'),
    STRIPE_SECRET_KEY: z
      .string()
      .regex(/^sk_(test|live)_/, 'must start with sk_test_ or sk_live_')
      .optional(),
    STRIPE_PUBLISHABLE_KEY: z
      .string()
      .regex(/^pk_(test|live)_/, 'must start with pk_test_ or pk_live_')
      .optional(),
    STRIPE_WEBHOOK_SECRET: z
      .string()
      .regex(/^whsec_/, 'must start with whsec_')
      .optional(),
    /**
     * Signing secret of a Stripe Connect webhook endpoint (events from
     * organizers' accounts, e.g. account.updated), pointed at
     * /api/v1/payments/connect-webhook. Optional: without it, payout status is
     * refreshed whenever an organizer opens their payouts page.
     */
    STRIPE_CONNECT_WEBHOOK_SECRET: z
      .string()
      .regex(/^whsec_/, 'must start with whsec_')
      .optional(),
    /**
     * The platform's cut of each paid order, in basis points (250 = 2.5%),
     * taken from the organizer's share. With Stripe destination charges the
     * platform pays Stripe's processing fees, so set this to at least cover them.
     */
    /**
     * PayHere (Sri Lanka): https://www.payhere.lk → Integrations (merchant ID,
     * and the merchant secret for your domain) and Settings → API Keys (app ID
     * and secret, for refunds and status checks). GatePass collects every
     * payment and pays organizers out by bank transfer.
     */
    PAYHERE_MERCHANT_ID: z.string().trim().min(1).optional(),
    PAYHERE_MERCHANT_SECRET: z.string().trim().min(1).optional(),
    PAYHERE_APP_ID: z.string().trim().min(1).optional(),
    PAYHERE_APP_SECRET: z.string().trim().min(1).optional(),
    /** Which PayHere: 'sandbox' (test cards only) or 'live'. Required with PayHere. */
    PAYHERE_ENV: z.enum(['sandbox', 'live']).optional(),
    /**
     * Where PayHere sends payment notifications. Defaults to APP_URL's
     * /api/v1/payments/payhere/notify; set it to a tunnel when testing the
     * sandbox from a laptop (PayHere can't reach localhost).
     */
    PAYHERE_NOTIFY_URL: z.url({ protocol: /^https?$/ }).optional(),
    /**
     * People who record bank payouts to organizers (when GatePass collects the
     * money, as with PayHere). Comma-separated emails; each must be verified.
     */
    PLATFORM_ADMIN_EMAILS: z
      .string()
      .default('')
      .transform((value) =>
        value
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean),
      ),
    /**
     * Days after an event starts before its money can be paid out, so late
     * refunds still come out of money GatePass holds.
     */
    PAYOUT_DELAY_DAYS: z.coerce.number().int().min(0).max(90).default(3),
    PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(5000).default(0),

    /**
     * Wallet passes. Each wallet is on only when all of its settings are set.
     * PEM values may use literal "\n" for line breaks (one-line env files).
     *
     * Google Wallet: an issuer id and a service account allowed to issue passes.
     */
    GOOGLE_WALLET_ISSUER_ID: z.string().regex(/^\d+$/, 'must be the numeric issuer id').optional(),
    GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: z.email().optional(),
    GOOGLE_WALLET_PRIVATE_KEY: pem.optional(),
    /** Apple Wallet: a Pass Type ID certificate and key, and Apple's WWDR certificate. */
    APPLE_WALLET_PASS_TYPE_ID: z
      .string()
      .regex(/^pass\./, 'must start with pass.')
      .optional(),
    APPLE_WALLET_TEAM_ID: z
      .string()
      .regex(/^[A-Z0-9]{10}$/, 'must be the 10-character team id')
      .optional(),
    APPLE_WALLET_CERT: pem.optional(),
    APPLE_WALLET_KEY: pem.optional(),
    APPLE_WALLET_KEY_PASSPHRASE: z.string().optional(),
    APPLE_WALLET_WWDR_CERT: pem.optional(),

    /**
     * Permits simulated payments in a production build. Only for private
     * production-like setups (the local Docker stack, CI). Never set it on a
     * public deployment.
     */
    ALLOW_SIMULATED_PAYMENTS: booleanString.default(false),
    /**
     * A demo site: every page says payments are test-only and shows the test
     * card to use. Doesn't change what the API does.
     */
    DEMO_MODE: booleanString.default(false),

    /**
     * Rate limiting (Redis). Leave on; turn off only for isolated load tests,
     * which register many users from one address.
     */
    RATE_LIMITS: booleanString.default(true),
    /**
     * Require a verified email address before checkout and before creating an
     * organization. Leave on; turn off only for isolated load tests, whose
     * buyers can't open verification emails.
     */
    EMAIL_VERIFICATION_REQUIRED: booleanString.default(true),
    /** Bearer token for GET /metrics (Prometheus). Unset disables the endpoint. */
    METRICS_TOKEN: z.string().min(16, 'must be at least 16 characters').optional(),
    /**
     * How many reverse proxies sit in front of the API (nginx = 1). The client
     * address, which rate limits key on, is read from X-Forwarded-For only
     * through that many hops. Use 0 if the API is reachable directly;
     * otherwise clients could fake their address and dodge the limits.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),

    /** Run background job workers in this process. Set false when running `start:worker` separately. */
    RUN_WORKERS: booleanString.default(true),
  })
  .transform((env) => ({
    ...env,
    COOKIE_SECURE: env.COOKIE_SECURE ?? env.NODE_ENV === 'production',
    PAYMENT_PROVIDER:
      env.PAYMENT_PROVIDER === 'auto'
        ? env.STRIPE_SECRET_KEY
          ? ('stripe' as const)
          : env.PAYHERE_MERCHANT_ID
            ? ('payhere' as const)
            : ('simulated' as const)
        : env.PAYMENT_PROVIDER,
  }))
  .superRefine((env, ctx) => {
    if (env.PAYMENT_PROVIDER === 'stripe') {
      for (const key of [
        'STRIPE_SECRET_KEY',
        'STRIPE_PUBLISHABLE_KEY',
        'STRIPE_WEBHOOK_SECRET',
      ] as const) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required for Stripe payments' });
      }
    }
    if (env.PAYMENT_PROVIDER === 'payhere') {
      for (const key of [
        'PAYHERE_MERCHANT_ID',
        'PAYHERE_MERCHANT_SECRET',
        'PAYHERE_APP_ID',
        'PAYHERE_APP_SECRET',
        'PAYHERE_ENV',
      ] as const) {
        if (!env[key])
          ctx.addIssue({ code: 'custom', path: [key], message: 'required for PayHere payments' });
      }
      if (env.PLATFORM_ADMIN_EMAILS.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['PLATFORM_ADMIN_EMAILS'],
          message: 'required with PayHere: someone has to record payouts to organizers',
        });
      }
    }
    // Each wallet needs all of its settings, or none.
    const groups: Record<string, (keyof typeof env)[]> = {
      'Google Wallet': [
        'GOOGLE_WALLET_ISSUER_ID',
        'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL',
        'GOOGLE_WALLET_PRIVATE_KEY',
      ],
      'Apple Wallet': [
        'APPLE_WALLET_PASS_TYPE_ID',
        'APPLE_WALLET_TEAM_ID',
        'APPLE_WALLET_CERT',
        'APPLE_WALLET_KEY',
        'APPLE_WALLET_WWDR_CERT',
      ],
    };
    for (const [wallet, names] of Object.entries(groups)) {
      const set = names.filter((n) => env[n]);
      if (set.length > 0 && set.length < names.length) {
        for (const n of names.filter((n) => !env[n])) {
          ctx.addIssue({ code: 'custom', path: [n], message: `needed for ${wallet}` });
        }
      }
    }
    if (env.NODE_ENV === 'production' && !env.SMTP_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'required in production, so tickets can be emailed',
      });
    }
    if (
      env.PAYMENT_PROVIDER === 'simulated' &&
      env.NODE_ENV === 'production' &&
      !env.ALLOW_SIMULATED_PAYMENTS
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['PAYMENT_PROVIDER'],
        message: 'simulated payments are not allowed in production; configure Stripe or PayHere',
      });
    }
  });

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
