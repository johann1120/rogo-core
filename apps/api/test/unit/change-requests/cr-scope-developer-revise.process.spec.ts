/* eslint-disable security/detect-non-literal-fs-filename */
// The developer fixes at change-request scope (final-review-sends-fixes-to-developer 2.1, 2.2):
// after the final review rejects, the developer runs a revise in no phase. Its context has no
// phase plan and no phase files — the failed list's files stand in; its base is its latest
// accepted delivery of ANY phase (phase 2's when phase 2 was last), `basePhaseId` and the
// delivered tree kept — until the final gate holds a delivery of its own; and what changed on the
// branch since that delivery that is only Rogo's records or a merge from origin is not counted
// against it by the revise-scope rule.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { developerContract } from '../../../src/change-requests/core/activities/developer/contract.js';
import type { SubmitFileChangesInput } from '../../../src/change-requests/core/activities/developer/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  reviseScopeFindings,
  withReviseWork,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

registerActivityContracts();

function report(...files: string[]): SubmitFileChangesInput {
  return {
    summary: ['The phase works.'],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: [`Changed ${filePath}.`],
    })),
    steps: [{ step: 'S1', status: 'done' }],
  };
}

// The final review's rejection, as a failed entry: a file of phase 1's, which phase 2's report
// never named.
const REJECTED: FailedEntry = {
  source: 'reviewer',
  reviewer: 'cr_reviewer',
  producer: 'developer',
  obligationId: 'rule.logger-only#1',
  ledgerDigest: 'd1',
  deliveryRecordId: 'p2-r2',
  reason: 'Logs with console.',
  toHold: 'Log through getLogger.',
  anchor: 'src/p1.ts:3',
  findingId: 'f1',
};

// ── 2.2: the base ────────────────────────────────────────────────────────────

function treePaths(judged: unknown): string[] {
  const work = (judged as { reviseWork?: { treeChanges?: { path: string }[] } }).reviseWork;
  return (work?.treeChanges ?? [])
    .map((change) => change.path)
    .toSorted((a, b) => a.localeCompare(b));
}

// The fix's `fixes` row: its one edit, of the rejected file, names the entry (verified-review-
// cycle 5.4).
const FIXES_P1 = [
  { part: 'src/p1.ts', entries: [failedEntryId(REJECTED, 0)], reason: 'logs through the logger' },
];

function ctxFor(baseTree: string) {
  const base = report('src/p2.ts');
  return {
    base,
    ctx: {
      revise: {
        baseRecordId: 'p2-r2',
        basePhaseId: 'phase-2',
        baseDigest: 'digest',
        basePayload: base,
        failedList: [REJECTED],
        baseTree,
      },
    },
  };
}

// ── 2.2: what the scope rule counts since that base (real git) ───────────────

