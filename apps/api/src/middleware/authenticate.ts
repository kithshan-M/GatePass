import type { RequestHandler } from 'express';
import { UnauthorizedError } from '../lib/errors.js';
import { ACCESS_COOKIE } from '../modules/auth/cookies.js';
import type { AccessTokenSigner } from '../modules/auth/tokens.js';

/**
 * Sets `req.auth` when a valid access-token cookie is present, and lets every
 * request through either way. Lets per-user rate limits run before routing.
 */
export function createIdentify(signer: AccessTokenSigner): RequestHandler {
  return async (req, _res, next) => {
    const token: unknown = req.cookies?.[ACCESS_COOKIE];
    const userId = typeof token === 'string' && token ? await signer.verify(token) : null;
    if (userId) req.auth = { userId };
    next();
  };
}

/** Verifies the access-token cookie and sets `req.auth`. Responds 401 otherwise. */
export function createAuthenticate(signer: AccessTokenSigner): RequestHandler {
  return async (req, _res, next) => {
    const token: unknown = req.cookies?.[ACCESS_COOKIE];
    const userId = typeof token === 'string' && token ? await signer.verify(token) : null;
    if (!userId) throw new UnauthorizedError();
    req.auth = { userId };
    next();
  };
}
