import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { StoredJudgement } from '../ports/DispatchStore.port.js';
import type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';
import type { DispatchChangeRequest } from './facts.js';
import { selectedSourceIdentity } from './selected-source-identity.js';

export function impactSourceVersion(identity: OverlapIdentity, codeMapVersion?: string): string {
  return sha256(canonicalJson({ identity: selectedSourceIdentity(identity), codeMapVersion }));
}
export function impactJudgementMatchesSource(
  cr: DispatchChangeRequest,
  judgement: StoredJudgement,
): boolean {
  // Historical unversioned readers retain their old contract. Current PipelineView facts
  // always carry a source identity (unavailable metadata has its explicit marker).
  if (cr.overlapIdentity === undefined) return judgement.sourceVersion === undefined;
  return judgement.sourceVersion === impactSourceVersion(cr.overlapIdentity, cr.codeMapVersion);
}
