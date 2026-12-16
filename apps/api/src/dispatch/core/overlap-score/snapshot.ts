import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import type { DispatchChangeRequest } from '../facts/facts.js';
import type { OverlapIdentity } from '../ports/OverlapScoreStore.port.js';
import type { OverlapSources } from '../ports/OverlapSources.port.js';

import { defaultOverlapResources, type ResourceRegistry } from './resources/index.js';
export const CHURN_WINDOW_MS = 90 * 86_400_000;
export const CHURN_FRESHNESS_MS = 86_400_000;
export interface OverlapSnapshot {
  readonly id: string;
  readonly repositoryId: string;
  readonly changeRequestId: string;
  readonly identity: OverlapIdentity;
  readonly sources: OverlapSources;
  readonly codeMapVersion: string;
  readonly files: DispatchChangeRequest['files'];
  readonly extractorPolicy: string;
  readonly churn: {
    readonly asOf: string;
    readonly since: string;
    readonly expiresAt: string;
    readonly freshnessMs: number;
    readonly policy: 'fixed-window-v1';
  };
}

// A bounded, named freshness window. The epoch is stable across sweeps, unlike Date.now().
export function snapshotOf(
  cr: DispatchChangeRequest,
  now: Date,
  freshnessMs = CHURN_FRESHNESS_MS,
  registry: ResourceRegistry = defaultOverlapResources,
): OverlapSnapshot | null {
  if (!Number.isSafeInteger(freshnessMs) || freshnessMs < 60_000 || freshnessMs > 7 * 86_400_000)
    throw new Error('Overlap churn freshness must be between one minute and seven days');
  const identity = cr.overlapIdentity;
  const sources = cr.overlapSources;
  if (
    identity === undefined ||
    sources == null ||
    identity.sourceVersion === undefined ||
    identity.sourceVersion === 'unavailable' ||
    cr.codeMapVersion === undefined
  )
    return null;
  const asOf = Math.floor(now.getTime() / freshnessMs) * freshnessMs;
  const manifest = {
    repositoryId: cr.ref.repositoryId,
    changeRequestId: cr.ref.id,
    identity: {
      changeRequestId: identity.changeRequestId,
      designVersion: identity.designVersion,
      sourceVersion: identity.sourceVersion,
      headSha: identity.headSha,
      baseSha: identity.baseSha,
    },
    sources,
    codeMapVersion: cr.codeMapVersion,
    files: cr.files,
    extractorPolicy: registry.policyIdentity(),
    churn: {
      asOf: new Date(asOf).toISOString(),
      since: new Date(asOf - CHURN_WINDOW_MS).toISOString(),
      expiresAt: new Date(asOf + freshnessMs).toISOString(),
      freshnessMs,
      policy: 'fixed-window-v1' as const,
    },
  };
  return structuredClone({ ...manifest, id: sha256(canonicalJson(manifest)) });
}

export function withSnapshotIdentity(
  cr: DispatchChangeRequest,
  now: Date,
  freshnessMs = CHURN_FRESHNESS_MS,
  registry: ResourceRegistry = defaultOverlapResources,
): DispatchChangeRequest {
  const snapshot = snapshotOf(cr, now, freshnessMs, registry);
  if (snapshot === null) return cr;
  return { ...cr, overlapIdentity: { ...snapshot.identity, snapshotId: snapshot.id } };
}
