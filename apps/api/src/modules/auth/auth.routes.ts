import { Router, type Request } from 'express';
import { UnauthorizedError } from '../../lib/errors.js';
import type { RequestHandler } from 'express';
import type { AccountService } from '../account/account.service.js';
import { MembershipModel } from '../orgs/membership.model.js';
import type { PrivacyService } from '../privacy/privacy.service.js';
import {
  challengeSchema,
  changeEmailSchema,
  changePasswordSchema,
  deleteAccountSchema,
  enableTwoFactorSchema,
  passwordAndCodeSchema,
  passwordOnlySchema,
  updateMeSchema,
  forgotPasswordSchema,
  linkSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import type { TwoFactorService } from './twoFactor.service.js';
import { isPlatformAdmin } from '../../middleware/requirePlatformAdmin.js';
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
 *   PATCH /me                        signed in; { locale } for the web app's language
 *
 *   Two-step sign-in (an authenticator app):
 *   POST /login                      with it on, answers { twoFactorRequired, challenge } and no session
 *   POST /login/two-factor           { challenge, code }: the code (or a recovery code) completes sign-in
 *   GET  /two-factor                 signed in; on or off, recovery codes left
 *   POST /two-factor/setup           { password }: a new key and its QR code
 *   POST /two-factor/enable          { code }: confirms the app; returns recovery codes, signs out other devices
 *   POST /two-factor/disable         { password, code }
 *   POST /two-factor/recovery-codes  { password, code }: new codes replace the old
 *
 *   Personal data:
 *   GET  /account/export             everything held about the account, as a JSON download
 *   GET  /account/deletion           what would block deleting the account, what would be lost
 *   POST /account/delete             { password, code? }: delete the account and sign out
 */
export function authRouter(
  auth: AuthService,
  account: AccountService,
  cookies: CookieSettings,
  authenticate: RequestHandler,
  twoFactor: TwoFactorService,
  privacy: PrivacyService,
  options: { platformAdminEmails: readonly string[] } = { platformAdminEmails: [] },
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
    const outcome = await auth.login(input, meta(req));
    if ('twoFactorUserId' in outcome) {
      // No session yet: the challenge plus a code earns one.
      const challenge = await twoFactor.issueChallenge(outcome.twoFactorUserId);
      res.json({ twoFactorRequired: true, challenge });
      return;
    }
    setAuthCookies(res, outcome.tokens, cookies);
    res.json({ user: outcome.user });
  });

  router.post('/login/two-factor', async (req, res) => {
    const { challenge, code } = challengeSchema.parse(req.body);
    const { user, tokens } = await twoFactor.completeChallenge(challenge, code, meta(req));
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
      // GatePass's own staff: the web app shows them the admin pages.
      platformAdmin: await isPlatformAdmin(userId, options.platformAdminEmails),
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
    if (!tokens) {
      // Two-step sign-in is on: they sign in with the new password and a code.
      res.json({ user, twoFactorRequired: true });
      return;
    }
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

  router.patch('/me', authenticate, async (req, res) => {
    const { locale } = updateMeSchema.parse(req.body);
    res.json({ user: await auth.setLocale(req.auth!.userId, locale) });
  });

  // --- Two-step sign-in ---------------------------------------------------------------

  router.get('/two-factor', authenticate, async (req, res) => {
    res.json(await twoFactor.status(req.auth!.userId));
  });

  router.post('/two-factor/setup', authenticate, async (req, res) => {
    const { password } = passwordOnlySchema.parse(req.body);
    res
      .set('Cache-Control', 'no-store')
      .json(await twoFactor.startSetup(req.auth!.userId, password));
  });

  router.post('/two-factor/enable', authenticate, async (req, res) => {
    const { code } = enableTwoFactorSchema.parse(req.body);
    const { user, tokens, recoveryCodes } = await twoFactor.enable(
      req.auth!.userId,
      code,
      meta(req),
    );
    setAuthCookies(res, tokens, cookies);
    res.set('Cache-Control', 'no-store').json({ user, recoveryCodes });
  });

  router.post('/two-factor/disable', authenticate, async (req, res) => {
    const input = passwordAndCodeSchema.parse(req.body);
    res.json({ user: await twoFactor.disable(req.auth!.userId, input) });
  });

  router.post('/two-factor/recovery-codes', authenticate, async (req, res) => {
    const input = passwordAndCodeSchema.parse(req.body);
    res
      .set('Cache-Control', 'no-store')
      .json({ recoveryCodes: await twoFactor.regenerateRecoveryCodes(req.auth!.userId, input) });
  });

  // --- Personal data ------------------------------------------------------------------

  router.get('/account/export', authenticate, async (req, res) => {
    const data = await privacy.export(req.auth!.userId);
    const day = new Date().toISOString().slice(0, 10);
    res
      .set('Content-Disposition', `attachment; filename="gatepass-data-${day}.json"`)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .send(JSON.stringify(data, null, 2));
  });

  router.get('/account/deletion', authenticate, async (req, res) => {
    res.json(await privacy.deletionCheck(req.auth!.userId));
  });

  router.post('/account/delete', authenticate, async (req, res) => {
    const input = deleteAccountSchema.parse(req.body);
    await privacy.deleteAccount(req.auth!.userId, input);
    clearAuthCookies(res, cookies);
    res.status(204).end();
  });

  return router;
}
