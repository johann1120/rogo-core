import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Description, DescriptionRevision } from '../domain/types.js';
import { ProductError } from '../subjects/errors.js';

export const descriptionDigest = (body: string): string => sha256(body);
export function nextRevision(current: Description | null, body: string, restore = false): number {
  if (!restore && current !== null && descriptionDigest(current.body) === descriptionDigest(body))
    return current.revision;
  return (current?.revision ?? 0) + 1;
}
export function restoredBody(revisions: readonly DescriptionRevision[], revision: number): string {
  const previous = revisions.find((item) => item.revision === revision);
  if (previous === undefined) throw new ProductError('NOT_FOUND', 'Description revision not found');
  return previous.body;
}
