import { pino, type Logger, type LoggerOptions } from 'pino';
import type { DestinationStream } from 'pino';

export type { Logger };

/**
 * Never logged. Request logs include headers, and session cookies travel in
 * `Cookie` (requests) and `Set-Cookie` (sign-in, refresh). Anyone with log
 * access could otherwise take over accounts.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["stripe-signature"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.clientSecret',
];

export const loggerOptions = (level: string): LoggerOptions => ({
  level,
  redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
});

export function createLogger(
  options: { level: string; pretty?: boolean },
  destination?: DestinationStream,
): Logger {
  const base = loggerOptions(options.level);
  if (destination) return pino(base, destination);
  return pino({
    ...base,
    ...(options.pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true, singleLine: true } } }
      : {}),
  });
}
