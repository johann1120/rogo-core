// Circumstance C22 on the real workflow with verification ON (plan-review-on-the-shared-doer-
// reviewer-base 4.3): does `local_verification` write into the worktree between the developer's
// delivery and its code review — and so make every review of it stale?
//
// The real v9 CR workflow (`_doer-reviewer.ts`: @temporalio/testing's local server, every workflow
// task restored from history, every execution replayed at the end) over a REAL git worktree: each
// phase's developer edits it and its tree is pinned as the executor pins it (`pinDeliveredTree`,
// the delivery-only exclusion set and its marker); `local_verification` is the REAL system agent
// (`verifyHandler`) running the repository's quick checks through the REAL runner
// (`ChildProcessVerificationRunner`, npm, no install); code review takes the tree it is dispatched
// on as the engine does (`treeUnderReviewOf`) and asks the Staleness service (`reviewStalenessOf`),
// ending undelivered with its message when stale, as the engine's reviewer run does. The phase gate
// runs verification first (`verify-before-review`), so every review sees the tree verification
// left behind.
//
// Finding: verification itself leaves the tree as the developer delivered it — it writes no file
// into the worktree (the listing, ignored files included, is unchanged), so a review after it is
// current. A repository's OWN checks can write into the worktree: an ignored file is in no tree,
// but an un-ignored one makes the tree under review differ, and the gate parks the code review as
// stale, naming both trees — the second case below.

/* eslint-disable security/detect-non-literal-fs-filename -- a temporary repository this spec creates */

import { appendFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { simpleGit } from 'simple-git';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import {
  type JudgedDelivery,
  reviewStalenessOf,
} from '../../src/change-requests/core/doer-reviewer/delivery.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  pinDeliveredTree,
  treeUnderReviewOf,
} from '../../src/change-requests/core/review-protocol/delivered-tree.js';
import { verifyHandler } from '../../src/change-requests/infrastructure/agents/system/verify.js';
import { ChildProcessVerificationRunner } from '../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
} from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  type IRepositoryService,
  registerRepositoryService,
  resetRepositoryService,
} from '../../src/organization/core/ports/RepositoryService.port.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  registerGitService,
  resetGitService,
} from '../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { approved, bundleDesignWorkflow, PLAN } from './_design-correction.js';
import {
  type DoerReviewerWorld,
  doerReviewerWorld,
  inputWith,
  levelled,
  renumbered,
  until,
} from './_doer-reviewer.js';
import { readV9Evidence } from './_v9.js';

const DOCS = '_rogo/change-requests/CR-1-stale';

function row(id: string, activityType: string): WorkflowStepRow {
  return { id, stepIndex: 0, nextStepIndex: null, kind: 'activity', activityType, config: {} };
}
const IMPLEMENTATION: WorkflowStepRow = {
  id: 'implementation',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'child_workflow',
  activityType: null,
  config: { workflowKind: 'phase' },
};
const CODE_REVIEW: WorkflowStepRow = {
  id: 'code-review',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'gate_cycle',
  activityType: null,
  config: {
    producerActivityType: 'developer',
    validatorActivityTypes: ['local_verification', 'code_review_l2'],
    validatorRoles: { local_verification: 'local_check', code_review_l2: 'reviewer' },
    maxCycles: 5,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    onExhausted: 'block',
  },
};
// A planner, then each phase's developer under the code-review gate — rows carrying their level,
// so the reviewer is handed the delivery it reviews by id (3.1).
const input = () =>
  levelled(
    inputWith(
      renumbered([row(`opening-${PLAN}`, PLAN), IMPLEMENTATION]),
      renumbered([row('work', 'developer'), CODE_REVIEW]),
    ),
  );

