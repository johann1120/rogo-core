// A read of a change request's work refused on its input (model-step-tools 5.9): an error carrying
// the status and code the route's error middleware renders (`statusCode`, `code`), raised in core
// where an HTTP error may not be — the routes (`toHttpError`), the agent interface (`withStatus`)
// and a run's tools all read the one refusal.

export class ReadRefusedError extends Error {
  override readonly name = 'ReadRefusedError';
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function readRefused(statusCode: number, code: string, message: string): ReadRefusedError {
  return new ReadRefusedError(statusCode, code, message);
}

/** `<entity> <id> not found`, a 404 — as the routes' `notFound` words it. */
export function readNotFound(entity: string, id: string): ReadRefusedError {
  return readRefused(404, 'NOT_FOUND', `${entity} ${id} not found`);
}