describe('a change-request-scope developer revise: what changed since its base', () => {
  let repo: string;
  let svc: SimpleGitService;
  const coder = { ...developerContract, writesWorktree: true as const };

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'rogo-cr-scope-revise-'));
    const g = simpleGit(repo);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await mkdir(path.join(repo, 'src'));
    for (const file of ['p1', 'p2', 'other']) {
      await writeFile(path.join(repo, 'src', `${file}.ts`), `export const ${file} = 0;\n`);
    }
    await g.add('.');
    await g.commit('init');
    svc = new SimpleGitService(
      repo,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(id),
      () => Promise.resolve('cr-1'),
    );
    registerGitService(svc);
  });

  afterEach(async () => {
    resetGitService();
    await rm(repo, { recursive: true, force: true });
  });

  // Phase 1 committed; phase 2 delivers (uncommitted, as the developer leaves it: the delivered
  // tree is snapshotted then), the committer commits that same tree; then the final review's
  // Rogo records land, and the base branch moves on and is merged in from origin.
  async function deliveredThenCommittedThenMerged(): Promise<string> {
    const g = simpleGit(repo);
    await writeFile(path.join(repo, 'src', 'p1.ts'), 'export const p1 = 1;\n');
    await g.add('.');
    await g.commit('[CR-1] phase 1');
    await writeFile(path.join(repo, 'src', 'p2.ts'), 'export const p2 = 1;\n');
    const deliveredTree = await svc.snapshotWorkingTree(repo);
    await g.add('.');
    await g.commit('[CR-1] phase 2');
    const records = path.join(repo, '_rogo', 'change-requests', 'CR-1-x');
    await mkdir(path.join(records, 'steps', 'default-cr-9--cr_reviewer', 'cycle-1'), {
      recursive: true,
    });
    await writeFile(
      path.join(records, 'steps', 'default-cr-9--cr_reviewer', 'cycle-1', 'result.json'),
      '{}\n',
    );
    await writeFile(path.join(records, 'cr-review.md'), 'rejected\n');
    await g.add('.');
    await g.commit('[CR-1] final review');
    await g.raw(['checkout', '-q', '-b', 'develop', 'HEAD~3']);
    await writeFile(path.join(repo, 'src', 'other.ts'), 'export const other = 2;\n');
    await g.add('.');
    await g.commit('develop moves on');
    await g.raw(['update-ref', 'refs/remotes/origin/develop', 'develop']);
    await g.raw(['checkout', '-q', 'main']);
    await g.raw(['merge', '--no-ff', '-q', '-m', 'merge develop', 'develop']);
    return deliveredTree;
  }

  it('the committer’s commit of the same tree, Rogo’s records and the merge from origin add nothing', async () => {
    const baseTree = await deliveredThenCommittedThenMerged();
    const { base, ctx } = ctxFor(baseTree);
    const judged = await withReviseWork(coder, ctx as never, { worktreeRoot: repo });
    // The tree diff: the committer's commit of the delivered tree adds no row (same content), the
    // merge from origin's `src/other.ts` is left out (`withoutMergedIn`); Rogo's records remain
    // in the diff ...
    expect(treePaths(judged)).toEqual([
      '_rogo/change-requests/CR-1-x/cr-review.md',
      '_rogo/change-requests/CR-1-x/steps/default-cr-9--cr_reviewer/cycle-1/result.json',
    ]);
    // ... and the rule leaves them out (`isRogoRecord`): a fix in bounds changing nothing else
    // is not refused.
    const fixed = {
      ...base,
      fileChanges: report('src/p2.ts', 'src/p1.ts').fileChanges,
      fixes: FIXES_P1,
    };
    expect(reviseScopeFindings(coder, fixed, judged)).toEqual([]);
  });

  it('only the fix counts: a fix of the failed entry’s file passes; another file needs a reason', async () => {
    const baseTree = await deliveredThenCommittedThenMerged();
    const { base, ctx } = ctxFor(baseTree);
    await writeFile(path.join(repo, 'src', 'p1.ts'), 'export const p1 = 2;\n');
    const fixed = { ...report('src/p2.ts', 'src/p1.ts'), fixes: FIXES_P1 };
    const judged = await withReviseWork(coder, ctx as never, { worktreeRoot: repo });
    expect(treePaths(judged).filter((file) => !file.startsWith('_rogo/'))).toEqual(['src/p1.ts']);
    expect(reviseScopeFindings(coder, fixed, judged)).toEqual([]);

    await writeFile(path.join(repo, 'src', 'p2.ts'), 'export const p2 = 9;\n');
    const wider = await withReviseWork(coder, ctx as never, { worktreeRoot: repo });
    const [finding] = reviseScopeFindings(
      coder,
      { ...fixed, fileChanges: base.fileChanges },
      wider,
    );
    expect(finding?.reason.split(', outside')[0]).toContain('`src/p2.ts`');
    expect(finding?.reason.split(', outside')[0]).not.toContain('`src/other.ts`');
    expect(finding?.reason).not.toContain('_rogo/');
  });
});
