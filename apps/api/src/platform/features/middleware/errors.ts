import type { ErrorRequestHandler, Request } from 'express';

import { correlationStore, getLogger } from '../../../logger.js';

export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    correlationId: string;
    // A3 — machine-readable remediation hints (present when the thrown error set
    // them); a client or an AI can branch on these instead of parsing prose.
    retriable?: boolean;
    remediation?: string;
    details?: unknown;
  };
}

interface AppError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
  retriable?: boolean;
  remediation?: string;
}

// A change request's id in the path (`/api/change-requests/<uuid>/…`, the dev routes too). Read
// from the URL because Express has already restored `req.params` to the app's own by the time an
// error reaches this app-level handler.
const CHANGE_REQUEST_PATH =
  /\/change-requests\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?]|$)/i;
const UUID_SEGMENT = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi;

// What the failed request was, for the log line: its method, its route as a pattern (ids replaced,
// query dropped, so lines group by route), the matched handler's own path, and the change request.
function requestFields(req: Request): Record<string, unknown> {
  const url = req.originalUrl;
  const path = url.split('?')[0] ?? url;
  const changeRequestId = CHANGE_REQUEST_PATH.exec(path)?.[1];
  const handlerPath: unknown = (req.route as { path?: unknown } | undefined)?.path;
  return {
    method: req.method,
    route: path.replaceAll(UUID_SEGMENT, '/:id'),
    ...(typeof handlerPath === 'string' ? { handlerPath } : {}),
    ...(changeRequestId === undefined ? {} : { changeRequestId }),
  };
}

export const errorMiddleware: ErrorRequestHandler = (err: AppError, req, res, _next) => {
  const status = typeof err.statusCode === 'number' ? err.statusCode : 500;
  const correlationId = correlationStore.getStore()?.correlationId ?? 'unknown';

  // A 4xx is the caller's mistake or a refusal, a 5xx is ours. `err` carries the cause chain
  // (HttpError's `cause`) to the log; the response below never shows it.
  const fields = { err, status, ...requestFields(req) };
  if (status >= 500) getLogger().error(fields, 'request failed');
  else getLogger().warn(fields, 'request failed');

  const envelope: ErrorEnvelope = {
    error: {
      code: err.code ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST'),
      message: status >= 500 ? 'Internal server error' : err.message,
      correlationId,
      ...(err.retriable === undefined ? {} : { retriable: err.retriable }),
      ...(err.remediation === undefined ? {} : { remediation: err.remediation }),
      ...(err.details === undefined ? {} : { details: err.details }),
    },
  };

  res.status(status).json(envelope);
};
