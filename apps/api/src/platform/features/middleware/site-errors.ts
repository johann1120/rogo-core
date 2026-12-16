import type { ErrorRequestHandler, RequestHandler } from 'express';
import { getLogger } from '../../../logger.js';

export type SiteErrorCode =
  | 'NOT_FOUND'
  | 'NOT_ALLOWED'
  | 'INVALID'
  | 'LIMIT_REACHED'
  | 'UNAVAILABLE';

const PUBLIC = new Map<SiteErrorCode, { status: number; message: string }>([
  ['NOT_FOUND', { status: 404, message: 'Not found.' }],
  ['NOT_ALLOWED', { status: 403, message: 'You are not allowed to do that.' }],
  ['INVALID', { status: 400, message: 'The request is not valid.' }],
  ['LIMIT_REACHED', { status: 429, message: 'A limit was reached.' }],
  ['UNAVAILABLE', { status: 503, message: 'Not available right now.' }],
]);

function publicOf(code: SiteErrorCode): { status: number; message: string } {
  return PUBLIC.get(code) ?? { status: 503, message: 'Not available right now.' };
}

export interface SiteErrorExtra {
  retryAt?: string;
  reason?: string;
}

export class SiteError extends Error {
  readonly publicMessage: string;
  constructor(
    readonly code: SiteErrorCode,
    publicMessage?: string,
    readonly extra: SiteErrorExtra = {},
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.publicMessage = publicMessage ?? publicOf(code).message;
  }
}

interface Thrown {
  statusCode?: unknown;
  status?: unknown;
  code?: unknown;
}

function codeOf(status: number): SiteErrorCode {
  if (status === 404) return 'NOT_FOUND';
  if (status === 401 || status === 403) return 'NOT_ALLOWED';
  if (status === 429) return 'LIMIT_REACHED';
  if (status >= 400 && status < 500) return 'INVALID';
  return 'UNAVAILABLE';
}

const UUID_SEGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function siteRoute(url: string): string {
  return (url.split('?')[0] ?? '').replaceAll(UUID_SEGMENT, ':id');
}

function failureOf(err: unknown): { name: string; frames: string[] } {
  if (!(err instanceof Error)) return { name: typeof err, frames: [] };
  const frames = (err.stack ?? '')
    .split('\n')
    .filter((line) => line.trimStart().startsWith('at '))
    .slice(0, 12)
    .map((line) => line.trim());
  return { name: err.name, frames };
}

interface Answer {
  status: number;
  code: SiteErrorCode;
  message: string;
  extra: SiteErrorExtra;
}

function thrownOf(err: unknown): Thrown {
  return typeof err === 'object' && err !== null ? err : {};
}

function answerOf(err: unknown): Answer {
  if (err instanceof SiteError)
    return {
      status: publicOf(err.code).status,
      code: err.code,
      message: err.publicMessage,
      extra: err.extra,
    };
  const thrown = thrownOf(err);
  const raw = typeof thrown.statusCode === 'number' ? thrown.statusCode : thrown.status;
  const given = typeof raw === 'number' && raw >= 400 && raw < 600 ? raw : 500;
  const code = codeOf(given);
  const known = publicOf(code);
  return { status: given === 401 ? 401 : known.status, code, message: known.message, extra: {} };
}

export const siteNotFound: RequestHandler = (_req, _res, next) => {
  next(new SiteError('NOT_FOUND'));
};

export const siteErrorMiddleware: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const { status, code, message, extra } = answerOf(err);
  const internal = thrownOf(err).code;
  const fields = {
    status,
    code,
    method: req.method,
    route: siteRoute(req.originalUrl),
    ...(typeof internal === 'string' && { internalCode: internal }),
    ...(status >= 500 && { failure: failureOf(err) }),
  };
  if (status >= 500) getLogger().error(fields, 'site request failed');
  else getLogger().warn(fields, 'site request refused');
  res.setHeader('cache-control', 'no-store');
  res.status(status).json({
    error: {
      code,
      message,
      ...(extra.retryAt !== undefined && { retryAt: extra.retryAt }),
      ...(extra.reason !== undefined && { reason: extra.reason }),
    },
  });
};
