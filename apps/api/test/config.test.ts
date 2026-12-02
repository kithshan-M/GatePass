import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    const config = loadConfig({});
    expect(config.PORT).toBe(4000);
    expect(config.NODE_ENV).toBe('development');
    expect(config.CORS_ORIGINS).toEqual(['http://localhost:5173']);
  });

  it('coerces and splits values', () => {
    const config = loadConfig({ PORT: '8080', CORS_ORIGINS: 'https://a.com, https://b.com' });
    expect(config.PORT).toBe(8080);
    expect(config.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
  });

  it('accepts mongodb+srv and rediss URLs but rejects other protocols', () => {
    expect(() =>
      loadConfig({
        MONGO_URI: 'mongodb+srv://u:p@cluster.example.net/db',
        REDIS_URL: 'rediss://h:6380',
      }),
    ).not.toThrow();
    expect(() => loadConfig({ MONGO_URI: 'http://localhost:27017' })).toThrowError(/MONGO_URI/);
    expect(() => loadConfig({ REDIS_URL: 'http://localhost:6379' })).toThrowError(/REDIS_URL/);
  });

  it('reports every invalid variable', () => {
    expect(() => loadConfig({ PORT: 'abc', MONGO_URI: 'not-a-url' })).toThrowError(
      /PORT[\s\S]*MONGO_URI|MONGO_URI[\s\S]*PORT/,
    );
  });
});
