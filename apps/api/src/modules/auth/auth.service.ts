import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { ConflictError, UnauthorizedError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { getDummyHash, hashPassword, verifyPassword } from '../../lib/password.js';
import { UserModel, toPublicUser, type Locale, type PublicUser } from '../users/user.model.js';
import { SessionModel } from './session.model.js';
import { generateRefreshToken, hashToken, type AccessTokenSigner } from './tokens.js';

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface AuthResult {
  user: PublicUser;
  tokens: IssuedTokens;
}

/** A correct password for an account with two-step sign-in: a code comes next. */
export interface SecondStepNeeded {
  twoFactorUserId: string;
}

export interface ClientMeta {
  userAgent?: string;
}

export class AuthService {
  constructor(
    private readonly signer: AccessTokenSigner,
    private readonly refreshTtlDays: number,
    private readonly logger: Logger,
  ) {}

  async register(
    input: { email: string; name: string; password: string },
    meta: ClientMeta = {},
  ): Promise<AuthResult> {
    const passwordHash = await hashPassword(input.password);
    try {
      const user = await UserModel.create({ email: input.email, name: input.name, passwordHash });
      return { user: toPublicUser(user), tokens: await this.startSession(user._id, meta) };
    } catch (err) {
      if (isDuplicateKeyError(err))
        throw new ConflictError('An account with this email already exists');
      throw err;
    }
  }

  async login(
    input: { email: string; password: string },
    meta: ClientMeta = {},
  ): Promise<AuthResult | SecondStepNeeded> {
    const user = await UserModel.findOne({ email: input.email }).select('+passwordHash');
    // Always run a hash comparison so response time does not reveal whether the email exists.
    const valid = await verifyPassword(
      input.password,
      user?.passwordHash ?? (await getDummyHash()),
    );
    if (!user || !valid) throw new UnauthorizedError('Invalid email or password');
    if (user.twoFactorEnabledAt) return { twoFactorUserId: user._id.toString() };
    return { user: toPublicUser(user), tokens: await this.startSession(user._id, meta) };
  }

  /**
   * Exchanges a refresh token for a new pair. The presented token is revoked
   * atomically, so it can be used exactly once. Presenting an already-revoked
   * token means it was copied: the whole session family is revoked.
   */
  async refresh(rawToken: string, meta: ClientMeta = {}): Promise<AuthResult> {
    const tokenHash = hashToken(rawToken);
    const now = new Date();

    const session = await SessionModel.findOneAndUpdate(
      { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
      { $set: { revokedAt: now } },
    );

    if (!session) {
      const reused = await SessionModel.findOne({ tokenHash, revokedAt: { $ne: null } });
      if (reused) {
        await this.revokeFamily(reused.familyId);
        this.logger.warn(
          { userId: reused.userId.toString(), familyId: reused.familyId },
          'Refresh token reuse detected; session family revoked',
        );
      }
      throw new UnauthorizedError('Session expired, please sign in again');
    }

    const user = await UserModel.findById(session.userId);
    if (!user) {
      await this.revokeFamily(session.familyId);
      throw new UnauthorizedError('Session expired, please sign in again');
    }

    return {
      user: toPublicUser(user),
      tokens: await this.issueTokens(user._id, session.familyId, meta),
    };
  }

  /** Ends this device's session. Unknown or already-revoked tokens are ignored. */
  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken) return;
    const session = await SessionModel.findOne({ tokenHash: hashToken(rawToken) });
    if (session) await this.revokeFamily(session.familyId);
  }

  async getUser(userId: string): Promise<PublicUser> {
    const user = await UserModel.findById(userId);
    // A deleted account's last access token (good for up to 15 minutes) gets nothing.
    if (!user || user.deletedAt) throw new UnauthorizedError();
    return toPublicUser(user);
  }

  /** Starts a new session for a user who proved who they are another way (e.g. a reset link). */
  async signIn(userId: Types.ObjectId | string, meta: ClientMeta = {}): Promise<AuthResult> {
    const user = await UserModel.findById(userId);
    if (!user || user.deletedAt) throw new UnauthorizedError();
    return { user: toPublicUser(user), tokens: await this.startSession(user._id, meta) };
  }

  /** True when `password` is the user's current password. */
  async checkPassword(userId: string, password: string): Promise<boolean> {
    const user = await UserModel.findById(userId).select('+passwordHash');
    // Hash even for a missing user, like login, so timing reveals nothing.
    const valid = await verifyPassword(password, user?.passwordHash ?? (await getDummyHash()));
    return user !== null && valid;
  }

  async setLocale(userId: string, locale: Locale | null): Promise<PublicUser> {
    const user = await UserModel.findOneAndUpdate(
      { _id: userId, deletedAt: null },
      { $set: { locale } },
      { returnDocument: 'after' },
    );
    if (!user) throw new UnauthorizedError();
    return toPublicUser(user);
  }

  async setPassword(userId: Types.ObjectId | string, password: string): Promise<void> {
    const passwordHash = await hashPassword(password);
    await UserModel.updateOne({ _id: userId }, { $set: { passwordHash } });
  }

  /**
   * Signs the user out on every device: no refresh token of theirs works any
   * more. Access tokens already issued stay valid until they expire (at most
   * ACCESS_TOKEN_TTL_SECONDS, 15 minutes by default).
   */
  async revokeAllSessions(userId: Types.ObjectId | string): Promise<void> {
    await SessionModel.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date() } });
  }

  private startSession(userId: Types.ObjectId, meta: ClientMeta): Promise<IssuedTokens> {
    return this.issueTokens(userId, randomUUID(), meta);
  }

  private async issueTokens(
    userId: Types.ObjectId,
    familyId: string,
    meta: ClientMeta,
  ): Promise<IssuedTokens> {
    const refreshToken = generateRefreshToken();
    const refreshExpiresAt = new Date(Date.now() + this.refreshTtlDays * 24 * 60 * 60 * 1000);
    await SessionModel.create({
      userId,
      familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: refreshExpiresAt,
      userAgent: meta.userAgent?.slice(0, 512),
    });
    return {
      accessToken: await this.signer.sign(userId.toString()),
      refreshToken,
      refreshExpiresAt,
    };
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await SessionModel.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  }
}
