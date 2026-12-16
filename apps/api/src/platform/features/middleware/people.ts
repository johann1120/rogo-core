import type { RequestHandler } from 'express';
import {
  decisionFor,
  type GrantView,
  readGrants,
  recordDecision,
  withGrantView,
} from '../../../organization/core/ports/Grants.port.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { actorOf } from './actor.js';
import { routeAccess } from './route-access.js';
import { routeDecision } from './route-decision.js';

export function guardPeople(
  path: string | undefined,
  frozen: boolean,
  handle: RequestHandler,
): RequestHandler {
  return async (req, res, next) => {
    const actor = actorOf(req);
    if (actor.kind === 'system') return handle(req, res, next);
    const rule = path === undefined ? undefined : routeAccess(req.method, path, frozen);
    let view: GrantView;
    let status: 200 | 403 | 404;
    try {
      view = await readGrants(actor.sub);
      if (!rule) status = 403;
      else if (rule.at === 'everything')
        status = await decisionFor(view, rule.permission, 'everything');
      else if (await view.can('rogo.admin', 'everything')) status = 200;
      else status = await withGrantView(actor.sub, view, () => routeDecision(view, rule, req));
    } catch {
      recordDecision(503, actor.personId, rule?.permission);
      throw new HttpError(503, 'UNAVAILABLE', 'Access is unavailable.', undefined, {
        retriable: true,
      });
    }
    recordDecision(status, actor.personId, rule?.permission);
    if (status === 404) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    if (status === 403)
      throw new HttpError(403, 'FORBIDDEN', 'You don’t have permission to do that here.');
    return withGrantView(
      actor.sub,
      view,
      () =>
        new Promise<void>((resolve, reject) => {
          res.once('finish', resolve);
          res.once('close', resolve);
          Promise.resolve(handle(req, res, next)).catch(reject);
        }),
    );
  };
}
