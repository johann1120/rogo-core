// plan-review-on-the-shared-doer-reviewer-base 4.3 — a verdict names the delivery it judged, and a
// verdict on any other is stale. The Staleness service (`doer-reviewer/delivery.ts`
// `reviewStalenessOf`) on its own; the one delivery-only exclusion set both trees are taken with,
// against REAL git (`review-protocol/delivered-tree.ts` over `SimpleGitService`): changed code with
// the same HEAD is refused, unchanged code with a newer document commit is not, and what Rogo and
// the reviewers write into the CR docs folder — or `local_verification` places at the checks env
// path — changes no tree; a legacy tree (taken without the set) reads `not_checked`, never stale.
// The engine's use of it — a reviewer's run refused undelivered, the gate parking on it — is the
// contract suite's "stale `reviewed` refused" case and circumstance C22.

// Its real-process cases are `review-staleness.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).

import { flatLegacyView, readDoerDelivery } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  deliveredIdentityOf,
  type JudgedDelivery,
  reviewedPartOf,
  reviewStalenessOf,
  type TreeUnderReview,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  DELIVERY_TREE_EXCLUSION,
  deliveryOnlyPaths,
} from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CR_ID = 'cr-1';
const DOCS = '_rogo/change-requests/CR-1-stale';

function judged(
  over: Partial<JudgedDelivery['delivered']> = {},
  recordId = 'dev-1',
): JudgedDelivery {
  return {
    recordId,
    activityType: 'developer',
    delivered: {
      digest: 'tree-a',
      tree: 'tree-a',
      treeExclusion: DELIVERY_TREE_EXCLUSION,
      ...over,
    },
  };
}

const under = (tree: string): TreeUnderReview => ({ tree, exclusion: DELIVERY_TREE_EXCLUSION });

describe('the one delivery-only set (`deliveryOnlyPaths`)', () => {
  it('leaves out the CR docs folder, whole, and the checks env file', () => {
    const crDocsDir = '/wt/_rogo/change-requests/CR-12-review-follow-ups';
    expect(deliveryOnlyPaths({ worktreePath: '/wt', crDocsDir })).toStrictEqual([
      '_rogo/change-requests/CR-12-review-follow-ups',
      '.env',
    ]);
    expect(
      deliveryOnlyPaths({
        worktreePath: '/wt',
        crDocsDir,
        settings: { verification: { envPath: 'apps/api/.env.local' } },
      }),
    ).toStrictEqual(['_rogo/change-requests/CR-12-review-follow-ups', 'apps/api/.env.local']);
    // A refused envPath is never placed: nothing to leave out for it.
    expect(
      deliveryOnlyPaths({
        worktreePath: '/wt',
        crDocsDir: '/elsewhere/CR-1',
        settings: { verification: { envPath: '../out' } },
      }),
    ).toStrictEqual([]);
    expect(deliveryOnlyPaths({ worktreePath: '/wt', crDocsDir: '/wt' })).toStrictEqual(['.env']);
  });
});

