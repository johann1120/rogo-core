import { scrubSecrets } from '../../../shared/core/domain/secret-scrub.js';

const LOGGED_HEADERS: ReadonlySet<string> = new Set([
  'user-agent',
  'content-type',
  'content-length',
  'x-rogo-client',
]);

interface LoggedRequest {
  method?: string;
  url?: string;
  headers?: Record<string, unknown>;
}

export const requestLogSerializers = {
  req: (req: LoggedRequest) => ({
    method: req.method,
    url: scrubSecrets(req.url ?? ''),
    headers: Object.fromEntries(
      Object.entries(req.headers ?? {}).flatMap(([name, value]) =>
        LOGGED_HEADERS.has(name) && typeof value === 'string' ? [[name, scrubSecrets(value)]] : [],
      ),
    ),
  }),
  res: (res: { statusCode?: number | null }) => ({ statusCode: res.statusCode }),
};
