import { createSign } from 'node:crypto';
import { PKPass } from 'passkit-generator';
import type { Config } from '../../config/env.js';
import { AppError, NotFoundError } from '../../lib/errors.js';
import { formatWhen } from '../tickets/email.js';
import { TicketModel, seatLabel, type Ticket } from '../tickets/ticket.model.js';
import type { TicketTokens } from '../tickets/ticketToken.js';
import { ICON_PNG } from './icon.js';

export type WalletConfig = Pick<
  Config,
  | 'GOOGLE_WALLET_ISSUER_ID'
  | 'GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL'
  | 'GOOGLE_WALLET_PRIVATE_KEY'
  | 'APPLE_WALLET_PASS_TYPE_ID'
  | 'APPLE_WALLET_TEAM_ID'
  | 'APPLE_WALLET_CERT'
  | 'APPLE_WALLET_KEY'
  | 'APPLE_WALLET_KEY_PASSPHRASE'
  | 'APPLE_WALLET_WWDR_CERT'
>;

type StoredTicket = Ticket & { _id: { toString(): string } };

const b64url = (v: string | Buffer) => Buffer.from(v).toString('base64url');

/**
 * Tickets as Google Wallet and Apple Wallet passes. Each carries the ticket's
 * current QR code, so it scans at the door like the ticket itself; after a
 * transfer the old holder's pass stops working too. Each wallet is only on
 * when configured.
 */
export class WalletService {
  constructor(
    private readonly deps: {
      config: Partial<WalletConfig>;
      tokens: TicketTokens;
      appUrl: string;
      /** Shown on passes, e.g. "GatePass". */
      brand?: string;
    },
  ) {}

  get available() {
    const c = this.deps.config;
    return {
      google: Boolean(c.GOOGLE_WALLET_ISSUER_ID && c.GOOGLE_WALLET_PRIVATE_KEY),
      apple: Boolean(c.APPLE_WALLET_PASS_TYPE_ID && c.APPLE_WALLET_CERT && c.APPLE_WALLET_KEY),
    };
  }

