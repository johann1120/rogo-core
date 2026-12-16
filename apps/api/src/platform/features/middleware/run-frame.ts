// A request's ids on every line it causes (_plans/run-logging/run-logging-and-error-handling.md,
// 0.3). The correlation middleware runs before auth and the router, so it knows neither who is
// calling nor what the request is about; these enter a frame copied from it once each is known:
//
// - `actorFrameMiddleware`, right after `actorMiddleware`: the caller as `actor` (`actorId`).
// - `subjectFrame(key)`, mounted on the path of the resource that owns the id
//   (`/change-requests/:id`, `/work-items/:id`, …): the id under its own name. A path segment that
//   is not a uuid (`/change-requests/agent-interface`) is not an id and opens no frame.

import type { RequestHandler } from 'express';

import type { RunIds } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { actorOf } from './actor.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const actorFrameMiddleware: RequestHandler = (req, _res, next) => {
  withRunContext({ actor: actorId(actorOf(req)) }, () => {
    next();
  });
};

type SubjectKey = 'changeRequestId' | 'workItemId' | 'ticketId';

export function subjectFrame(key: SubjectKey, param = 'id'): RequestHandler {
  return (req, _res, next) => {
    const value: unknown = Reflect.get(req.params, param);
    if (typeof value !== 'string' || !UUID.test(value)) {
      next();
      return;
    }
    const ids: RunIds = { [key]: value };
    withRunContext(ids, () => {
      next();
    });
  };
}
