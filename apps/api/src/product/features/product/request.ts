import { type ProductSubjectRef, subjectKindSchema } from '@rogo/api-schemas';
import type { Request } from 'express';
import { z } from 'zod';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { ProductError } from '../../core/subjects/errors.js';

export const customerQuery = z.object({ customerId: z.uuid() });
export const writeFields = { customerId: z.uuid(), opId: z.string().min(1).max(200) };
export const versionFields = { ...writeFields, baseVersion: z.number().int().min(0) };
export function person(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person')
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', 'A person is required');
  return actor.sub;
}

export function subjectRef(req: Request): ProductSubjectRef {
  const kind = subjectKindSchema.safeParse(req.params['kind']);
  const id = z.uuid().safeParse(req.params['id']);
  if (!kind.success || !id.success) throw new ProductError('NOT_FOUND', 'Subject not found');
  return { kind: kind.data, id: id.data };
}
