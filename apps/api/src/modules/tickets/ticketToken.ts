import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * What a ticket's QR code contains:
 *   GP1.<ticketId>.<signature>              a ticket's original code (version 0)
 *   GP2.<ticketId>.<version>.<signature>    after the ticket was re-issued (transfer)
 *
 * The signature is HMAC-SHA256 over everything before it, with a server
 * secret, truncated to 128 bits (plenty against forgery; keeps the QR small).
 * A scanner can reject garbage and forgeries before touching the database,
 * and knowing a ticket's id is not enough to produce a valid code.
 *
 * Re-issuing bumps the ticket's version, so the previous holder's code stops
 * working at the door. Version 0 keeps the original GP1 format, so tickets
 * issued before versions existed are unchanged.
 */
const ID = /^[a-f0-9]{24}$/;
const VERSION_NUMBER = /^[1-9][0-9]{0,5}$/;
const SIG_BYTES = 16;

export class TicketTokens {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (secret.length < 32) throw new Error('Ticket signing secret must be at least 32 characters');
    this.key = Buffer.from(secret, 'utf8');
  }

  private signature(payload: string): Buffer {
    return createHmac('sha256', this.key).update(payload).digest().subarray(0, SIG_BYTES);
  }

  sign(ticketId: string, version = 0): string {
    if (!ID.test(ticketId)) throw new Error('Invalid ticket id');
    if (!Number.isInteger(version) || version < 0) throw new Error('Invalid ticket version');
    const payload = version === 0 ? `GP1.${ticketId}` : `GP2.${ticketId}.${version}`;
    return `${payload}.${this.signature(payload).toString('base64url')}`;
  }

  /** The ticket and code version if the token is genuine, otherwise null. Constant-time comparison. */
  verify(token: string): { ticketId: string; version: number } | null {
    const parts = token.trim().split('.');
    let payload: string;
    let ticketId: string;
    let version: number;
    let sig: string;
    if (parts.length === 3 && parts[0] === 'GP1') {
      [, ticketId, sig] = parts as [string, string, string];
      version = 0;
      payload = `GP1.${ticketId}`;
    } else if (parts.length === 4 && parts[0] === 'GP2' && VERSION_NUMBER.test(parts[2]!)) {
      [, ticketId, , sig] = parts as [string, string, string, string];
      version = Number(parts[2]);
      payload = `GP2.${ticketId}.${version}`;
    } else {
      return null;
    }
    if (!ID.test(ticketId)) return null;
    const given = Buffer.from(sig, 'base64url');
    const expected = this.signature(payload);
    if (given.length !== expected.length) return null;
    return timingSafeEqual(given, expected) ? { ticketId, version } : null;
  }
}

/**
 * What offline scanners store for each ticket instead of its code: a hash of
 * the QR contents. A scanned code can be checked against it, but the list
 * can't be used to make codes (and a lost device holds no secrets).
 */
export function qrFingerprint(qr: string): string {
  return createHash('sha256').update(qr.trim()).digest('base64url');
}
