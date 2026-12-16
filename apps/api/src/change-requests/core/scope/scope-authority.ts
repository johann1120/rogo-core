import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import type { CurrentFunctionalAreaList } from '../ports/FunctionalAreaListStore.port.js';

/** Revisions and ancestry, never a developer's description, identify the governing scope. */
export function scopeAuthorityRevision(
  list: CurrentFunctionalAreaList | null,
  baseSha: string,
): string {
  return payloadDigest({ list, baseSha });
}
