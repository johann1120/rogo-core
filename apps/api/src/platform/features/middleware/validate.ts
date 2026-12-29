import type { RequestHandler } from 'express';
import { ZodError, type ZodType } from 'zod';

interface Schemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

/**
 * Per-route zod schema validation.
 *
 * Failed parse → 400 with aggregated issues in the standard error envelope.
 * On success, the parsed (and possibly coerced) values are reassigned onto
 * `req` so handlers consume typed input via `z.infer<typeof schema>`.
 *
 * Express 5 makes `req.query` a getter with no setter that re-parses the raw
 * query string on every access, so `Object.assign(req.query, parsed)` would
 * mutate a throwaway object and the coerced values (e.g. `z.coerce.number`)
 * never reach the handler — it sees the original strings. We replace the
 * property with a stable, writable value (raw fields merged with the parsed
 * ones, so undeclared params survive) so the coercion actually sticks.
 */
function assignParsed(
  req: Parameters<RequestHandler>[0],
  key: 'query' | 'params',
  raw: unknown,
  parsed: object,
): void {
  const merged = { ...(raw as object), ...parsed };
  Object.defineProperty(req, key, {
    value: merged,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

const declared = new WeakMap<RequestHandler, Schemas>();

export function schemasOf(handler: RequestHandler): Schemas | undefined {
  return declared.get(handler);
}

export function carrySchemas(from: RequestHandler, to: RequestHandler): void {
  const schemas = declared.get(from);
  if (schemas) declared.set(to, schemas);
}

export function validate(schemas: Schemas): RequestHandler {
  const handler: RequestHandler = (req, _res, next) => {
    try {
      if (schemas.body) req.body = schemas.body.parse(req.body);
      if (schemas.query)
        assignParsed(req, 'query', req.query, schemas.query.parse(req.query) as object);
      if (schemas.params)
        assignParsed(req, 'params', req.params, schemas.params.parse(req.params) as object);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const validationError: Error & { statusCode: number; code: string; details: unknown } =
          Object.assign(new Error('Validation failed'), {
            statusCode: 400,
            code: 'VALIDATION_FAILED',
            details: error.issues,
          });
        next(validationError);
        return;
      }
      next(error);
    }
  };
  declared.set(handler, schemas);
  return handler;
}
