import { describe, expect, it } from 'vitest';
import { currencyDigits, formatMoney, minorToInput, parseMoney } from './money';
import { formatInZone, isoToZonedInput, zonedInputToIso } from './time';

describe('time zone conversion', () => {
  it('interprets input as wall time in the venue zone', () => {
    expect(zonedInputToIso('2027-03-01T19:00', 'Asia/Colombo')).toBe('2027-03-01T13:30:00.000Z');
    expect(zonedInputToIso('2027-03-01T19:00', 'UTC')).toBe('2027-03-01T19:00:00.000Z');
    expect(zonedInputToIso('2027-01-15T09:00', 'America/New_York')).toBe(
      '2027-01-15T14:00:00.000Z',
    );
  });

  it('handles daylight saving time', () => {
    // New York is UTC-4 in July and UTC-5 in January.
    expect(zonedInputToIso('2027-07-15T09:00', 'America/New_York')).toBe(
      '2027-07-15T13:00:00.000Z',
    );
    expect(zonedInputToIso('2027-07-15T09:00', 'Europe/London')).toBe('2027-07-15T08:00:00.000Z');
  });

  it('round-trips', () => {
    for (const tz of ['Asia/Colombo', 'America/New_York', 'Australia/Sydney', 'UTC']) {
      const iso = zonedInputToIso('2027-10-05T18:45', tz)!;
      expect(isoToZonedInput(iso, tz)).toBe('2027-10-05T18:45');
    }
  });

  it('rejects malformed input', () => {
    expect(zonedInputToIso('', 'UTC')).toBeNull();
    expect(zonedInputToIso('2027-03-01', 'UTC')).toBeNull();
  });

  it('formats in the venue zone regardless of the viewer', () => {
    expect(formatInZone('2027-03-01T13:30:00.000Z', 'Asia/Colombo', 'en-GB')).toMatch(/19:00/);
  });
});

describe('money', () => {
  it('knows each currency’s decimals', () => {
    expect(currencyDigits('LKR')).toBe(2);
    expect(currencyDigits('JPY')).toBe(0);
  });

  it('parses prices into minor units', () => {
    expect(parseMoney('5,000.50', 'LKR')).toBe(500050);
    expect(parseMoney('5000', 'LKR')).toBe(500000);
    expect(parseMoney('0', 'USD')).toBe(0);
    expect(parseMoney('1500', 'JPY')).toBe(1500);
    expect(parseMoney('19.999', 'USD')).toBeNull();
    expect(parseMoney('15.5', 'JPY')).toBeNull();
    expect(parseMoney('-3', 'USD')).toBeNull();
    expect(parseMoney('abc', 'USD')).toBeNull();
  });

  it('formats and round-trips', () => {
    expect(formatMoney(500000, 'USD', 'en-US')).toBe('$5,000');
    expect(formatMoney(500050, 'USD', 'en-US')).toBe('$5,000.50');
    expect(formatMoney(1500, 'JPY', 'en-US')).toBe('¥1,500');
    expect(parseMoney(minorToInput(123456, 'LKR'), 'LKR')).toBe(123456);
  });
});
