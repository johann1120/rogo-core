import type { z } from 'zod';
import { SiteApiError, siteErrorSchema } from './errors.js';
import { SITE_API_PREFIX, SITE_ROUTES, type SiteRoute, type SiteRouteName } from './routes.js';

export interface SiteApiOptions {
  baseUrl: string;
  headers: () => Record<string, string> | Promise<Record<string, string>>;
  fetch?: typeof fetch;
}

export interface SiteCallInput {
  params?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
  signal?: AbortSignal;
}

type ReplyOf<R extends SiteRoute> = R['reply'] extends z.ZodType ? z.infer<R['reply']> : null;

export function sitePath(route: SiteRoute, input: SiteCallInput = {}): string {
  const path = route.path.replaceAll(/:(\w+)/g, (_match, name: string) => {
    const value = new Map(Object.entries(input.params ?? {})).get(name);
    if (value === undefined) throw new Error(`Missing path value ${name}`);
    return encodeURIComponent(value);
  });
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined) query.set(key, value);
  }
  const text = query.toString();
  const suffix = text ? `?${text}` : '';
  return `${SITE_API_PREFIX}${path}${suffix}`;
}

export async function siteReplyError(reply: Response): Promise<SiteApiError> {
  const correlationId = reply.headers.get('x-correlation-id');
  let parsed: unknown = null;
  try {
    parsed = await reply.json();
  } catch {
    parsed = null;
  }
  const body = siteErrorSchema.safeParse(parsed);
  if (!body.success)
    return new SiteApiError('UNAVAILABLE', 'Not available right now.', reply.status, correlationId);
  const { code, message, retryAt, reason } = body.data.error;
  return new SiteApiError(code, message, reply.status, correlationId, retryAt, reason);
}

export async function siteCall<R extends SiteRoute>(
  options: SiteApiOptions,
  route: R,
  input: SiteCallInput = {},
): Promise<ReplyOf<R>> {
  const send = options.fetch ?? fetch;
  const headers = { ...(await options.headers()) };
  const hasBody = input.body !== undefined;
  if (hasBody) headers['content-type'] = 'application/json';
  let reply: Response;
  try {
    reply = await send(new URL(sitePath(route, input), options.baseUrl), {
      method: route.method,
      headers,
      ...(hasBody && { body: JSON.stringify(input.body) }),
      ...(input.signal && { signal: input.signal }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new SiteApiError('UNAVAILABLE', 'Not available right now.', 0, null);
  }
  if (!reply.ok) throw await siteReplyError(reply);
  if (route.reply === null || reply.status === 204) return null as ReplyOf<R>;
  const parsed = route.reply.safeParse(await reply.json());
  if (!parsed.success)
    throw new SiteApiError(
      'UNAVAILABLE',
      'Not available right now.',
      reply.status,
      reply.headers.get('x-correlation-id'),
    );
  return parsed.data as ReplyOf<R>;
}

export function createSiteApi(options: SiteApiOptions) {
  const call = <N extends SiteRouteName>(name: N, input?: SiteCallInput) =>
    // eslint-disable-next-line security/detect-object-injection -- name is a closed SiteRouteName.
    siteCall(options, SITE_ROUTES[name], input);
  return {
    call,
    me: async () => {
      const reply = await call('me');
      return reply.data;
    },
  };
}

export type SiteApi = ReturnType<typeof createSiteApi>;
