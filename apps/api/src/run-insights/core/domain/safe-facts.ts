import { scrubSecrets } from '../../../shared/core/domain/secret-scrub.js';

const privateFields = new Set([
  'apikey',
  'accesstoken',
  'authorization',
  'password',
  'secret',
  'privatekey',
  'token',
  'refreshtoken',
  'baseurl',
  'repourl',
  'databaseurl',
  'cookie',
  'setcookie',
  'clientsecret',
  'authtoken',
  'bearertoken',
  'credentials',
  'sessionpath',
  'webhooksecret',
]);

export function safeFacts(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) => {
      if (item != null && privateFields.has(key.replaceAll(/[_-]/g, '').toLowerCase()))
        return '[redacted]';
      return typeof item === 'string' ? scrubSecrets(item) : item;
    }),
  ) as unknown;
}
