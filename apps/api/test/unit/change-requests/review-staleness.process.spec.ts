// plan-review-on-the-shared-doer-reviewer-base 4.3 — a verdict names the delivery it judged, and a
// verdict on any other is stale. The Staleness service (`doer-reviewer/delivery.ts`
// `reviewStalenessOf`) on its own; the one delivery-only exclusion set both trees are taken with,
// against REAL git (`review-protocol/delivered-tree.ts` over `SimpleGitService`): changed code with
// the same HEAD is refused, unchanged code with a newer document commit is not, and what Rogo and
// the reviewers write into the CR docs folder — or `local_verification` places at the checks env
// path — changes no tree; a legacy tree (taken without the set) reads `not_checked`, never stale.
// The engine's use of it — a reviewer's run refused undelivered, the gate parking on it — is the
// contract suite's "stale `reviewed` refused" case and circumstance C22.

/* eslint-disable security/detect-non-literal-fs-filename -- a temporary repository this spec creates */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  deliveredIdentityOf,
  type JudgedDelivery,
  reviewStalenessOf,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { DELIVERY_TREE_EXCLUSION } from '../../../src/change-requests/core/domain/delivery-only-paths.js';
import {
  pinDeliveredTree,
  treeUnderReviewOf,
} from '../../../src/change-requests/core/review-protocol/delivered-tree.js';
import {
  type IRepositoryService,
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const CR_ID = 'cr-1';
const DOCS = '_rogo/change-requests/CR-1-stale';

describe('the delivered tree and the tree under review, with the one exclusion set (real git)', () => {
  let repo: string;
  let settings: Record<string, unknown>;
  const target = () => ({
    changeRequestId: CR_ID,
    worktreePath: repo,
    crDocsDir: path.join(repo, DOCS),
    repositoryId: 'repo-1',
  });
  const edit = async (rel: string, body: string) => {
    await mkdir(path.dirname(path.join(repo, rel)), { recursive: true });
    await writeFile(path.join(repo, rel), body);
  };
  // The developer's delivery (an uncommitted edit, its `changes.md`), pinned as the executor pins
  // it, and the Staleness service on the tree a reviewer is dispatched on now.
  async function delivered(): Promise<JudgedDelivery> {
    await edit('src/a.ts', 'export const a = 2;\n');
    await edit(`${DOCS}/implementation/changes.md`, '# Changes\n');
    const pinned = await pinDeliveredTree(target(), 'dev-1');
    expect(pinned.treeExclusion).toBe(DELIVERY_TREE_EXCLUSION);
    return {
      recordId: 'dev-1',
      activityType: 'developer',
      delivered: {
        digest: pinned.deliveredTree,
        tree: pinned.deliveredTree,
        treeExclusion: pinned.treeExclusion,
      },
    };
  }
  async function stalenessNow(delivery: JudgedDelivery) {
    return reviewStalenessOf({
      judged: delivery,
      underReview: delivery,
      treeUnderReview: await treeUnderReviewOf(target()),
    });
  }

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'rogo-stale-review-'));
    const g = simpleGit(repo);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await edit('src/a.ts', 'export const a = 1;\n');
    await edit('.gitignore', 'node_modules/\n');
    await g.add('.');
    await g.commit('init');
    settings = {};
    registerGitService(
      new SimpleGitService(
        repo,
        new FakeGitAuthProvider(),
        (id) => Promise.resolve(id),
        () => Promise.resolve(CR_ID),
      ),
    );
    registerRepositoryService({
      findById: () => Promise.resolve({ id: 'repo-1', settings }),
    } as unknown as IRepositoryService);
  });

  afterEach(async () => {
    resetGitService();
    resetRepositoryService();
    await rm(repo, { recursive: true, force: true });
  });

  it('changed code with the same HEAD is refused', async () => {
    const delivery = await delivered();
    const head = (await simpleGit(repo).revparse(['HEAD'])).trim();
    await edit('src/a.ts', 'export const a = 3;\n');
    expect((await simpleGit(repo).revparse(['HEAD'])).trim()).toBe(head);
    const staleness = await stalenessNow(delivery);
    expect(staleness.status).toBe('stale');
    expect(staleness.status === 'stale' ? staleness.message : '').toContain(
      `developer record dev-1's delivered tree ${delivery.delivered.tree ?? ''}`,
    );
  });

  it('unchanged code with a newer document commit is not', async () => {
    const delivery = await delivered();
    const g = simpleGit(repo);
    await edit(`${DOCS}/steps/phase-1--code-review/cycle-1/output.md`, '# Output\n');
    await g.add(DOCS);
    await g.commit('docs: the step trail');
    expect(await stalenessNow(delivery)).toEqual({ status: 'current' });
    // The committer's commit of the whole tree — the code with its documents — is no change either.
    await g.add('.');
    await g.commit('phase 1');
    expect(await stalenessNow(delivery)).toEqual({ status: 'current' });
  });

  it('what the reviewers write into the docs folder, and the checks env file, change no tree', async () => {
    settings = { verification: { envPath: 'config/checks.env' } };
    const delivery = await delivered();
    await edit(`${DOCS}/implementation/code-review.md`, '# Code review\n');
    await edit(`${DOCS}/plan.yaml`, 'phases: []\n');
    // Not ignored by the repository: left out by the set all the same.
    await edit('config/checks.env', 'TOKEN=one\n');
    expect(await stalenessNow(delivery)).toEqual({ status: 'current' });
    // Anything else written after the delivery is a change.
    await edit('coverage/report.txt', 'covered\n');
    expect((await stalenessNow(delivery)).status).toBe('stale');
  });

  it('a legacy tree, taken without the set, is never stale: `not_checked`', async () => {
    await edit('src/a.ts', 'export const a = 2;\n');
    const legacyTree = await new SimpleGitService(
      repo,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(id),
      () => Promise.resolve(CR_ID),
    ).snapshotWorkingTree(repo);
    await edit('src/a.ts', 'export const a = 3;\n');
    const legacy = deliveredIdentityOf({
      shape: 'structured',
      summary: 's',
      contractId: 'developer@1',
      deliveredTree: legacyTree,
    });
    const delivery: JudgedDelivery = {
      recordId: 'dev-0',
      activityType: 'developer',
      delivered: legacy,
    };
    expect((await stalenessNow(delivery)).status).toBe('not_checked');
  });
});
