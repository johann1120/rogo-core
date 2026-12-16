import { describe, expect, it } from 'vitest';
import {
  evidenceDigest,
  gatherEvidence,
  SCORE_POLICY_VERSION,
} from '../../../src/dispatch/core/overlap-score/evidence.js';
import { collisionFloor } from '../../../src/dispatch/core/overlap-score/floor.js';
import { scorePolicyVersion } from '../../../src/dispatch/core/overlap-score/overlap-policy.js';
import { defaultOverlapResources } from '../../../src/dispatch/core/overlap-score/resources/index.js';
import type {
  CollisionRule,
  ResourceExtractor,
} from '../../../src/dispatch/core/overlap-score/resources/types.js';
import { snapshotOf } from '../../../src/dispatch/core/overlap-score/snapshot.js';
import { dcr, dispatchFacts, NOW } from '../../_helpers/dispatch.js';
import { overlapSnapshotFixture } from '../../_helpers/overlap-snapshot.js';

const extractor: ResourceExtractor = {
  id: 'test-format',
  version: '1',
  description: 'Reads a test-only tenant resource format.',
  extract: (input) => ({
    facts: input.changes
      .filter((change) => change.path.endsWith('.tenant'))
      .map((change, inputIndex) => ({
        kind: 'tenant',
        key: change.after ?? '',
        completeness: 'complete' as const,
        provenance: {
          extractorId: 'test-format',
          path: change.path,
          source: 'committed' as const,
          inputIndex,
        },
      })),
    unknown: [],
    handledPaths: input.changes
      .filter((change) => change.path.endsWith('.tenant'))
      .map((change) => change.path),
    handledTargets: [],
  }),
};
const rule: CollisionRule = {
  id: 'test-tenant-collision',
  version: '1',
  condition: 'Both change the same tenant resource.',
  description: 'A shared tenant resource proves a collision.',
  evaluate: ({ left, right }) =>
    left.facts.some(
      (a) => a.kind === 'tenant' && right.facts.some((b) => b.kind === a.kind && b.key === a.key),
    )
      ? 'Both change the same tenant resource.'
      : null,
};

describe('resource registration reaches every judgement boundary', () => {
  it('changes the collision floor, policy, evidence digest and snapshot identity by registration', () => {
    const registry = defaultOverlapResources.with({ extractors: [extractor], rules: [rule] });
    const a = dcr(1);
    const b = dcr(2);
    const detail = {
      designVersion: 'design',
      headSha: 'head',
      baseSha: 'base',
      documents: [],
      diff: null,
      churn: [],
      changes: [{ path: 'resource.tenant', before: null, after: 'shared-tenant' }],
    };
    const pair = gatherEvidence(
      a,
      b,
      dispatchFacts(),
      new Map([
        [a.ref.id, detail],
        [b.ref.id, detail],
      ]),
    );
    if (pair === null) throw new Error('Missing pair fixture');
    expect(collisionFloor(pair, registry)).toBe('Both change the same tenant resource.');
    expect(collisionFloor(pair)).toBeNull();
    expect(scorePolicyVersion(registry)).not.toBe(SCORE_POLICY_VERSION);
    expect(evidenceDigest(pair, registry)).not.toBe(evidenceDigest(pair));
    const fixture = overlapSnapshotFixture();
    const before = snapshotOf(fixture.cr, NOW);
    const after = snapshotOf(fixture.cr, NOW, undefined, registry);
    expect(after?.id).not.toBe(before?.id);
    expect(after?.extractorPolicy).toBe(registry.policyIdentity());
  });
});
