import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Encrypts small secrets stored in the database (two-factor keys), so a
 * leaked backup or a read-only database compromise doesn't hand them over.
 * AES-256-GCM; the output is "v1.<iv>.<tag>.<ciphertext>" in base64url.
 */
export interface SecretBox {
  seal(plaintext: string): string;
  /** Returns null when the value was not sealed with this key or was altered. */
  open(sealed: string): string | null;
}

/**
 * `key` is DATA_ENCRYPTION_KEY when set. Without it, a key is derived from
 * the access-token secret, which works but ties the two together: rotating
 * JWT_ACCESS_SECRET would then make stored two-factor keys unreadable.
 */
export function createSecretBox(options: { key?: string; fallbackSecret: string }): SecretBox {
  const key = options.key
    ? createHash('sha256').update(options.key, 'utf8').digest()
    : Buffer.from(hkdfSync('sha256', options.fallbackSecret, 'gatepass', 'data-encryption-v1', 32));

  return {
    seal(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const parts = [iv, cipher.getAuthTag(), body].map((b) => b.toString('base64url'));
      return `v1.${parts.join('.')}`;
    },
    open(sealed) {
      const [version, iv, tag, body] = sealed.split('.');
      if (version !== 'v1' || !iv || !tag || body === undefined) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([
          decipher.update(Buffer.from(body, 'base64url')),
          decipher.final(),
        ]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}
