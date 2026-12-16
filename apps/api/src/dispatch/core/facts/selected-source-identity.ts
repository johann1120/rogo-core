import type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';
import type { OverlapSourceCapture } from '../ports/OverlapSources.port.js';
// Snapshot/churn identity belongs to overlap; canonical CR source tokens exclude it.
export function selectedSourceIdentity(
  identity: OverlapIdentity,
): OverlapSourceCapture['identity'] | null {
  return identity.sourceVersion === undefined
    ? null
    : {
        changeRequestId: identity.changeRequestId,
        designVersion: identity.designVersion,
        sourceVersion: identity.sourceVersion,
        headSha: identity.headSha,
        baseSha: identity.baseSha,
      };
}