// Every path in the worktree, ignored ones included, but git's own.
async function listing(root: string, rel = ''): Promise<string[]> {
  const entries = await readdir(path.join(root, rel), { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (child === '.git') continue;
    if (entry.isDirectory()) out.push(...(await listing(root, child)));
    else out.push(child);
  }
  return out.toSorted((a, b) => a.localeCompare(b));
}

// The worktree a delivery's trees are taken of, as the executor and the engine name it.
function targetOf(repo: string, cr: string) {
  return {
    changeRequestId: cr,
    worktreePath: repo,
    crDocsDir: path.join(repo, DOCS),
    repositoryId: 'repo-1',
  };
}

const failed = (call: ExecuteActivityFnInput, message: string): ExecuteActivityFnResult => ({
  activityRecordId: call.recordId ?? 'missing-preallocated-owner',
  result: { status: 'failed', outputData: null, artifacts: [], errorMessage: message },
});

describe('C22 with verification on: what local_verification leaves in the worktree (natural Temporal)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  let repo: string;
  let log: string;
  let scratch: string;
  beforeAll(async () => {
    bundle = await bundleDesignWorkflow();
  }, 120_000);

  beforeEach(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'rogo-stale-sim-'));
    repo = path.join(scratch, 'wt');
    log = path.join(scratch, 'runs.log');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await mkdir(path.join(repo, 'checks'), { recursive: true });
    await writeFile(log, '');
    const g = simpleGit(repo);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(repo, '.gitignore'), 'node_modules/\n.env\ncoverage/\n');
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    await g.add('.');
    await g.commit('init');
    registerGitService(
      new SimpleGitService(
        repo,
        new FakeGitAuthProvider(),
        (id) => Promise.resolve(id),
        () => Promise.resolve('stale'),
      ),
    );
    registerRepositoryService({
      findById: () => Promise.resolve({ id: 'repo-1', settings: {} }),
    } as unknown as IRepositoryService);
  });

  afterEach(async () => {
    resetGitService();
    resetRepositoryService();
    await rm(scratch, { recursive: true, force: true });
  });

  // The repository's quick checks: `lint` and `test`, each logging its run outside the worktree;
  // `test` also writes what its `write` argument names, inside the worktree.
  async function checks(testWrites: string | null): Promise<void> {
    await writeFile(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        private: true,
        scripts: {
          lint: 'node checks/run.js lint',
          test: ['node checks/run.js test', ...(testWrites === null ? [] : [testWrites])].join(' '),
        },
      }),
    );
    await writeFile(
      path.join(repo, 'checks', 'run.js'),
      [
        "const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');",
        "const path = require('node:path');",
        String.raw`appendFileSync(${JSON.stringify(log)}, process.argv[2] + '\n');`,
        'const out = process.argv[3];',
        "if (out) { mkdirSync(path.dirname(out), { recursive: true }); writeFileSync(out, 'report'); }",
      ].join('\n'),
    );
    const g = simpleGit(repo);
    await g.add('.');
    await g.commit('checks');
  }

  // The scenario: each developer's delivery pinned; the real local_verification, with the
  // worktree's listing before and after it; each code review on the tree it is dispatched on.
  interface Seen {
    delivered: Map<string, JudgedDelivery>;
    verified: { before: string[]; after: string[] }[];
    reviews: { recordId: string; status: string; message?: string }[];
  }
  function scenario(seen: Seen) {
    return async (
      call: ExecuteActivityFnInput,
      world: DoerReviewerWorld,
    ): Promise<ExecuteActivityFnResult> => {
      const recordId = call.recordId ?? 'missing-preallocated-owner';
      const cr = world.input.changeRequestId;
      if (call.activityType === 'developer') {
        const n = seen.delivered.size + 1;
        await writeFile(
          path.join(repo, 'src', `phase-${String(n)}.ts`),
          `export const p = ${String(n)};\n`,
        );
        await mkdir(path.join(repo, DOCS, 'implementation'), { recursive: true });
        appendFileSync(
          path.join(repo, DOCS, 'implementation', 'changes.md'),
          `- phase ${String(n)}\n`,
        );
        const pinned = await pinDeliveredTree(targetOf(repo, cr), recordId);
        seen.delivered.set(recordId, {
          recordId,
          activityType: 'developer',
          delivered: {
            digest: pinned.deliveredTree,
            tree: pinned.deliveredTree,
            treeExclusion: pinned.treeExclusion,
          },
        });
        return approved(call, { delivered: pinned });
      }
      if (call.activityType === 'local_verification') {
        const before = await listing(repo);
        const result = await verifyHandler(
          {
            repositoryId: 'repo-1',
            changeRequestId: cr,
            activityRecordId: recordId,
            worktreePath: repo,
            crDocsDir: path.join(repo, DOCS),
            phase: null,
          } as unknown as AgentContext,
          new ChildProcessVerificationRunner(() => Promise.resolve(null)),
        );
        seen.verified.push({ before, after: await listing(repo) });
        return { activityRecordId: recordId, result: { ...result, artifacts: [] } };
      }
      if (call.activityType === 'code_review_l2') {
        const judged =
          call.reviewed === undefined ? undefined : seen.delivered.get(call.reviewed.recordId);
        if (judged === undefined)
          throw new Error('code review was not handed the delivery it reviews');
        const staleness = reviewStalenessOf({
          judged,
          underReview: judged,
          treeUnderReview: await treeUnderReviewOf(targetOf(repo, cr)),
        });
        // The reviewer's own document, written after its dispatch snapshot.
        await writeFile(path.join(repo, DOCS, 'implementation', 'code-review.md'), '# Review\n');
        if (staleness.status === 'stale') {
          seen.reviews.push({ recordId, status: 'stale', message: staleness.message });
          return failed(call, `code_review_l2: ${staleness.message}`);
        }
        seen.reviews.push({ recordId, status: staleness.status });
        return approved(call);
      }
      // Every other call: approved, as the world answers it (the planner's two phases).
      return approved(call);
    };
  }

  it('C22 (verification on): local_verification writes nothing into the worktree — every review after it is current', async () => {
    await checks(null);
    const seen: Seen = { delivered: new Map(), verified: [], reviews: [] };
    const world = await doerReviewerWorld(bundle, { input: input(), execute: scenario(seen) });
    expect(world.states.at(-1)?.lifecycle).toMatchObject({
      kind: 'terminal',
      outcome: 'completed',
    });
    // Two phases, each verified for real — its quick checks ran — then reviewed.
    expect(seen.delivered.size).toBe(2);
    expect(seen.verified).toHaveLength(2);
    expect(seen.verified.every(({ before, after }) => after.join('\n') === before.join('\n'))).toBe(
      true,
    );
    await expect(readFile(log, 'utf8')).resolves.toBe('lint\ntest\nlint\ntest\n');
    expect(seen.reviews.map((review) => review.status)).toEqual(['current', 'current']);
  }, 180_000);

  it('C22 (verification on): a check that writes an un-ignored file into the worktree makes the review stale — the gate parks, naming both trees', async () => {
    await checks('reports/out.txt');
    const seen: Seen = { delivered: new Map(), verified: [], reviews: [] };
    let reason = '';
    const world = await doerReviewerWorld(bundle, {
      input: input(),
      execute: scenario(seen),
      run: async (current) => {
        await until('the code review parks', () =>
          current.states.some((state) => state.park !== null),
        );
        const ref = current.states.find((state) => state.park !== null)?.park?.reasonRef;
        if (ref != null)
          reason = JSON.stringify(readV9Evidence(current.env.nativeConnection, ref.id));
      },
    });
    const park = world.states.find((state) => state.park !== null)?.park;
    expect(park?.stepKey).toMatch(/code-review$/);
    expect(seen.verified[0]?.after).toContain('reports/out.txt');
    expect(seen.verified[0]?.before).not.toContain('reports/out.txt');
    const [review] = seen.reviews;
    const delivered = [...seen.delivered.values()][0]?.delivered.tree ?? '';
    expect(review?.status).toBe('stale');
    expect(review?.message).toContain(delivered);
    expect(reason).toContain('stale review');
    expect(reason).toContain(delivered);
  }, 180_000);

  it('C22 (verification on): an ignored file a check writes changes no tree — the review is current', async () => {
    await checks('coverage/out.txt');
    const seen: Seen = { delivered: new Map(), verified: [], reviews: [] };
    const world = await doerReviewerWorld(bundle, { input: input(), execute: scenario(seen) });
    expect(world.states.at(-1)?.lifecycle).toMatchObject({
      kind: 'terminal',
      outcome: 'completed',
    });
    expect(seen.verified[0]?.after).toContain('coverage/out.txt');
    expect(seen.reviews.map((review) => review.status)).toEqual(['current', 'current']);
  }, 180_000);
});
