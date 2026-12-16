import { openAsBlob } from 'node:fs';
import { z } from 'zod';
import type { AccessKeySource } from './CloudflareAccessTokens.js';

const publicKey = z
  .object({
    kty: z.literal('RSA'),
    kid: z.string().min(1),
    alg: z.literal('RS256'),
    n: z.base64url(),
    e: z.base64url(),
  })
  .strict();
const publicKeys = z.object({ keys: z.array(publicKey).nonempty() });

export function FileAccessKeys(path: string): AccessKeySource {
  return async () => {
    const file = await openAsBlob(path);
    return publicKeys.parse(JSON.parse(await file.text()));
  };
}
