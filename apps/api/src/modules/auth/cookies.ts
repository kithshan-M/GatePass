import type { CookieOptions, Response } from 'express';
import type { IssuedTokens } from './auth.service.js';

export const ACCESS_COOKIE = 'gp_access';
export const REFRESH_COOKIE = 'gp_refresh';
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
}

export function clearAuthCookies(res: Response, settings: CookieSettings): void {
  res.clearCookie(ACCESS_COOKIE, { ...base(settings), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...base(settings), path: REFRESH_PATH });
}
