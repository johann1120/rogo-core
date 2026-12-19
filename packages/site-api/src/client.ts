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

async function request(
  options: SiteApiOptions,
  route: SiteRoute,
  input: SiteCallInput,
  body?: string | Uint8Array<ArrayBuffer>,
  type?: string,
): Promise<Response> {
  const send = options.fetch ?? fetch;
  const headers = { ...(await options.headers()) };
  if (type) headers['content-type'] = type;
  let reply: Response;
  try {
    reply = await send(new URL(sitePath(route, input), options.baseUrl), {
      method: route.method,
      headers,
      ...(body !== undefined && { body }),
      ...(input.signal && { signal: input.signal }),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error;
    throw new SiteApiError(
      'UNAVAILABLE',
      'Not available right now.',
      0,
      null,
      undefined,
      undefined,
      { cause: error },
    );
  }
  if (!reply.ok) throw await siteReplyError(reply);
  return reply;
}

export interface SiteFileInput {
  params: { productId: string; id: string };
  query?: { project?: string };
  signal?: AbortSignal;
}

export interface SiteUpload extends SiteFileInput {
  query: { project?: string; name: string; contentType: string };
  data: Uint8Array<ArrayBuffer>;
}

export interface SiteConversationUpload {
  params: { productId: string };
  query: { name: string; contentType: string };
  data: Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
}

export interface SiteThreadFileInput {
  params: { productId: string; id: string; fileId: string };
  query?: { project?: string };
  signal?: AbortSignal;
}

async function download(
  options: SiteApiOptions,
  input: SiteFileInput | SiteThreadFileInput,
  route: SiteRoute = SITE_ROUTES.file,
) {
  const reply = await request(options, route, input);
  const disposition = reply.headers.get('content-disposition');
  const name = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  return {
    data: new Uint8Array(await reply.arrayBuffer()),
    contentType: reply.headers.get('content-type') ?? 'application/octet-stream',
    ...(name && { name: decodeURIComponent(name) }),
  };
}

export async function siteCall<R extends SiteRoute>(
  options: SiteApiOptions,
  route: R,
  input: SiteCallInput = {},
): Promise<ReplyOf<R>> {
  const reply = await request(
    options,
    route,
    input,
    JSON.stringify(input.body),
    input.body === undefined ? undefined : 'application/json',
  );
  return parseReply(route, reply);
}

async function parseReply<R extends SiteRoute>(route: R, reply: Response): Promise<ReplyOf<R>> {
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
    upload: async (input: SiteUpload) => {
      const route = SITE_ROUTES.addFile;
      const reply = await request(options, route, input, input.data, 'application/octet-stream');
      const parsed = await parseReply(route, reply);
      return parsed.data;
    },
    uploadToConversation: async (input: SiteConversationUpload) => {
      const route = SITE_ROUTES.uploadConversationFile;
      const reply = await request(options, route, input, input.data, 'application/octet-stream');
      const parsed = await parseReply(route, reply);
      return parsed.data;
    },
    download: (input: SiteFileInput) => download(options, input),
    downloadThreadFile: (input: SiteThreadFileInput) =>
      download(options, input, SITE_ROUTES.threadFile),
    me: async () => {
      const reply = await call('me');
      return reply.data;
    },
  };
}

export type SiteApi = ReturnType<typeof createSiteApi>;
