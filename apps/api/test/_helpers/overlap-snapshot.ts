import { NO_DESIGN } from '../../src/change-requests/core/pipeline/in-flight/areas.js';
import { overlapIdentityOf } from '../../src/change-requests/core/pipeline/in-flight/overlap-identity.js';
import { selectOverlapSources } from '../../src/change-requests/core/pipeline/in-flight/overlap-sources.js';
import {
  snapshotOf,
  withSnapshotIdentity,
} from '../../src/dispatch/core/overlap-score/snapshot.js';
import { dcr, NOW, REPO } from './dispatch.js';

export function overlapSnapshotFixture(
  crId = 'source-cr',
  repositoryId = REPO,
  brief = 'original brief',
) {
  const sources = selectOverlapSources({
    brief,
    deliveries: [],
    revisions: [],
    intakeRecordIds: [],
  });
  if (sources === null) throw new Error('Missing fixture sources');
  const identity = overlapIdentityOf(crId, NO_DESIGN, [], 'base', { generation: 0, sources });
  const capture = { identity, sources };
  const initial = dcr(1, { repositoryId });
  const cr = withSnapshotIdentity(
    {
      ...initial,
      ref: { ...initial.ref, id: crId },
      overlapIdentity: identity,
      overlapSources: sources,
      codeMapVersion: 'fixture-map',
    },
    NOW,
  );
  const snapshot = snapshotOf(cr, NOW);
  if (snapshot === null) throw new Error('Missing fixture manifest');
  if (cr.overlapIdentity === undefined) throw new Error('Missing fixture identity');
  return { cr: { ...cr, overlapIdentity: cr.overlapIdentity }, snapshot, capture };
}
