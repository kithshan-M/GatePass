import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { batches, decideOffline, fingerprint, normalizeCode, type DoorList } from './offline';

const QR = 'GP1.64b7f0c2a1b2c3d4e5f60718.abcdefghijklmnopqrstuv';
const serverPrint = (qr: string) => createHash('sha256').update(qr.trim()).digest('base64url');

const door = (checkedInAt: string | null = null): DoorList => ({
  event: {
    id: 'e1',
    title: 'Jazz Night',
    startsAt: '2027-01-10T18:00:00Z',
    endsAt: '2027-01-10T22:00:00Z',
    timezone: 'Asia/Colombo',
  },
  generatedAt: '2027-01-10T17:00:00Z',
  tickets: [
    {
      id: 't1',
      code: 'T-7KQ2M9XD3P',
      fingerprint: serverPrint(QR),
      label: 'Front · Row A, Seat 1',
      tierName: 'Front',
      holderName: 'Bea',
      checkedInAt,
    },
  ],
});

describe('fingerprint', () => {
  it('matches the server exactly (SHA-256, base64url, trimmed)', async () => {
    expect(await fingerprint(QR)).toBe(serverPrint(QR));
    expect(await fingerprint(`  ${QR}\n`)).toBe(serverPrint(QR));
  });
});

describe('normalizeCode', () => {
  it('accepts what staff type', () => {
    expect(normalizeCode('t-7kq2 m9xd3p')).toBe('T-7KQ2M9XD3P');
    expect(normalizeCode('7KQ2M9XD3P')).toBe('T-7KQ2M9XD3P');
    expect(normalizeCode('T-0000')).toBeNull();
  });
});

describe('decideOffline', () => {
  const now = new Date('2027-01-10T18:30:00Z');

  it('admits a ticket on the list once, and queues the admission', async () => {
    const first = await decideOffline(door(), {}, { qr: QR }, now);
    expect(first.result).toBe('admitted');
    expect(first.pending).toMatchObject({
      ticketId: 't1',
      admitted: true,
      scannedAt: now.toISOString(),
      fingerprint: serverPrint(QR),
    });

    // Once let in on this device, a second scan is a repeat.
    const second = await decideOffline(door(), { t1: now.toISOString() }, { qr: QR }, now);
    expect(second).toMatchObject({ result: 'already_checked_in', checkedInAt: now.toISOString() });
    expect(second.pending).toMatchObject({ admitted: false });
  });

  it('knows tickets already checked in before the list was downloaded', async () => {
    const res = await decideOffline(door('2027-01-10T18:05:00Z'), {}, { qr: QR }, now);
    expect(res).toMatchObject({
      result: 'already_checked_in',
      checkedInAt: '2027-01-10T18:05:00Z',
    });
  });

  it('finds typed codes, and refuses anything not on the list', async () => {
    expect((await decideOffline(door(), {}, { code: '7kq2-m9xd3p' }, now)).result).toBe('admitted');
    const typed = await decideOffline(door(), {}, { code: '7kq2m9xd3p' }, now);
    expect(typed.pending?.fingerprint).toBeUndefined();
    const forged = await decideOffline(door(), {}, { qr: `${QR}x` }, now);
    expect(forged).toMatchObject({ result: 'not_found', pending: null });
    expect((await decideOffline(door(), {}, { code: 'T-2222222222' }, now)).result).toBe(
      'not_found',
    );
  });
});

describe('batches', () => {
  it('splits the queue for the server', () => {
    expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batches([], 2)).toEqual([]);
  });
});
