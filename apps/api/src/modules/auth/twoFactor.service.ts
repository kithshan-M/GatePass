import { createHash, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { AppError, ConflictError, UnauthorizedError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { Mail } from '../../lib/mailer.js';
import type { SecretBox } from '../../lib/secretBox.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import {
  recoveryCodeUsedMail,
  twoFactorDisabledMail,
  twoFactorEnabledMail,
} from '../account/account.emails.js';
import type { AccountJobs } from '../account/account.service.js';
import { UserModel, toPublicUser, type PublicUser } from '../users/user.model.js';
import type { AuthResult, AuthService, ClientMeta } from './auth.service.js';
import { LoginChallengeModel } from './loginChallenge.model.js';
import { hashToken } from './tokens.js';

const MINUTE = 60_000;
const CHALLENGE_TTL_MS = 5 * MINUTE;
const CHALLENGE_ATTEMPTS = 5;
/** Time to scan the QR code and type the first code. */
const SETUP_TTL_MS = 15 * MINUTE;
const RECOVERY_CODE_COUNT = 10;
const ISSUER = 'GatePass';

/** "k7m2q-x9p4w": 50 random bits, easy to read aloud and type. */
function newRecoveryCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
  const bytes = randomBytes(10);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}
const normalizeRecoveryCode = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');
const hashRecoveryCode = (code: string) =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');

export type SecondFactor = 'app' | 'recovery_code';

const wrongCode = () =>
  validationFailed(
    [{ path: 'code', message: 'is incorrect or was already used' }],
    'That code didn’t work',
  );

/**
 * Two-step sign-in with an authenticator app (TOTP), plus single-use
 * recovery codes for a lost phone.
 *
 * - Turning it on needs the password, then a first code from the app, which
 *   proves the app has the key. Every other device is signed out.
 * - Signing in: the password earns a short-lived challenge, and the
 *   challenge plus a code earns a session.
 * - Each app code works once (the last accepted time step is stored), and
 *   each recovery code works once.
 * - The key is stored encrypted; recovery codes only as hashes.
 */
export class TwoFactorService {
  constructor(
    private readonly deps: {
      auth: AuthService;
      box: SecretBox;
      jobs: AccountJobs;
      logger: Logger;
    },
  ) {}

  async status(userId: string) {
    const user = await UserModel.findById(userId).select('+recoveryCodeHashes');
    if (!user) throw new UnauthorizedError();
    return {
      enabled: user.twoFactorEnabledAt != null,
      enabledAt: user.twoFactorEnabledAt,
      recoveryCodesLeft: user.twoFactorEnabledAt ? user.recoveryCodeHashes.length : 0,
    };
  }

  // --- Turning it on and off ---------------------------------------------------------

