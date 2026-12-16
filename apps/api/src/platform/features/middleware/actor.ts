import type { Request, RequestHandler } from 'express';
import { getActors, UnknownSystemError } from '../../../organization/core/ports/Actors.port.js';
import type { Actor } from '../../../shared/core/domain/actor.js';

// Who is calling, read once (_plans/initiatives-and-epics/detailed-design-stage4.md, decision 16).
// Mounted right after auth. The Auth0 middleware (`express-oauth2-jwt-bearer`) sets
// `req.auth = { header, payload, token }`; the dev bypass and the test middleware set
// `req.auth = { sub }`. Both become `req.actor`, and nothing else reads `req.auth`
// (`rule.actor-from-req-actor`; the api's `no-restricted-syntax` refuses an `auth.sub` read).
// A request with no subject is refused 401.
//
// The subject is resolved through `Actors` (stage 4, 11): a person as before, or, for an Auth0
// machine token (`<client id>@clients`), the active system registered for that client. Any
// other machine token is refused 403 UNKNOWN_SYSTEM. What a system may then call is
// `middleware/systems.ts`'s.

interface AuthCarrier {
  auth?: { sub?: unknown; payload?: { sub?: unknown } };
  actor?: Actor;
}

function subjectOf(req: Request): string | null {
  const auth = (req as AuthCarrier).auth;
  const sub = auth?.payload?.sub ?? auth?.sub;
  return typeof sub === 'string' && sub !== '' ? sub : null;
}

export const actorMiddleware: RequestHandler = (req, _res, next) => {
  const sub = subjectOf(req);
  if (sub === null) {
    // Rendered by errorMiddleware, which reads statusCode and code.
    next(
      Object.assign(new Error('The token names no subject'), {
        statusCode: 401,
        code: 'UNAUTHENTICATED',
      }),
    );
    return;
  }
  getActors()
    .resolve(sub)
    .then(
      (actor) => {
        (req as AuthCarrier).actor = actor;
        next();
      },
      (error: unknown) => {
        next(
          error instanceof UnknownSystemError
            ? Object.assign(new Error(error.message), { statusCode: 403, code: 'UNKNOWN_SYSTEM' })
            : error,
        );
      },
    );
};

// The actor of a request that went through the middleware. A route mounted before it (the
// webhook, /health) has none and must not ask.
export function actorOf(req: Request): Actor {
  const actor = (req as AuthCarrier).actor;
  if (actor === undefined)
    throw new Error('actorOf: the request did not pass the actor middleware');
  return actor;
}