  private async ticket(userId: string, ticketId: string): Promise<StoredTicket> {
    const ticket = await TicketModel.findOne({ _id: ticketId, userId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (ticket.status !== 'valid') {
      throw new AppError(409, 'TICKET_NOT_VALID', 'This ticket is no longer valid.');
    }
    return ticket;
  }

  private qr(ticket: StoredTicket) {
    return this.deps.tokens.sign(ticket._id.toString(), ticket.qrVersion ?? 0);
  }

  /**
   * A "Save to Google Wallet" link: a JWT signed by the issuer's service
   * account, carrying the event (class) and this ticket (object).
   */
  async googleSaveUrl(userId: string, ticketId: string): Promise<string> {
    if (!this.available.google) throw notEnabled('Google Wallet');
    const ticket = await this.ticket(userId, ticketId);
    const c = this.deps.config;
    const issuer = c.GOOGLE_WALLET_ISSUER_ID!;
    const brand = this.deps.brand ?? 'GatePass';
    const text = (value: string) => ({ defaultValue: { language: 'en', value } });
    const classId = `${issuer}.event-${ticket.eventId.toString()}`;
    // A new object per QR version: a transferred ticket gets a fresh pass.
    const objectId = `${issuer}.ticket-${ticket._id.toString()}-v${ticket.qrVersion ?? 0}`;

    const claims = {
      iss: c.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL,
      aud: 'google',
      typ: 'savetowallet',
      iat: Math.floor(Date.now() / 1000),
      origins: [new URL(this.deps.appUrl).origin],
      payload: {
        eventTicketClasses: [
          {
            id: classId,
            issuerName: brand,
            reviewStatus: 'UNDER_REVIEW',
            eventName: text(ticket.event.title),
            venue: { name: text(ticket.event.venue), address: text(ticket.event.venue) },
            dateTime: {
              start: ticket.event.startsAt.toISOString(),
              end: ticket.event.endsAt.toISOString(),
            },
          },
        ],
        eventTicketObjects: [
          {
            id: objectId,
            classId,
            state: 'ACTIVE',
            ticketHolderName: ticket.holderName,
            ticketNumber: ticket.code,
            ...(ticket.tierName && { ticketType: text(ticket.tierName) }),
            seatInfo:
              ticket.kind === 'seat'
                ? {
                    section: text(ticket.section),
                    row: text(ticket.row ?? ''),
                    seat: text(String(ticket.number ?? '')),
                  }
                : { section: text(`${ticket.section} (standing)`) },
            barcode: { type: 'QR_CODE', value: this.qr(ticket), alternateText: ticket.code },
            validTimeInterval: { end: { date: ticket.event.endsAt.toISOString() } },
          },
        ],
      },
    };
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify(claims));
    const signature = createSign('RSA-SHA256')
      .update(`${header}.${body}`)
      .sign(c.GOOGLE_WALLET_PRIVATE_KEY!)
      .toString('base64url');
    return `https://pay.google.com/gp/v/save/${header}.${body}.${signature}`;
  }

  /** A signed Apple Wallet pass (.pkpass) for the ticket. */
  async applePass(userId: string, ticketId: string): Promise<{ filename: string; pass: Buffer }> {
    if (!this.available.apple) throw notEnabled('Apple Wallet');
    const ticket = await this.ticket(userId, ticketId);
    const c = this.deps.config;
    const brand = this.deps.brand ?? 'GatePass';
    const tz = ticket.event.timezone;

    const pass = new PKPass(
      { 'icon.png': ICON_PNG, 'icon@2x.png': ICON_PNG, 'logo.png': ICON_PNG },
      {
        wwdr: c.APPLE_WALLET_WWDR_CERT!,
        signerCert: c.APPLE_WALLET_CERT!,
        signerKey: c.APPLE_WALLET_KEY!,
        ...(c.APPLE_WALLET_KEY_PASSPHRASE && {
          signerKeyPassphrase: c.APPLE_WALLET_KEY_PASSPHRASE,
        }),
      },
      {
        formatVersion: 1,
        passTypeIdentifier: c.APPLE_WALLET_PASS_TYPE_ID!,
        teamIdentifier: c.APPLE_WALLET_TEAM_ID!,
        organizationName: brand,
        description: `${ticket.event.title} ticket`,
        // A new serial per QR version: a transferred ticket is a different pass.
        serialNumber: `${ticket._id.toString()}-v${ticket.qrVersion ?? 0}`,
        logoText: brand,
        backgroundColor: 'rgb(79, 70, 229)',
        foregroundColor: 'rgb(255, 255, 255)',
        labelColor: 'rgb(224, 231, 255)',
      },
    );
    pass.type = 'eventTicket';
    pass.primaryFields.push({ key: 'event', label: 'EVENT', value: ticket.event.title });
    pass.secondaryFields.push(
      { key: 'seat', label: 'SEAT', value: seatLabel(ticket) },
      { key: 'when', label: 'WHEN', value: formatWhen(ticket.event.startsAt, tz) },
    );
    pass.auxiliaryFields.push(
      { key: 'venue', label: 'VENUE', value: ticket.event.venue },
      { key: 'code', label: 'CODE', value: ticket.code },
    );
    pass.backFields.push(
      { key: 'holder', label: 'Holder', value: ticket.holderName },
      ...(ticket.tierName ? [{ key: 'tier', label: 'Ticket type', value: ticket.tierName }] : []),
      { key: 'order', label: 'Order', value: ticket.orderReference },
      {
        key: 'help',
        label: 'At the door',
        value: 'Show the QR code. If it will not scan, staff can type in the code.',
      },
    );
    pass.setBarcodes({
      message: this.qr(ticket),
      format: 'PKBarcodeFormatQR',
      messageEncoding: 'iso-8859-1',
      altText: ticket.code,
    });
    pass.setRelevantDate(ticket.event.startsAt);
    pass.setExpirationDate(ticket.event.endsAt);

    return { filename: `${ticket.code}.pkpass`, pass: pass.getAsBuffer() };
  }
}

const notEnabled = (wallet: string) =>
  new AppError(404, 'WALLET_NOT_ENABLED', `${wallet} passes are not set up on this site.`);