  /** A new key for the authenticator app, as text and as a QR code. */
  async startSetup(userId: string, password: string) {
    await this.requirePassword(userId, password);
    const user = await UserModel.findById(userId);
    if (!user) throw new UnauthorizedError();
    if (user.twoFactorEnabledAt) throw new ConflictError('Two-step sign-in is already on');

    const secret = generateTotpSecret();
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          twoFactorPendingSecret: this.deps.box.seal(secret),
          twoFactorPendingAt: new Date(),
        },
      },
    );
    const url = otpauthUrl({ secret, account: user.email, issuer: ISSUER });
    return {
      secret,
      otpauthUrl: url,
      qrSvg: await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }),
      expiresAt: new Date(Date.now() + SETUP_TTL_MS),
    };
  }

  /**
   * Confirms the app with its first code and turns two-step sign-in on.
   * Returns the recovery codes (shown once) and a fresh session: every other
   * device is signed out, since none of them passed a second step.
   */
  async enable(
    userId: string,
    code: string,
    meta: ClientMeta,
  ): Promise<AuthResult & { recoveryCodes: string[] }> {
    const user = await UserModel.findById(userId).select(
      '+twoFactorPendingSecret +twoFactorPendingAt',
    );
    if (!user) throw new UnauthorizedError();
    if (user.twoFactorEnabledAt) throw new ConflictError('Two-step sign-in is already on');
    const pending = user.twoFactorPendingSecret;
    const fresh =
      user.twoFactorPendingAt && Date.now() - user.twoFactorPendingAt.getTime() < SETUP_TTL_MS;
    const secret = pending && fresh ? this.deps.box.open(pending) : null;
    if (!pending || !secret) {
      throw new AppError(
        409,
        'SETUP_EXPIRED',
        'Setup timed out. Start again to get a new QR code.',
      );
    }
    const step = verifyTotp(secret, code.trim());
    if (step === null) throw wrongCode();

    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const enabled = await UserModel.updateOne(
      { _id: user._id, twoFactorEnabledAt: null, twoFactorPendingSecret: pending },
      {
        $set: {
          twoFactorEnabledAt: new Date(),
          twoFactorSecret: this.deps.box.seal(secret),
          twoFactorLastStep: step,
          recoveryCodeHashes: recoveryCodes.map(hashRecoveryCode),
          twoFactorPendingSecret: null,
          twoFactorPendingAt: null,
        },
      },
    );
    if (enabled.modifiedCount === 0) {
      throw new ConflictError('Two-step sign-in was changed in another tab. Reload and try again.');
    }

    await this.deps.auth.revokeAllSessions(user._id);
    await this.notify(twoFactorEnabledMail({ to: user.email, name: user.name }));
    return { ...(await this.deps.auth.signIn(user._id, meta)), recoveryCodes };
  }

  /** Needs the password and a current code (or a recovery code). */
  async disable(userId: string, input: { password: string; code: string }): Promise<PublicUser> {
    await this.requireEnabled(userId);
    await this.requirePassword(userId, input.password);
    await this.requireSecondFactor(userId, input.code);
    const user = await UserModel.findByIdAndUpdate(
      userId,
      {
        $set: {
          twoFactorEnabledAt: null,
          twoFactorSecret: null,
          twoFactorLastStep: 0,
          recoveryCodeHashes: [],
        },
      },
      { returnDocument: 'after' },
    );
    if (!user) throw new UnauthorizedError();
    await this.notify(twoFactorDisabledMail({ to: user.email, name: user.name }));
    return toPublicUser(user);
  }

  /** Replaces every recovery code (the old ones stop working). */
  async regenerateRecoveryCodes(userId: string, input: { password: string; code: string }) {
    await this.requireEnabled(userId);
    await this.requirePassword(userId, input.password);
    await this.requireSecondFactor(userId, input.code);
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await UserModel.updateOne(
      { _id: userId, twoFactorEnabledAt: { $ne: null } },
      { $set: { recoveryCodeHashes: recoveryCodes.map(hashRecoveryCode) } },
    );
    return recoveryCodes;
  }

  // --- Signing in --------------------------------------------------------------------

  /** After a correct password: the token the browser trades, with a code, for a session. */
  async issueChallenge(userId: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await LoginChallengeModel.create({
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
    });
    return token;
  }

  async completeChallenge(token: string, code: string, meta: ClientMeta): Promise<AuthResult> {
    const tokenHash = hashToken(token);
    // Each try uses up one attempt, atomically, so parallel guesses can't exceed the limit.
    const challenge = await LoginChallengeModel.findOneAndUpdate(
      { tokenHash, expiresAt: { $gt: new Date() }, attempts: { $lt: CHALLENGE_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    );
    if (!challenge) {
      await LoginChallengeModel.deleteOne({ tokenHash });
      throw new AppError(
        401,
        'CHALLENGE_EXPIRED',
        'This sign-in timed out or had too many wrong codes. Sign in again.',
      );
    }

    const used = await this.verifySecondFactor(challenge.userId.toString(), code);
    if (!used) throw wrongCode();
    await LoginChallengeModel.deleteOne({ _id: challenge._id });

    const result = await this.deps.auth.signIn(challenge.userId, meta);
    if (used === 'recovery_code') {
      const { recoveryCodesLeft } = await this.status(result.user.id);
      await this.notify(
        recoveryCodeUsedMail({
          to: result.user.email,
          name: result.user.name,
          left: recoveryCodesLeft,
        }),
      );
    }
    return result;
  }

  // --- Checking a code ---------------------------------------------------------------

  /**
   * Accepts a current app code (once) or an unused recovery code (used up).
   * Returns which one it was, or null.
   */
  async verifySecondFactor(userId: string, code: string): Promise<SecondFactor | null> {
    const trimmed = code.replace(/\s/g, '');
    if (/^\d{6}$/.test(trimmed)) {
      const user = await UserModel.findById(userId).select('+twoFactorSecret');
      if (!user?.twoFactorEnabledAt || !user.twoFactorSecret) return null;
      const secret = this.deps.box.open(user.twoFactorSecret);
      if (!secret) {
        this.deps.logger.warn(
          { userId },
          'Could not decrypt a two-step key (was DATA_ENCRYPTION_KEY or JWT_ACCESS_SECRET changed?)',
        );
        return null;
      }
      const step = verifyTotp(secret, trimmed);
      if (step === null) return null;
      // Newer than the last accepted code: a code seen once (or an older one) is refused.
      const claimed = await UserModel.updateOne(
        { _id: userId, twoFactorLastStep: { $lt: step } },
        { $set: { twoFactorLastStep: step } },
      );
      return claimed.modifiedCount === 1 ? 'app' : null;
    }
    if (normalizeRecoveryCode(trimmed).length !== 10) return null;
    const used = await UserModel.updateOne(
      {
        _id: userId,
        twoFactorEnabledAt: { $ne: null },
        recoveryCodeHashes: hashRecoveryCode(trimmed),
      },
      { $pull: { recoveryCodeHashes: hashRecoveryCode(trimmed) } },
    );
    return used.modifiedCount === 1 ? 'recovery_code' : null;
  }

  /** For sensitive changes by someone who has two-step sign-in on. */
  async requireSecondFactor(userId: string, code: string | undefined): Promise<void> {
    if (!code) {
      throw validationFailed([
        { path: 'code', message: 'enter a code from your authenticator app' },
      ]);
    }
    if (!(await this.verifySecondFactor(userId, code))) throw wrongCode();
  }

  private async requireEnabled(userId: string) {
    const user = await UserModel.findById(userId).select({ twoFactorEnabledAt: 1 }).lean();
    if (!user) throw new UnauthorizedError();
    if (!user.twoFactorEnabledAt) throw new ConflictError('Two-step sign-in is off');
  }

  private async requirePassword(userId: string, password: string) {
    if (!(await this.deps.auth.checkPassword(userId, password))) {
      throw validationFailed(
        [{ path: 'password', message: 'is incorrect' }],
        'Your password is incorrect',
      );
    }
  }

  private async notify(mail: Mail): Promise<void> {
    try {
      await this.deps.jobs.sendAccountEmail(mail);
    } catch (err) {
      this.deps.logger.error({ err, subject: mail.subject }, 'Could not queue an account notice');
    }
  }
}