describe('the Staleness service (`reviewStalenessOf`)', () => {
  it('is current on the delivery under review, its tree the one the reviewer was dispatched on', () => {
    expect(
      reviewStalenessOf({
        judged: judged(),
        underReview: judged(),
        treeUnderReview: under('tree-a'),
      }),
    ).toEqual({ status: 'current' });
  });

  it('refuses a verdict on another record than the delivery under review, naming both', () => {
    const staleness = reviewStalenessOf({
      judged: judged({}, 'dev-1'),
      underReview: judged({ digest: 'tree-b', tree: 'tree-b' }, 'dev-2'),
      treeUnderReview: under('tree-a'),
    });
    expect(staleness.status).toBe('stale');
    const message = staleness.status === 'stale' ? staleness.message : '';
    expect(message).toContain('developer record dev-1');
    expect(message).toContain('developer record dev-2');
  });

  it('refuses a verdict on a record that delivered again since, naming both digests', () => {
    const staleness = reviewStalenessOf({
      judged: judged(),
      underReview: judged({ digest: 'tree-b', tree: 'tree-b' }),
      treeUnderReview: under('tree-a'),
    });
    expect(staleness).toMatchObject({ status: 'stale' });
    const message = staleness.status === 'stale' ? staleness.message : '';
    expect(message).toContain('tree-a');
    expect(message).toContain('tree-b');
  });

  it('refuses a tree under review other than the delivered tree, naming both digests', () => {
    expect(
      reviewStalenessOf({
        judged: judged(),
        underReview: judged(),
        treeUnderReview: under('tree-x'),
      }),
    ).toEqual({
      status: 'stale',
      message:
        "stale review: the tree under review tree-x is not developer record dev-1's delivered tree tree-a",
    });
  });

  it('reads a legacy tree (taken without the exclusion set) as `not_checked`, never stale', () => {
    for (const treeExclusion of [null, 'some-older-set@0']) {
      expect(
        reviewStalenessOf({
          judged: judged({ treeExclusion }),
          underReview: judged({ treeExclusion }),
          treeUnderReview: under('tree-x'),
        }).status,
      ).toBe('not_checked');
    }
  });

  it('reads a tree under review that could not be taken, or none, as `not_checked`', () => {
    for (const treeUnderReview of [null, { unreadable: 'git is down' }] as const) {
      expect(
        reviewStalenessOf({ judged: judged(), underReview: judged(), treeUnderReview }).status,
      ).toBe('not_checked');
    }
  });

  it('compares a delivery with no tree by its record and digest alone', () => {
    const design = judged({ digest: 'payload-1', tree: null, treeExclusion: null }, 'arch-1');
    expect(
      reviewStalenessOf({ judged: design, underReview: design, treeUnderReview: null }),
    ).toEqual({ status: 'current' });
    expect(
      reviewStalenessOf({ judged: design, underReview: null, treeUnderReview: null }).status,
    ).toBe('current');
  });

  it("names the judged delivery in a verdict's `reviewed` part: record, digest, upstream", () => {
    const upstream = [{ level: 'planner', recordId: 'plan-1' }];
    expect(reviewedPartOf(judged(), upstream)).toEqual({
      recordId: 'dev-1',
      delivered: 'tree-a',
      upstream,
    });
    expect(reviewedPartOf(null, [])).toEqual({ recordId: null, delivered: null, upstream: [] });
  });
});

// A developer's record in the delivery layout, with the `delivered` fields given.
function layout(delivered: Record<string, unknown>) {
  return {
    shape: 'structured',
    summary: 's',
    contractId: 'developer@1',
    identity: { side: 'doer', recordId: 'dev-1', activityType: 'developer', stepKey: 'k/cycle-1' },
    payload: { summary: ['s'] },
    delivered: { documents: [], ...delivered },
  };
}

describe('what a delivery delivered, read through the reader (`deliveredIdentityOf`)', () => {
  it('reads a marked tree, its marker and its digest', () => {
    const record = layout({
      deliveredTree: 'tree-a',
      treeExclusion: DELIVERY_TREE_EXCLUSION,
      payloadDigest: 'p1',
    });
    expect(deliveredIdentityOf(record)).toEqual({
      digest: 'tree-a',
      tree: 'tree-a',
      treeExclusion: DELIVERY_TREE_EXCLUSION,
    });
    // The flat legacy view has no marker: no flat record had one.
    expect(flatLegacyView(record)).not.toHaveProperty('treeExclusion');
  });

  it('reads a legacy flat `deliveredTree` without a marker, and a tree-less doer by its payload fingerprint', () => {
    const legacy = {
      shape: 'structured',
      summary: 's',
      contractId: 'developer@1',
      deliveredTree: 'tree-a',
    };
    expect(readDoerDelivery(legacy, { side: 'doer' }).delivered.treeExclusion).toBeNull();
    expect(deliveredIdentityOf(legacy)).toEqual({
      digest: 'tree-a',
      tree: 'tree-a',
      treeExclusion: null,
    });
    expect(deliveredIdentityOf(layout({ payloadDigest: 'p1' }))).toEqual({
      digest: 'p1',
      tree: null,
      treeExclusion: null,
    });
  });
});

describe('the fake git service, content-addressed', () => {
  it('gives the same files the same tree id, and the delivery-only paths change none', async () => {
    const git = new FakeGitService(createInMemoryStore());
    const wt = '/fake/adhoc/stale';
    await git.writeFile(wt, 'src/a.ts', 'a');
    const exclude = [DOCS, '.env'];
    const first = await git.snapshotDeliveredTree(wt, CR_ID, 'dev-1', { exclude });
    await git.writeFile(wt, `${DOCS}/implementation/code-review.md`, 'review');
    await git.writeFile(wt, '.env', 'TOKEN=1');
    expect(await git.snapshotWorkingTree(wt, { exclude })).toBe(first);
    await git.writeFile(wt, 'src/a.ts', 'b');
    expect(await git.snapshotWorkingTree(wt, { exclude })).not.toBe(first);
  });
});
