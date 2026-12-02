import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

const required = { JWT_ACCESS_SECRET: 'x'.repeat(32), TICKET_SIGNING_SECRET: 't'.repeat(32) };
const stripeKeys = {
  STRIPE_SECRET_KEY: 'sk_test_123',
  STRIPE_PUBLISHABLE_KEY: 'pk_test_123',
  STRIPE_WEBHOOK_SECRET: 'whsec_123',
};
/** Production needs real payments and email configured. */
const production = {
  ...required,
  ...stripeKeys,
  SMTP_URL: 'smtp://mail.example.com:587',
  NODE_ENV: 'production',
};

describe('loadConfig', () => {
  it('applies defaults', () => {
    const config = loadConfig(required);
    expect(config.PORT).toBe(4000);
    expect(config.NODE_ENV).toBe('development');
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:5173']);
  });

  it('coerces and splits values', () => {
    const config = loadConfig({
      ...required,
      PORT: '8080',
      CORS_ORIGINS: 'https://a.com, https://b.com',
    });
    expect(config.PORT).toBe(8080);
    expect(config.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
  });

  it('accepts mongodb+srv and rediss URLs but rejects other protocols', () => {
    expect(() =>
      loadConfig({
        ...required,
        MONGO_URI: 'mongodb+srv://u:p@cluster.example.net/db',
        REDIS_URL: 'rediss://h:6380',
      }),
    ).not.toThrow();
    expect(() => loadConfig({ ...required, MONGO_URI: 'http://localhost:27017' })).toThrowError(
      /MONGO_URI/,
    );
    expect(() => loadConfig({ ...required, REDIS_URL: 'http://localhost:6379' })).toThrowError(
      /REDIS_URL/,
    );
  });

  it('requires a long enough JWT secret', () => {
    expect(() => loadConfig({})).toThrowError(/JWT_ACCESS_SECRET/);
    expect(() => loadConfig({ JWT_ACCESS_SECRET: 'short' })).toThrowError(/at least 32/);
  });

  it('defaults COOKIE_SECURE from NODE_ENV and honours an explicit value', () => {
    expect(loadConfig({ ...production }).COOKIE_SECURE).toBe(true);
    expect(loadConfig({ ...required, NODE_ENV: 'development' }).COOKIE_SECURE).toBe(false);
    expect(loadConfig({ ...production, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(false);
  });

  it('simulates payments without Stripe keys, and uses Stripe when they are set', () => {
    expect(loadConfig(required).PAYMENT_PROVIDER).toBe('simulated');
    expect(loadConfig({ ...required, ...stripeKeys }).PAYMENT_PROVIDER).toBe('stripe');
  });

  it('requires every Stripe key when Stripe is chosen', () => {
    expect(() => loadConfig({ ...required, PAYMENT_PROVIDER: 'stripe' })).toThrowError(
      /STRIPE_SECRET_KEY[\s\S]*STRIPE_PUBLISHABLE_KEY[\s\S]*STRIPE_WEBHOOK_SECRET/,
    );
    expect(() => loadConfig({ ...required, STRIPE_SECRET_KEY: 'sk_test_x' })).toThrowError(
      /STRIPE_PUBLISHABLE_KEY/,
    );
    expect(() => loadConfig({ ...required, STRIPE_SECRET_KEY: 'not-a-key' })).toThrowError(
      /sk_test_/,
    );
  });

  it('refuses simulated payments in production unless explicitly allowed', () => {
    const {
      STRIPE_SECRET_KEY: _s,
      STRIPE_PUBLISHABLE_KEY: _p,
      STRIPE_WEBHOOK_SECRET: _w,
      ...noStripe
    } = production;
    expect(() => loadConfig(noStripe)).toThrowError(
      /simulated payments are not allowed in production/,
    );
    expect(loadConfig({ ...noStripe, ALLOW_SIMULATED_PAYMENTS: 'true' }).PAYMENT_PROVIDER).toBe(
      'simulated',
    );
  });

  it('requires a long enough ticket signing secret', () => {
    expect(() => loadConfig({ JWT_ACCESS_SECRET: 'x'.repeat(32) })).toThrowError(
      /TICKET_SIGNING_SECRET/,
    );
    expect(() => loadConfig({ ...required, TICKET_SIGNING_SECRET: 'short' })).toThrowError(
      /TICKET_SIGNING_SECRET: must be at least 32/,
    );
  });

  it('needs an SMTP server in production but not in development', () => {
    const { SMTP_URL: _smtp, ...noSmtp } = production;
    expect(() => loadConfig(noSmtp)).toThrowError(/SMTP_URL: required in production/);
    expect(loadConfig(required).SMTP_URL).toBeUndefined();
    expect(loadConfig(required).APP_URL).toBe('http://localhost:5173');
    expect(() => loadConfig({ ...required, SMTP_URL: 'http://mail' })).toThrowError(/SMTP_URL/);
  });

  it('reports every invalid variable', () => {
    expect(() => loadConfig({ PORT: 'abc', MONGO_URI: 'not-a-url' })).toThrowError(
      /PORT[\s\S]*MONGO_URI|MONGO_URI[\s\S]*PORT/,
    );
  });
});
