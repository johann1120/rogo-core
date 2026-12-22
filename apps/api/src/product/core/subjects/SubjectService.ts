import type { SubjectKind } from '@rogo/api-schemas';
import { subjectKindSchema } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { ProductError } from './errors.js';
import type { ProductSubject, SubjectKindRules } from './SubjectKinds.js';

export class SubjectService {
  constructor(readonly kinds: Record<SubjectKind, SubjectKindRules>) {}
  async resolve(
    customerId: string,
    kind: string,
    id: string,
    viewer: Viewer,
  ): Promise<ProductSubject> {
    const parsed = subjectKindSchema.safeParse(kind);
    const subject = parsed.success
      ? await this.kinds[parsed.data].resolve(customerId, id, viewer)
      : null;
    if (subject === null) throw new ProductError('NOT_FOUND', 'Subject not found');
    return subject;
  }
}
let implementation: SubjectService | undefined;
export function registerSubjectService(service: SubjectService): void {
  implementation = service;
}
export function getSubjectService(): SubjectService {
  if (!implementation) throw new Error('SubjectService not wired');
  return implementation;
}
export function resetSubjectService(): void {
  implementation = undefined;
}
