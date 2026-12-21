// A hook's secret and its signature (_plans/cr-retro/improvement-bot.md, "Hooks";
// rule.bot-hooks-signed-and-scoped): the secret is made by Rogo, shown once, kept AES-256-GCM
// sealed, and signs every delivery as `sha256=<HMAC-SHA256(secret, raw body)>`.

import { createHmac, randomBytes } from 'node:crypto';

// A new hook secret.
export function newHookSecret(): string {
  return `rhs_${randomBytes(32).toString('base64url')}`;
}

// `X-Rogo-Signature`: over the exact bytes posted.
export function signatureOf(secret: string, rawBody: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
}
