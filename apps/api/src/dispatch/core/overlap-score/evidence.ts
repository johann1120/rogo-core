import type { OverlapIdentity, StoredOverlapScore } from '../ports/OverlapScoreStore.port.js';

export type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';

import type { WorkFiles } from '@rogo/api-schemas';
import type { AreaTree } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { areaTreeVersionOf } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { PathBlobChange } from '../../../shared/core/ports/GitService.port.js';
import type { DispatchChangeRequest, DispatchFacts } from '../facts/facts.js';
import { collide } from '../facts/meet.js';

import { scorePolicyVersion } from './overlap-policy.js';
import { defaultOverlapResources, type ResourceRegistry } from './resources/index.js';
import type { ResourceExtraction } from './resources/types.js';

export const SCORE_POLICY_VERSION = scorePolicyVersion();

// Every field is a persisted fact, also readable by admission without git. A design revision
// includes its content digest. A missing code head is null, never the current default-branch tip.

export interface PairIdentity {
  left: OverlapIdentity;
  right: OverlapIdentity;
  codeMapVersion: string;
}

export interface OverlapDetails extends Omit<OverlapIdentity, 'changeRequestId'> {
  resources?: ResourceExtraction;
  databaseKeys?: readonly string[];
  documents: readonly {
    path: string;
    content: string;
    provenance?: import('../ports/OverlapSources.port.js').OverlapDocumentSource;
  }[];
  diff: string | null;
  changes: readonly PathBlobChange[];
  churn: readonly { path: string; commits90d: number }[];
}

export interface OverlapParty extends OverlapIdentity {
  resources?: ResourceExtraction;
  databaseKeys?: readonly string[];
  title: string;
  areas: readonly string[];
  files: WorkFiles | null;
  changedAreas: DispatchChangeRequest['changed'];
  documents: OverlapDetails['documents'];
  diff: string | null;
  changes: readonly PathBlobChange[];
  churn: OverlapDetails['churn'];
}

export interface PairEvidence extends PairIdentity {
  customerId: string;
  repositoryId: string;
  pairKey: string;
  left: OverlapParty;
  right: OverlapParty;
  areasMet: readonly { left: string; right: string }[];
  sharedFiles: readonly string[];
  hubs: readonly string[];
  codeMap: AreaTree | null;
}

// By UTF-16 code unit, as a default sort orders: a stored pair key never moves.
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export function pairKeyOf(a: string, b: string): string {
  return [a, b].toSorted(byCodeUnit).join(':');
}

export function codeMapVersionOf(tree: AreaTree | undefined): string {
  if (tree === undefined) return 'no-code-map';
  return areaTreeVersionOf(tree);
}

export function evidenceDigest(
  pair: PairIdentity,
  registry: ResourceRegistry = defaultOverlapResources,
): string {
  const identities = [pair.left, pair.right]
    .map(({ changeRequestId, designVersion, headSha, baseSha, sourceVersion, snapshotId }) => ({
      changeRequestId,
      designVersion,
      sourceVersion,
      snapshotId,
      headSha,
      baseSha,
    }))
    .toSorted((a, b) => a.changeRequestId.localeCompare(b.changeRequestId));
  return sha256(
    canonicalJson({
      identities,
      codeMapVersion: pair.codeMapVersion,
      policy: scorePolicyVersion(registry),
    }),
  );
}

// One acceptance rule for cheap cache lookup and locked admission, independent of side order.
export function scoreEvidenceMatches(
  score: StoredOverlapScore | null,
  pair: PairIdentity,
): boolean {
  if (
    score?.pairKey !== pairKeyOf(pair.left.changeRequestId, pair.right.changeRequestId) ||
    score.evidenceDigest !== evidenceDigest(pair)
  )
    return false;
  if (pair.left.snapshotId === undefined && pair.right.snapshotId === undefined) return true;
  if (
    pair.left.snapshotId === undefined ||
    pair.right.snapshotId === undefined ||
    score.policyVersion !== SCORE_POLICY_VERSION
  )
    return false;
  const snapshots = new Map([
    [pair.left.changeRequestId, pair.left.snapshotId],
    [pair.right.changeRequestId, pair.right.snapshotId],
  ]);
  return (
    score.leftChangeRequestId !== score.rightChangeRequestId &&
    snapshots.has(score.leftChangeRequestId) &&
    snapshots.has(score.rightChangeRequestId) &&
    score.leftSnapshotId === snapshots.get(score.leftChangeRequestId) &&
    score.rightSnapshotId === snapshots.get(score.rightChangeRequestId)
  );
}

function party(cr: DispatchChangeRequest, details: OverlapDetails): OverlapParty {
  return {
    ...details,
    changeRequestId: cr.ref.id,
    title: cr.ref.title,
    areas: [
      ...new Set([
        ...cr.declared,
        ...cr.designed,
        ...cr.changed.filter((a) => !a.viaHubsOnly).map((a) => a.functionalAreaId),
      ]),
    ],
    files: cr.files,
    changedAreas: cr.changed,
  };
}

export function gatherEvidence(
  candidate: DispatchChangeRequest,
  other: DispatchChangeRequest,
  facts: Pick<DispatchFacts, 'customerId' | 'trees' | 'capabilities'>,
  details: ReadonlyMap<string, OverlapDetails>,
): PairEvidence | null {
  if (candidate.ref.repositoryId !== other.ref.repositoryId) return null;
  const a = details.get(candidate.ref.id);
  const b = details.get(other.ref.id);
  if (a === undefined || b === undefined) return null;
  const sides = [party(candidate, a), party(other, b)].toSorted((x, y) =>
    x.changeRequestId.localeCompare(y.changeRequestId),
  );
  const left = sides[0];
  const right = sides[1];
  if (left === undefined || right === undefined) return null;
  const repositoryId = candidate.ref.repositoryId;
  const tree = facts.trees.get(repositoryId);
  const areasMet = left.areas.flatMap((l) =>
    right.areas.flatMap((r) =>
      collide(
        facts,
        { repositoryId, functionalAreaId: l },
        { repositoryId, functionalAreaId: r },
      ) === null
        ? []
        : [{ left: l, right: r }],
    ),
  );
  const rightPaths = new Set(right.files?.paths.map((path) => path.toLowerCase()));
  return {
    customerId: facts.customerId,
    repositoryId,
    pairKey: pairKeyOf(left.changeRequestId, right.changeRequestId),
    left,
    right,
    codeMapVersion: codeMapVersionOf(tree),
    codeMap: tree ?? null,
    hubs: tree?.hubs ?? [],
    areasMet,
    sharedFiles: left.files?.paths.filter((path) => rightPaths.has(path.toLowerCase())) ?? [],
  };
}
