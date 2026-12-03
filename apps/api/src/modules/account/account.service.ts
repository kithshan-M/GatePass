import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { AppError, ConflictError, UnauthorizedError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { Mail } from '../../lib/mailer.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import type { AuthResult, AuthService, ClientMeta } from '../auth/auth.service.js';
import { hashToken } from '../auth/tokens.js';
import { UserModel, toPublicUser, type PublicUser } from '../users/user.model.js';
import {
  confirmNewEmailMail,
  emailChangeRequestedMail,
  emailChangedMail,
  passwordChangedMail,
  resetPasswordMail,
  verifyEmailMail,
} from './account.emails.js';
import { AccountTokenModel, type TokenPurpose } from './accountToken.model.js';

/** Account emails go through the notifications queue (retried, never slows a request). */
export interface AccountJobs {
  sendAccountEmail(mail: Mail): Promise<void>;
}

const HOUR = 3_600_000;
/** How long each kind of link works. Reset links are short: they grant the account. */
const LINK_TTL: Record<TokenPurpose, number> = {
  verify_email: 48 * HOUR,
  reset_password: 1 * HOUR,
  change_email: 24 * HOUR,
};
/** Web app pages that receive each link. */
const LINK_PAGE: Record<TokenPurpose, string> = {
  verify_email: 'verify-email',
  reset_password: 'reset-password',
  change_email: 'confirm-email',
};

const invalidLink = () =>
  new AppError(400, 'INVALID_LINK', 'This link is invalid or has expired. Request a new one.');

/**
 * Email verification, password reset and change, email change, and signing
 * out everywhere.
 *
 * Links carry a 256-bit random token after "#" (so it never reaches server
 * logs or Referer headers). Only its hash is stored; using it deletes it, and
 * asking for a new link of the same kind invalidates the previous one.
 */
export class AccountService {
  constructor(
    private readonly deps: {
      auth: AuthService;
      jobs: AccountJobs;
      /** Public web app address, for links in emails. */
      appUrl: string;
      logger: Logger;
    },
  ) {}

  // --- Email verification ---------------------------------------------------------

  /** Emails a verification link, unless the address is already verified. */
  async sendVerification(userId: string): Promise<'sent' | 'already_verified'> {
    const user = await UserModel.findById(userId);
    if (!user) throw new UnauthorizedError();
    if (user.emailVerifiedAt) return 'already_verified';
    const url = await this.issueLink(user._id, 'verify_email', user.email);
    await this.deps.jobs.sendAccountEmail(
      verifyEmailMail({ to: user.email, name: user.name, url }),
    );
    return 'sent';
  }

  async verifyEmail(rawToken: string): Promise<PublicUser> {
    const link = await this.consume(rawToken, 'verify_email');
    // Only while the account still uses the address the link was sent to.
    const owner = { _id: link.userId, email: link.email };
    const user =
      (await UserModel.findOneAndUpdate(
        { ...owner, emailVerifiedAt: null },
        { $set: { emailVerifiedAt: new Date() } },
        { returnDocument: 'after' },
      )) ?? (await UserModel.findOne(owner)); // already verified: fine
    if (!user) throw invalidLink();
    return toPublicUser(user);
  }

  // --- Forgotten password -----------------------------------------------------------

  /**
   * Emails a reset link if an account uses this address. Says nothing either
   * way: the caller always answers the same, so this can't be used to find
   * out who has an account.
   */
  async requestPasswordReset(email: string): Promise<void> {
    const user = await UserModel.findOne({ email });
    if (!user) return;
    try {
      const url = await this.issueLink(user._id, 'reset_password', user.email);
      await this.deps.jobs.sendAccountEmail(
        resetPasswordMail({ to: user.email, name: user.name, url }),
      );
    } catch (err) {
      // An error here must not answer differently from "no such account".
      this.deps.logger.error({ err, userId: user.id }, 'Could not send a password reset email');
    }
  }

  /**
   * Sets a new password from a reset link, signs out every device, and signs
   * this one in. Not with two-step sign-in on: an email link alone mustn't
   * get past the second step, so they sign in with the new password and a code.
   */
  async resetPassword(
    rawToken: string,
    password: string,
    meta: ClientMeta,
  ): Promise<AuthResult | { user: PublicUser; tokens: null }> {
    const link = await this.consume(rawToken, 'reset_password');
    const user = await UserModel.findOne({ _id: link.userId, email: link.email });
    if (!user) throw invalidLink();

    await this.deps.auth.setPassword(user._id, password);
    // Opening the link proved they read this inbox.
    if (!user.emailVerifiedAt) {
      await UserModel.updateOne({ _id: user._id }, { $set: { emailVerifiedAt: new Date() } });
    }
    await this.deps.auth.revokeAllSessions(user._id);
    await this.notify(passwordChangedMail({ to: user.email, name: user.name, how: 'reset' }));
    if (user.twoFactorEnabledAt) return { user: toPublicUser(user), tokens: null };
    return this.deps.auth.signIn(user._id, meta);
  }

  // --- Signed-in changes ------------------------------------------------------------

  /** Changes the password, signs out every other device, and starts a fresh session here. */
  async changePassword(
    userId: string,
    input: { currentPassword: string; newPassword: string },
    meta: ClientMeta,
  ): Promise<AuthResult> {
    await this.requirePassword(userId, input.currentPassword, 'currentPassword');
    if (input.newPassword === input.currentPassword) {
      throw validationFailed([
        { path: 'newPassword', message: 'must be different from your current password' },
      ]);
    }
    const user = await UserModel.findById(userId);
    if (!user) throw new UnauthorizedError();
    await this.deps.auth.setPassword(user._id, input.newPassword);
    await this.deps.auth.revokeAllSessions(user._id);
    await this.notify(passwordChangedMail({ to: user.email, name: user.name, how: 'changed' }));
    return this.deps.auth.signIn(user._id, meta);
  }

  /**
   * Starts an email change: the new address gets a confirmation link, the
   * current one a heads-up. Nothing changes until the link is used.
   */
  async requestEmailChange(
    userId: string,
    input: { password: string; newEmail: string },
  ): Promise<void> {
    await this.requirePassword(userId, input.password, 'password');
    const user = await UserModel.findById(userId);
    if (!user) throw new UnauthorizedError();
    if (input.newEmail === user.email) {
      throw validationFailed([{ path: 'newEmail', message: 'is already your email address' }]);
    }
    if (await UserModel.exists({ email: input.newEmail })) {
      throw new ConflictError('An account with this email already exists');
    }
    const url = await this.issueLink(user._id, 'change_email', input.newEmail);
    await this.deps.jobs.sendAccountEmail(
      confirmNewEmailMail({ to: input.newEmail, name: user.name, url, oldEmail: user.email }),
    );
    await this.notify(
      emailChangeRequestedMail({ to: user.email, name: user.name, newEmail: input.newEmail }),
    );
  }

  async confirmEmailChange(rawToken: string): Promise<PublicUser> {
    const link = await this.consume(rawToken, 'change_email');
    const before = await UserModel.findById(link.userId);
    if (!before) throw invalidLink();
    let user;
    try {
      // The new address is verified: the link was opened from its inbox.
      user = await UserModel.findByIdAndUpdate(
        before._id,
        { $set: { email: link.email, emailVerifiedAt: new Date() } },
        { returnDocument: 'after' },
      );
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ConflictError('Another account started using this email address in the meantime');
      }
      throw err;
    }
    if (!user) throw invalidLink();
    // Links sent to the old address no longer apply.
    await AccountTokenModel.deleteMany({ userId: user._id, purpose: { $ne: 'change_email' } });
    await this.notify(
      emailChangedMail({ to: before.email, name: user.name, newEmail: user.email }),
    );
    return toPublicUser(user);
  }

  async logoutEverywhere(userId: string): Promise<void> {
    await this.deps.auth.revokeAllSessions(userId);
  }

  // --- Links ------------------------------------------------------------------------

  private async issueLink(
    userId: Types.ObjectId,
    purpose: TokenPurpose,
    email: string,
  ): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    // Only the newest link of each kind works.
    await AccountTokenModel.deleteMany({ userId, purpose });
    await AccountTokenModel.create({
      userId,
      purpose,
      email,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + LINK_TTL[purpose]),
    });
    return `${this.deps.appUrl.replace(/\/+$/, '')}/${LINK_PAGE[purpose]}#token=${token}`;
  }

  /** Deletes and returns the link's record, so each link works exactly once. */
  private async consume(rawToken: string, purpose: TokenPurpose) {
    const link = await AccountTokenModel.findOneAndDelete({
      tokenHash: hashToken(rawToken),
      purpose,
      expiresAt: { $gt: new Date() },
    });
    if (!link) throw invalidLink();
    return link;
  }

  private async requirePassword(userId: string, password: string, field: string) {
    if (!(await this.deps.auth.checkPassword(userId, password))) {
      throw validationFailed(
        [{ path: field, message: 'is incorrect' }],
        'Your password is incorrect',
      );
    }
  }

  /** Security notices: a failure to send one is logged, never fails the change itself. */
  private async notify(mail: Mail): Promise<void> {
    try {
      await this.deps.jobs.sendAccountEmail(mail);
    } catch (err) {
      this.deps.logger.error({ err, subject: mail.subject }, 'Could not queue an account notice');
    }
  }
}
