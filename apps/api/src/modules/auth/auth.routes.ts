import { Router, type Request } from 'express';
import { UnauthorizedError } from '../../lib/errors.js';
import type { RequestHandler } from 'express';
import { MembershipModel } from '../orgs/membership.model.js';
import { loginSchema, registerSchema } from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import {
  REFRESH_COOKIE,
  clearAuthCookies,
  setAuthCookies,
  type CookieSettings,
} from './cookies.js';

const meta = (req: Request) => ({ userAgent: req.get('user-agent') });

export function authRouter(
  auth: AuthService,
  cookies: CookieSettings,
  authenticate: RequestHandler,
): Router {
  const router = Router();

  router.post('/register', async (req, res) => {
    const input = registerSchema.parse(req.body);
    const { user, tokens } = await auth.register(input, meta(req));
    setAuthCookies(res, tokens, cookies);
    res.status(201).json({ user });
  });

  router.post('/login', async (req, res) => {
    const input = loginSchema.parse(req.body);
    const { user, tokens } = await auth.login(input, meta(req));
    setAuthCookies(res, tokens, cookies);
    res.json({ user });
  });

  router.post('/refresh', async (req, res) => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    if (typeof token !== 'string' || !token) throw new UnauthorizedError('No session');
    try {
      const { user, tokens } = await auth.refresh(token, meta(req));
      setAuthCookies(res, tokens, cookies);
      res.json({ user });
    } catch (err) {
      clearAuthCookies(res, cookies);
      throw err;
    }
  });

  router.post('/logout', async (req, res) => {
    const token: unknown = req.cookies?.[REFRESH_COOKIE];
    await auth.logout(typeof token === 'string' ? token : undefined);
    clearAuthCookies(res, cookies);
    res.status(204).end();
  });

  /** The signed-in user plus every org they belong to and their role in each. */
  router.get('/me', authenticate, async (req, res) => {
    const userId = req.auth!.userId;
    const user = await auth.getUser(userId);
    const memberships = await MembershipModel.find({ userId })
      .setOptions({ crossTenant: true })
      .populate<{ orgId: { _id: unknown; name: string; slug: string } }>('orgId', 'name slug')
      .lean();
    res.json({
      user,
      memberships: memberships
        .filter((m) => m.orgId)
        .map((m) => ({
          org: { id: String(m.orgId._id), name: m.orgId.name, slug: m.orgId.slug },
          role: m.role,
        })),
    });
  });

  return router;
}
