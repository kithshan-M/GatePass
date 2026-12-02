import type { CookieOptions, Response } from 'express';
import type { IssuedTokens } from './auth.service.js';

export const ACCESS_COOKIE = 'gp_access';
export const REFRESH_COOKIE = 'gp_refresh';
/**
 * Readable by JavaScript and holds no secret, only "1". It tells the web app a
 * session may exist, so signed-out visitors don't trigger a /auth/me + refresh
 * round trip (and two 401s) on every page load. Authorization never relies on it.
 */
export const SESSION_HINT_COOKIE = 'gp_session';
/** The refresh token is only ever sent to the auth endpoints that need it. */
const REFRESH_PATH = '/api/v1/auth';

export interface CookieSettings {
  secure: boolean;
  accessTtlSeconds: number;
}

function base(settings: CookieSettings): CookieOptions {
  return { httpOnly: true, secure: settings.secure, sameSite: 'lax' };
}

export function setAuthCookies(
  res: Response,
  tokens: IssuedTokens,
  settings: CookieSettings,
): void {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...base(settings),
    path: '/',
    maxAge: settings.accessTtlSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...base(settings),
    path: REFRESH_PATH,
    expires: tokens.refreshExpiresAt,
  });
  res.cookie(SESSION_HINT_COOKIE, '1', {
    ...base(settings),
    httpOnly: false,
    path: '/',
    expires: tokens.refreshExpiresAt,
  });
}

export function clearAuthCookies(res: Response, settings: CookieSettings): void {
  res.clearCookie(ACCESS_COOKIE, { ...base(settings), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...base(settings), path: REFRESH_PATH });
  res.clearCookie(SESSION_HINT_COOKIE, { ...base(settings), httpOnly: false, path: '/' });
}
