import nodemailer from 'nodemailer';
import type { Logger } from './logger.js';

export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  /** Referenced from HTML as <img src="cid:...">. */
  cid?: string;
}

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: MailAttachment[];
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/**
 * SMTP when configured (Mailpit locally, a real provider in production);
 * otherwise emails are only logged, which config forbids in production.
 */
export function createMailer(opts: { smtpUrl?: string; from: string; logger: Logger }): Mailer {
  if (!opts.smtpUrl) {
    opts.logger.warn('SMTP_URL is not set: emails will be logged, not sent');
    return {
      async send(mail) {
        opts.logger.info(
          { to: mail.to, subject: mail.subject },
          'Email (not sent: no SMTP configured)',
        );
      },
    };
  }
  const transport = nodemailer.createTransport(opts.smtpUrl);
  return {
    async send(mail) {
      await transport.sendMail({ from: opts.from, ...mail });
    },
  };
}
