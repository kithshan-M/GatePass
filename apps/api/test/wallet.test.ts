import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createRequire } from 'node:module';
import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { TicketTokens } from '../src/modules/tickets/ticketToken.js';
import { WalletService } from '../src/modules/wallet/wallet.service.js';
import { TEST_TICKET_SECRET } from './redis.js';

const tokens = new TicketTokens(TEST_TICKET_SECRET);
const userId = new Types.ObjectId().toString();

async function makeTicket(extra: object = {}) {
  const start = new Date(Date.now() + 5 * 86_400_000);
  return TicketModel.create({
    orgId: new Types.ObjectId(),
    eventId: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    userId,
    lineKey: 'seat:front/A-1',
    code: `T-${Math.random()
      .toString(36)
      .slice(2, 12)
      .toUpperCase()
      .padEnd(10, 'X')
      .replace(/[01IO]/g, 'X')}`,
    kind: 'seat',
    seatId: 'front/A-1',
    sectionId: 'front',
    section: 'Front',
    row: 'A',
    number: 1,
    tierName: 'Front',
    price: 5000,
    currency: 'USD',
    holderName: 'Bea',
    orderReference: 'GP-ABCD2345',
    event: {
      title: 'Wallet Night',
      startsAt: start,
      endsAt: new Date(start.getTime() + 3_600_000),
      venue: 'Lotus Hall, Colombo',
      timezone: 'Asia/Colombo',
    },
    ...extra,
  });
}

describe('wallet passes', () => {
  it('are off unless configured', async () => {
    const wallet = new WalletService({ config: {}, tokens, appUrl: 'https://tickets.example.com' });
    expect(wallet.available).toEqual({ google: false, apple: false });
    const ticket = await makeTicket();
    await expect(wallet.googleSaveUrl(userId, ticket.id)).rejects.toMatchObject({
      code: 'WALLET_NOT_ENABLED',
    });
    await expect(wallet.applePass(userId, ticket.id)).rejects.toMatchObject({
      code: 'WALLET_NOT_ENABLED',
    });
  });

  it('Google: a signed save link carrying the current QR code', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const wallet = new WalletService({
      config: {
        GOOGLE_WALLET_ISSUER_ID: '3388000000012345678',
        GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'wallet@project.iam.gserviceaccount.com',
        GOOGLE_WALLET_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      },
      tokens,
      appUrl: 'https://tickets.example.com/',
    });
    const ticket = await makeTicket({ qrVersion: 2 });
    const url = await wallet.googleSaveUrl(userId, ticket.id);
    expect(url.startsWith('https://pay.google.com/gp/v/save/')).toBe(true);

    const [header, body, sig] = url.slice('https://pay.google.com/gp/v/save/'.length).split('.');
    const valid = createVerify('RSA-SHA256')
      .update(`${header}.${body}`)
      .verify(publicKey, Buffer.from(sig!, 'base64url'));
    expect(valid).toBe(true);

    const claims = JSON.parse(Buffer.from(body!, 'base64url').toString());
    expect(claims).toMatchObject({
      iss: 'wallet@project.iam.gserviceaccount.com',
      aud: 'google',
      typ: 'savetowallet',
      origins: ['https://tickets.example.com'],
    });
    const object = claims.payload.eventTicketObjects[0];
    expect(object.id).toBe(`3388000000012345678.ticket-${ticket.id}-v2`);
    expect(object.barcode.value).toBe(tokens.sign(ticket.id, 2));
    expect(object).toMatchObject({ ticketHolderName: 'Bea', ticketNumber: ticket.code });
    expect(claims.payload.eventTicketClasses[0].eventName.defaultValue.value).toBe('Wallet Night');
  });

  it('only for the holder, and only while the ticket is valid', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const wallet = new WalletService({
      config: {
        GOOGLE_WALLET_ISSUER_ID: '1',
        GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL: 'w@example.com',
        GOOGLE_WALLET_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      },
      tokens,
      appUrl: 'https://tickets.example.com',
    });
    const ticket = await makeTicket();
    await expect(
      wallet.googleSaveUrl(new Types.ObjectId().toString(), ticket.id),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const voided = await makeTicket({ status: 'void', lineKey: 'seat:front/A-2' });
    await expect(wallet.googleSaveUrl(userId, voided.id)).rejects.toMatchObject({
      code: 'TICKET_NOT_VALID',
    });
  });

  it('Apple: a signed .pkpass with the QR code', { timeout: 30_000 }, async () => {
    // Throwaway certificates; Apple devices need real ones from a developer account.
    const forge = createRequire(import.meta.url)('node-forge');
    const selfSigned = (cn: string) => {
      const keys = forge.pki.rsa.generateKeyPair(2048);
      const cert = forge.pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.serialNumber = '01';
      cert.validity.notBefore = new Date(Date.now() - 86_400_000);
      cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
      cert.setSubject([{ name: 'commonName', value: cn }]);
      cert.setIssuer([{ name: 'commonName', value: cn }]);
      cert.sign(keys.privateKey, forge.md.sha256.create());
      return {
        cert: forge.pki.certificateToPem(cert),
        key: forge.pki.privateKeyToPem(keys.privateKey),
      };
    };
    const signer = selfSigned('Pass Type ID: pass.com.example.gatepass');
    const wwdr = selfSigned('Apple Worldwide Developer Relations (test)');

    const wallet = new WalletService({
      config: {
        APPLE_WALLET_PASS_TYPE_ID: 'pass.com.example.gatepass',
        APPLE_WALLET_TEAM_ID: 'ABCDE12345',
        APPLE_WALLET_CERT: signer.cert,
        APPLE_WALLET_KEY: signer.key,
        APPLE_WALLET_WWDR_CERT: wwdr.cert,
      },
      tokens,
      appUrl: 'https://tickets.example.com',
    });
    expect(wallet.available.apple).toBe(true);
    const ticket = await makeTicket();
    const { filename, pass } = await wallet.applePass(userId, ticket.id);
    expect(filename).toBe(`${ticket.code}.pkpass`);
    // A zip archive with the pass, its manifest and a signature.
    expect(pass.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');
    const text = pass.toString('latin1');
    for (const name of ['pass.json', 'manifest.json', 'signature', 'icon.png']) {
      expect(text).toContain(name);
    }
    expect(text).toContain(tokens.sign(ticket.id, 0));
    expect(text).toContain('"passTypeIdentifier":"pass.com.example.gatepass"');
    expect(text).toContain('Wallet Night');
  });
});
