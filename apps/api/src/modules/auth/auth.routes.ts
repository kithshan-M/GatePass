import { Router, type Request } from 'express';
import { UnauthorizedError } from '../../lib/errors.js';
import type { RequestHandler } from 'express';
import type { AccountService } from '../account/account.service.js';
import { MembershipModel } from '../orgs/membership.model.js';
import {
  changeEmailSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  linkSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import {
  REFRESH_COOKIE,
  clearAuthCookies,
  setAuthCookies,
  type CookieSettings,
} from './cookies.js';

const meta = (req: Request) => ({ userAgent: req.get('user-agent') });

/**
 *   POST /register                   create an account (and email a verification link)
 *   POST /login | /refresh | /logout
 *   GET  /me                         the signed-in user and their organizations
 *
 *   POST /password/forgot            email a reset link (same answer whether or not the account exists)
 *   POST /password/reset             set a new password from a reset link; signs out everywhere
 *   POST /password/change            signed in; needs the current password
 *   POST /email/verify               confirm the address from a verification link
 *   POST /email/verify/resend        signed in; send the verification link again
 *   POST /email/change               signed in; needs the password; emails a link to the new address
 *   POST /email/change/confirm       switch to the new address from that link
 *   POST /logout-everywhere          signed in; end every session on every device
 */
export function authRouter(
  auth: AuthService,
  account: AccountService,
  cookies: CookieSettings,
  authenticate: RequestHandler,
): Router {
  const router = Router();

  router.post('/register', async (req, res) => {
    const input = registerSchema.parse(req.body);
    const { user, tokens } = await auth.register(input, meta(req));
    setAuthCookies(res, tokens, cookies);
    // The account exists either way; if the email can't be queued, the user resends it.
    await account.sendVerification(user.id).catch((err: unknown) => {
      req.log?.error({ err, userId: user.id }, 'Could not send the verification email');
    });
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

  // --- Forgotten password -------------------------------------------------------------

  router.post('/password/forgot', async (req, res) => {
    const { email } = forgotPasswordSchema.parse(req.body);
    await account.requestPasswordReset(email);
    res.status(202).json({
      message: 'If an account uses that address, we have emailed it a link to reset the password.',
    });
  });

  router.post('/password/reset', async (req, res) => {
    const { token, password } = resetPasswordSchema.parse(req.body);
    const { user, tokens } = await account.resetPassword(token, password, meta(req));
    setAuthCookies(res, tokens, cookies);
    res.json({ user });
  });

  // --- Email verification -------------------------------------------------------------

  router.post('/email/verify', async (req, res) => {
    const { token } = linkSchema.parse(req.body);
    res.json({ user: await account.verifyEmail(token) });
  });

  router.post('/email/verify/resend', authenticate, async (req, res) => {
    const status = await account.sendVerification(req.auth!.userId);
    res.status(status === 'sent' ? 202 : 200).json({ status });
  });

  // --- Signed-in account changes ------------------------------------------------------

  router.post('/password/change', authenticate, async (req, res) => {
    const input = changePasswordSchema.parse(req.body);
    const { user, tokens } = await account.changePassword(req.auth!.userId, input, meta(req));
    // A fresh session for this device; every other device is signed out.
    setAuthCookies(res, tokens, cookies);
    res.json({ user });
  });

  router.post('/email/change', authenticate, async (req, res) => {
    const input = changeEmailSchema.parse(req.body);
    await account.requestEmailChange(req.auth!.userId, input);
    res.status(202).json({ pendingEmail: input.newEmail });
  });

  router.post('/email/change/confirm', async (req, res) => {
    const { token } = linkSchema.parse(req.body);
    res.json({ user: await account.confirmEmailChange(token) });
  });

  router.post('/logout-everywhere', authenticate, async (req, res) => {
    await account.logoutEverywhere(req.auth!.userId);
    clearAuthCookies(res, cookies);
    res.status(204).end();
  });

  return router;
}
