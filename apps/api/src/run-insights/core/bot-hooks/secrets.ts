// A hook's secret and its signature (_plans/cr-retro/improvement-bot.md, "Hooks";
// rule.bot-hooks-signed-and-scoped): the secret is made by Rogo, shown once, kept AES-256-GCM
// sealed, and signs every delivery as `sha256=<HMAC-SHA256(secret, raw body)>`.

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

const VERSION = 'v1';

export class SecretUnreadableError extends Error {
  constructor() {
    super('the hook secret cannot be read with this key: make the hook again');
    this.name = 'SecretUnreadableError';
  }
}

// Seals and opens hook secrets with one key: any string, hashed to the cipher's 32 bytes.
export class SecretBox {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    this.key = createHash('sha256').update(keyMaterial).digest();
  }

  seal(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [VERSION, iv, cipher.getAuthTag(), sealed].map((part) => encoded(part)).join(':');
  }

  open(sealed: string): string {
    const [version, iv, tag, body] = sealed.split(':');
    if (version !== VERSION || iv === undefined || tag === undefined || body === undefined) {
      throw new SecretUnreadableError();
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(body, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretUnreadableError();
    }
  }
}

function encoded(part: string | Buffer): string {
  return typeof part === 'string' ? part : part.toString('base64url');
}

// A new hook secret.
export function newHookSecret(): string {
  return `rhs_${randomBytes(32).toString('base64url')}`;
}

// `X-Rogo-Signature`: over the exact bytes posted.
export function signatureOf(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}
