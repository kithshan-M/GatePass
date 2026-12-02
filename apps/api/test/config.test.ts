import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

const required = { JWT_ACCESS_SECRET: 'x'.repeat(32) };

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
    expect(loadConfig({ ...required, NODE_ENV: 'production' }).COOKIE_SECURE).toBe(true);
    expect(loadConfig({ ...required, NODE_ENV: 'development' }).COOKIE_SECURE).toBe(false);
    expect(
      loadConfig({ ...required, NODE_ENV: 'production', COOKIE_SECURE: 'false' }).COOKIE_SECURE,
    ).toBe(false);
  });

  it('reports every invalid variable', () => {
    expect(() => loadConfig({ PORT: 'abc', MONGO_URI: 'not-a-url' })).toThrowError(
      /PORT[\s\S]*MONGO_URI|MONGO_URI[\s\S]*PORT/,
    );
  });
});
