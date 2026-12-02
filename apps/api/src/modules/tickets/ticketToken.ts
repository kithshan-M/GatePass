import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * What a ticket's QR code contains: `GP1.<ticketId>.<signature>`.
 *
 * The signature is HMAC-SHA256 over "GP1.<ticketId>" with a server secret,
 * truncated to 128 bits (plenty against forgery; keeps the QR small). A
 * scanner can reject garbage and forgeries before touching the database, and
 * knowing a ticket's id is not enough to produce a valid code.
 *
 * "GP1" versions the format, so it can change later without breaking
 * tickets already issued.
 */
const VERSION = 'GP1';
const ID = /^[a-f0-9]{24}$/;
const SIG_BYTES = 16;

export class TicketTokens {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (secret.length < 32) throw new Error('Ticket signing secret must be at least 32 characters');
    this.key = Buffer.from(secret, 'utf8');
  }

  private signature(ticketId: string): Buffer {
    return createHmac('sha256', this.key)
      .update(`${VERSION}.${ticketId}`)
      .digest()
      .subarray(0, SIG_BYTES);
  }

  sign(ticketId: string): string {
    if (!ID.test(ticketId)) throw new Error('Invalid ticket id');
    return `${VERSION}.${ticketId}.${this.signature(ticketId).toString('base64url')}`;
  }

  /** The ticket id if the token is genuine, otherwise null. Constant-time comparison. */
  verify(token: string): string | null {
    const parts = token.trim().split('.');
    if (parts.length !== 3) return null;
    const [version, ticketId, sig] = parts as [string, string, string];
    if (version !== VERSION || !ID.test(ticketId)) return null;
    const given = Buffer.from(sig, 'base64url');
    const expected = this.signature(ticketId);
    if (given.length !== expected.length) return null;
    return timingSafeEqual(given, expected) ? ticketId : null;
  }
}
