// The change projection's generated-export flag, stamped at capture and served thereafter.
// Authored governance is part of the change. The broad `isRogoRecord` predicate remains the
// code-map/display classification and grants no review or scope exemption.

import { type GeneratedPathProvenance, isReviewableChange } from './worktree-path-policy.js';

export function isPipelineRecord(relPath: string, provenance?: GeneratedPathProvenance): boolean {
  return !isReviewableChange(relPath, provenance);
}
