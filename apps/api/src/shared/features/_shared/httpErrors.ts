// Lightweight HTTP-shaped errors thrown from handlers. Picked up by the
// errorMiddleware in src/platform/features/middleware/errors.ts, which already reads
// `statusCode`, `code`, `details`, and `message`.

interface HttpErrorOptions {
  // A3 — self-describing errors: machine-readable hints for a client OR an AI.
  retriable?: boolean;
  remediation?: string;
  // The domain or internal error this one maps (the standard Error `cause`). It reaches the log
  // through the error middleware's `err` (pino prints the cause chain), never the response body.
  cause?: unknown;
}

export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;
  // A3 — self-describing errors: machine-readable hints for a client OR an AI.
  // `retriable` says whether retrying the same call could succeed; `remediation`
  // is a short instruction written for an autonomous agent.
  public readonly retriable?: boolean;
  public readonly remediation?: string;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: unknown,
    opts?: HttpErrorOptions,
  ) {
    super(message, opts?.cause === undefined ? undefined : { cause: opts.cause });
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) this.details = details;
    if (opts?.retriable !== undefined) this.retriable = opts.retriable;
    if (opts?.remediation !== undefined) this.remediation = opts.remediation;
  }
}

export function notFound(entity: string, id: string, cause?: unknown): HttpError {
  return new HttpError(404, 'NOT_FOUND', `${entity} ${id} not found`, undefined, { cause });
}

export function badRequest(message: string, details?: unknown, cause?: unknown): HttpError {
  return new HttpError(400, 'BAD_REQUEST', message, details, { cause });
}

export function conflict(message: string, cause?: unknown): HttpError {
  return new HttpError(409, 'CONFLICT', message, undefined, { cause });
}
