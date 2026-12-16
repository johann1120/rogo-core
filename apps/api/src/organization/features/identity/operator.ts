import type { Request } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { recordDecision } from '../../core/ports/Grants.port.js';

export function storedOperator(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person' || !actor.personId || actor.site)
    throw new HttpError(
      recordDecision(403, undefined, 'rogo.admin'),
      'FORBIDDEN',
      'Stored operator required.',
    );
  return actor.personId;
}
