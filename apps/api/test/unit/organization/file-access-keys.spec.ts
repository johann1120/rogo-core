import path from 'node:path';
import { expect, it } from 'vitest';
import { FileAccessKeys } from '../../../src/organization/infrastructure/cloudflare/FileAccessKeys.js';

const load = (name: string) =>
  FileAccessKeys(path.join(import.meta.dirname, '../../fixtures/site-tls', name))('local');
it('loads signing keys and refuses a malformed or missing file', async () => {
  expect(await load('access.json')).toMatchObject({
    keys: [{ kid: 'local', alg: 'RS256', kty: 'RSA' }],
  });
  await expect(load('ca.crt')).rejects.toThrow();
  await expect(load('missing.json')).rejects.toThrow();
});
