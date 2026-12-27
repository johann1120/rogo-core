// The revise scope rule (obligation-list-review-and-scoped-revision 3.4, 3.5, decision 2): a revise
// changes only what its failed list bounds; a part outside is delivered as `outOfBounds` — shown to
// the reviewer, re-owing the obligations citing it. The developer's work is read from the tree
// (`workFromTree`), so a part outside with no `fixes` row is stamped `TREE_REASON`, never refused.
// Keyed on the doer adapter, through `judgeGate`; the code's changes are read from the work tree
// against the base's delivered tree (real git), not from self-reported `fileChanges`.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CrFunctionalAreaEntry, DocumentConformance } from '@rogo/api-schemas';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeFunctionalArea } from '../../../src/change-requests/core/activities/developer/functional-areas.js';
import { developerProtocol } from '../../../src/change-requests/core/activities/developer/review-protocol.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { ReviseBase } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import type { ReviseScopeContract } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  outOfBoundsOf,
  reviseScopeFindings,
  TREE_REASON,
  withReviseWork,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import type { StructuredOutput } from '../../../src/change-requests/core/structured-contract/index.js';
import type { ValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import type { ObligationGateContext } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

// ── fixtures ─────────────────────────────────────────────────────────────────

type Payload = Record<string, unknown>;

interface Ctx {
  revise?: ReviseBase;
  reviseWork?: unknown;
  documents?: unknown;
  submittedBy?: 'agent' | 'person';
}

const LEDGER = {
  digest: '0123456789abcdef',
  obligations: [1, 2, 3].map((n) => ({
    id: `doc-x#${String(n)}`,
    documentId: 'doc-x',
    n,
    level: 'must',
    text: `obligation ${String(n)}`,
    evidence: 'quote_line',
    digest: `0000000${String(n)}`,
  })),
};

// A doer contract over plain payloads: the real adapter, answers read from `documentConformance`.
type TestContract = ReviseScopeContract<Payload, Ctx> & {
  gate(payload: Payload, ctx: Ctx): string | null;
  toOutput(payload: Payload, ctx: Ctx): StructuredOutput;
};

function contractOf(adapter: unknown, writesWorktree = false): TestContract {
  return {
    reviewProtocol: adapter as DoerProtocolAdapter<Payload, Ctx>,
    answersObligations: {
      answersOf: (payload) => (payload['documentConformance'] ?? []) as DocumentConformance[],
      contextOf: (ctx) =>
        ({
          submittedBy: ctx.submittedBy ?? 'agent',
          answers: ctx.documents,
          attestation: { producers: [], pathExists: null },
        }) as unknown as ObligationGateContext,
    },
    ...(writesWorktree && { writesWorktree: true }),
    gate: () => null,
    toOutput: (payload) => ({
      shape: 'structured',
      contractId: 'x@1',
      payload,
      documents: [],
      summary: '',
    }),
  };
}

function reviewerEntry(obligationId: string, anchor: string | null): FailedEntry {
  return {
    source: 'reviewer',
    reviewer: 'code_review_l1',
    producer: 'developer',
    obligationId,
    ledgerDigest: 'd1',
    deliveryRecordId: 'rec-base',
    reason: 'does not hold',
    toHold: 'make it hold',
    anchor,
    findingId: 'f1',
  };
}

function ctxOf(
  basePayload: Payload,
  failedList: FailedEntry[],
  extra: Partial<ReviseBase> = {},
): Ctx {
  return {
    revise: {
      baseRecordId: 'rec-base',
      baseDigest: 'digest-base',
      basePayload,
      failedList,
      ...extra,
    },
    documents: { profile: null, ledger: LEDGER, pathExists: null, acceptedDecisionIds: [] },
  };
}

function change(filePath: string, reason = 'why'): Payload {
  return { filePath, operation: 'modify', reason };
}

function answers(...items: { n: number; locator: string; judgeReply?: string }[]): Payload[] {
  return [
    {
      documentId: 'doc-x',
      status: 'holds',
      items: items.map((item) => ({ status: 'holds', ...item })),
    },
  ];
}

const BASE_ANSWERS = answers(
  { n: 1, locator: 'src/a.ts:3 — const a' },
  { n: 2, locator: 'src/b.ts:3 — const b' },
  { n: 3, locator: 'src/c.ts:1 — const c' },
);

const devBase: Payload = {
  fileChanges: [change('src/a.ts'), change('src/b.ts')],
  documentConformance: BASE_ANSWERS,
};
const disputeA = reviewerEntry('doc-x#1', 'src/a.ts:14');
const disputeAId = failedEntryId(disputeA, 0);
// The `fixes` row an edit of a part names its entries in (5.4).
function fixed(part: string, entries: string[] = [disputeAId], reason = 'fixes it'): Payload {
  return { part, entries, reason };
}
const fixA = fixed('src/a.ts');
const CITED_BY = new Map([
  ['src/b.ts', 'doc-x#2'],
  ['src/c.ts', 'doc-x#3'],
]);
function fromTree(...parts: string[]) {
  return parts.map((part) => {
    const cited = CITED_BY.get(part);
    return { part, entries: [], reason: TREE_REASON, reowes: cited === undefined ? [] : [cited] };
  });
}

// One judge result entry, as the validation record keeps it.
function judgeEntry(obligationId: string, at: string) {
  return {
    round: 1,
    obligationId,
    documentId: 'doc-x',
    level: 'must',
    locator: 'src/b.ts:3',
    workDigest: 'w',
    result: 'contradicts',
    call: 'contradicts',
    at,
  };
}

// ── the code: the work tree against the delivered tree ──────────────────────

describe('revise scope rule over the work tree (real git)', () => {
  let repo: string;
  let svc: SimpleGitService;

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'rogo-revise-tree-'));
    const g = simpleGit(repo);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await mkdir(path.join(repo, 'src'));
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(repo, 'src', 'b.ts'), 'export const b = 1;\n');
    await writeFile(path.join(repo, 'src', 'c.ts'), 'export const c = 1;\n');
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

  it('diffs tree to tree: uncommitted, untracked, deleted and renamed paths, nothing more', async () => {
    // The delivery: an uncommitted edit and an untracked file — both in the delivered tree.
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
    await writeFile(path.join(repo, 'src', 'new.ts'), 'export const n = 1;\n');
    const delivered = await svc.snapshotWorkingTree(repo);
    expect(await svc.diffTrees(repo, delivered, delivered)).toEqual([]);

    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 3;\n');
    await unlink(path.join(repo, 'src', 'b.ts'));
    await simpleGit(repo).raw(['mv', 'src/c.ts', 'src/renamed.ts']);
    const now = await svc.snapshotWorkingTree(repo);
    const changes = await svc.diffTrees(repo, delivered, now);
    expect(changes.toSorted((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: 'src/a.ts', status: 'modified' },
      { path: 'src/b.ts', status: 'deleted' },
      { path: 'src/renamed.ts', status: 'renamed', from: 'src/c.ts' },
    ]);
  });

  it('catches unreported edits, deletions and renames against the delivered tree', async () => {
    const baseTree = await svc.snapshotWorkingTree(repo);
    const coder = contractOf(developerProtocol, true);
    const base = { ...devBase, fileChanges: [change('src/a.ts')] };
    const ctx = ctxOf(base, [disputeA], { baseTree });

    // The revision reports only a.ts — but deletes b.ts and renames c.ts too.
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
    await unlink(path.join(repo, 'src', 'b.ts'));
    await simpleGit(repo).raw(['mv', 'src/c.ts', 'src/d.ts']);
    const next = { ...base, fileChanges: [change('src/a.ts', 'fixed')], fixes: [fixA] };

    // Without the tree read, the self-report looks in bounds.
    expect(reviseScopeFindings(coder, next, ctx)).toEqual([]);
    const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
    expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
    // a.ts was the failed entry's own file: in bounds, so not among the parts named.
    const outside = outOfBoundsOf(coder, next, judged);
    expect(outside).toHaveLength(3);
    expect(outside).toEqual(expect.arrayContaining(fromTree('src/b.ts', 'src/c.ts', 'src/d.ts')));
  });

  it('does not count Rogo’s own CR docs written between the deliveries as the doer’s change', async () => {
    const baseTree = await svc.snapshotWorkingTree(repo);
    const coder = contractOf(developerProtocol, true);
    const base = { ...devBase, fileChanges: [change('src/a.ts')] };
    const ctx = ctxOf(base, [disputeA], { baseTree });
    // The engine's step folders and a reviewer's document land after the base delivery.
    const steps = path.join(repo, '_rogo', 'change-requests', 'CR-2-x', 'steps', 'p1-developer');
    await mkdir(steps, { recursive: true });
    await writeFile(path.join(steps, 'result.json'), '{}\n');
    await writeFile(path.join(repo, '_rogo', 'change-requests', 'CR-2-x', 'code-review.md'), 'r\n');
    await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
    const next = { ...base, fileChanges: [change('src/a.ts', 'fixed')], fixes: [fixA] };
    const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
    expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
  });

  // CR-12 in prod: the base branch merged into the CR branch between the base delivery and the
  // revise counted every path the base changed (~2,470) as the doer's, and refused the revise.
  describe('a base merged in between the deliveries', () => {
    // Round 1 delivers a.ts and c.ts (committed, as Rogo commits a delivery); the base branch then
    // moves on b.ts and a new e.ts, and is merged in from `origin/<branch>` — or from a branch
    // origin does not have.
    async function mergedRevise(onOrigin = true): Promise<{ baseTree: string; ctx: Ctx }> {
      const g = simpleGit(repo);
      await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
      await writeFile(path.join(repo, 'src', 'c.ts'), 'export const c = 2;\n');
      await g.add('.');
      await g.commit('round 1');
      const baseTree = await svc.snapshotWorkingTree(repo);
      await g.raw(['checkout', '-q', '-b', 'develop', 'HEAD~1']);
      await writeFile(path.join(repo, 'src', 'b.ts'), 'export const b = 2;\n');
      await writeFile(path.join(repo, 'src', 'e.ts'), 'export const e = 1;\n');
      await g.add('.');
      await g.commit('develop moves on');
      if (onOrigin) await g.raw(['update-ref', 'refs/remotes/origin/develop', 'develop']);
      await g.raw(['checkout', '-q', 'main']);
      await g.raw(['merge', '--no-ff', '-q', '-m', 'merge develop', 'develop']);
      const base = { ...devBase, fileChanges: [change('src/a.ts'), change('src/c.ts')] };
      return { baseTree, ctx: ctxOf(base, [disputeA], { baseTree }) };
    }

    const coder = contractOf(developerProtocol, true);
    const next = {
      ...devBase,
      fileChanges: [change('src/a.ts', 'fixed'), change('src/c.ts')],
      fixes: [fixA],
    };

    it('leaves out what the merge from origin brought in: only the doer’s own fix counts', async () => {
      const { ctx } = await mergedRevise();
      await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 3;\n');
      const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
      expect(judged.reviseWork).toEqual({
        treeChanges: [{ path: 'src/a.ts', status: 'modified' }],
      });
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
    });

    it('still counts a merged-in path the doer changed again after the merge', async () => {
      const { ctx } = await mergedRevise();
      await writeFile(path.join(repo, 'src', 'b.ts'), 'export const b = 3;\n');
      const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
      expect(outOfBoundsOf(coder, next, judged)).toEqual(fromTree('src/b.ts'));
    });

    it('still counts the doer’s own earlier work taken back', async () => {
      const { ctx } = await mergedRevise();
      // c.ts back to what the base has: a change no merge made.
      await writeFile(path.join(repo, 'src', 'c.ts'), 'export const c = 1;\n');
      const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
      expect(outOfBoundsOf(coder, next, judged)).toEqual(fromTree('src/c.ts'));
    });

    it('counts a merge of a branch origin does not have as the worktree’s own work', async () => {
      const { ctx } = await mergedRevise(false);
      const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
      const outside = outOfBoundsOf(coder, next, judged);
      expect(outside).toHaveLength(2);
      expect(outside).toEqual(expect.arrayContaining(fromTree('src/b.ts', 'src/e.ts')));
    });
  });

  // Completion policy Phase 4: authored code-map and policy edits are delivered work even when
  // made through a tool or omitted from fileChanges. Only generated exports receive an exemption.
  describe('B12: the code-map files a revise writes', () => {
    const LIST = `functionalAreas:
  - id: sample-app
    name: Sample App
    purpose: The app.
hubs: []
`;
    const ROUNDING: CrFunctionalAreaEntry = {
      status: 'new',
      functionalAreaId: 'rounding',
      role: 'touched',
      reason: 'rounding is its own capability',
      name: 'Rounding',
      purpose: 'Rounds a sum.',
      parent: 'sample-app',
      crossCutting: false,
      dir: 'src/rounding',
    };
    const MAP_FILES = [
      '_rogo/functional-area-list.yaml',
      '_rogo/policy.yaml',
      'src/rounding/_rogo/policy.yaml',
    ];

    // The base delivered over a map; the revise fixes `src/a.ts` (in the bound), writes a new area
    // through the tool, and relabels the root policy.
    async function mapRevise(): Promise<{ coder: TestContract; base: Payload; judged: Ctx }> {
      await mkdir(path.join(repo, '_rogo'));
      await writeFile(path.join(repo, '_rogo', 'functional-area-list.yaml'), LIST);
      await writeFile(path.join(repo, '_rogo', 'policy.yaml'), 'functionalAreas: [sample-app]\n');
      const baseTree = await svc.snapshotWorkingTree(repo);
      const coder = contractOf(developerProtocol, true);
      const base = { ...devBase, fileChanges: [change('src/a.ts')] };
      const ctx = ctxOf(base, [disputeA], { baseTree });
      await writeFile(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
      const written = await writeFunctionalArea({
        worktreePath: repo,
        crNumber: 2,
        entry: ROUNDING,
      });
      expect(written.written.toSorted((x, y) => x.localeCompare(y))).toEqual([
        '_rogo/functional-area-list.yaml',
        'src/rounding/_rogo/policy.yaml',
      ]);
      await writeFile(
        path.join(repo, '_rogo', 'policy.yaml'),
        'functionalAreas: [sample-app]\nsensitivity: high\n',
      );
      return { coder, base, judged: await withReviseWork(coder, ctx, { worktreeRoot: repo }) };
    }

    it('unreported, read off the tree: authored governance remains outside the failed bounds', async () => {
      const { coder, base, judged } = await mapRevise();
      const next = { ...base, fileChanges: [change('src/a.ts', 'fixed')], fixes: [fixA] };
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
      const outside = outOfBoundsOf(coder, next, judged);
      expect(outside).toHaveLength(MAP_FILES.length);
      expect(outside).toEqual(expect.arrayContaining(fromTree(...MAP_FILES)));
    });

    it('reported in fileChanges, as the tool asks: out of bounds, as any reported part', async () => {
      const { coder, base, judged } = await mapRevise();
      const next = {
        ...base,
        fileChanges: [change('src/a.ts', 'fixed'), ...MAP_FILES.map((file) => change(file))],
      };
      expect(reviseScopeFindings(coder, next, judged)).toEqual([]);
      const outside = outOfBoundsOf(coder, next, judged);
      expect(outside).toHaveLength(MAP_FILES.length);
      expect(outside).toEqual(expect.arrayContaining(fromTree(...MAP_FILES)));
    });
  });

  it('leaves the context alone when it is not a revise, and marks a failed diff not checked', async () => {
    const coder = contractOf(developerProtocol, true);
    const plain: Ctx = { documents: null };
    expect(await withReviseWork(coder, plain, { worktreeRoot: repo })).toBe(plain);
    const ctx = ctxOf(devBase, [disputeA], { baseTree: 'f'.repeat(40) });
    const judged = await withReviseWork(coder, ctx, { worktreeRoot: repo });
    expect(judged.reviseWork).toEqual({ treeChanges: null });
  });

  it('reads the judge’s calls of this run — not those carried from the base', async () => {
    const coder = contractOf(developerProtocol);
    const carried = judgeEntry('doc-x#3', '2026-10-01T00:00:00Z');
    const record = {
      version: 1,
      activityRecordId: 'rec-new',
      judge: {
        rounds: [],
        results: [carried, judgeEntry('doc-x#2', '2026-10-17T00:00:00Z')],
        replies: [],
      },
      readyCheck: [],
      droppedFollowUps: [],
    } as unknown as ValidationRecord;
    const ctx = ctxOf(devBase, [disputeA], {
      baseValidationRecord: { judge: { results: [carried] } },
    });
    const judged = await withReviseWork(coder, ctx, { validationRecord: record });
    expect(judged.reviseWork).toEqual({ judgeCalled: ['doc-x#2'] });
  });
});

describe('a delivered tree is pinned while its CR lives (real git)', () => {
  const CR_ID = 'cr-1';
  let scratch: string[];
  let svc: SimpleGitService;
  let wt: string;
  let bare: string;

  beforeEach(async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-pin-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-pin-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-pin-origin-'));
    scratch = [sourceRoot, seed, originDir];
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    await g.add('.');
    await g.commit('init');
    const origin = path.join(originDir, 'origin.git');
    await simpleGit().clone(seed, origin, ['--bare']);
    svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-pin'),
    );
    await svc.ensureBareClone('repo-1', origin);
    wt = (await svc.createWorktree('repo-1', CR_ID, 'feature/cr-1-pin', 'develop')).path;
    bare = (await simpleGit(wt).raw(['rev-parse', '--git-common-dir'])).trim();
    bare = path.resolve(wt, bare);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  const objectType = (sha: string) =>
    simpleGit(bare)
      .raw(['cat-file', '-t', sha])
      .then(
        (out) => out.trim(),
        () => 'missing',
      );
  const refAt = (ref: string) =>
    simpleGit(bare)
      .raw(['rev-parse', '--verify', '--quiet', ref])
      .then(
        (out) => out.trim(),
        () => '',
      );

  it('keeps the pinned tree through gc, lets an unpinned one go, and drops the pin with the CR', async () => {
    // Uncommitted work: only the snapshot's tree holds it.
    await writeFile(path.join(wt, 'delivered.ts'), 'export const delivered = 1;\n');
    const pinned = await svc.snapshotDeliveredTree(wt, CR_ID, 'rec-1');
    await writeFile(path.join(wt, 'delivered.ts'), 'export const delivered = 2;\n');
    const loose = await svc.snapshotWorkingTree(wt);
    await rm(path.join(wt, 'delivered.ts'));

    const ref = `refs/rogo/delivered/${CR_ID}/rec-1`;
    expect(await refAt(ref)).toBe(pinned);
    await simpleGit(bare).raw(['gc', '--prune=now', '--quiet']);
    expect(await objectType(pinned)).toBe('tree');
    expect(await objectType(loose)).toBe('missing');

    await svc.removeWorktree('repo-1', CR_ID, 'feature/cr-1-pin');
    expect(await refAt(ref)).toBe('');
  });

  it('refuses an id that is not ref-safe', async () => {
    await expect(svc.snapshotDeliveredTree(wt, CR_ID, '../x')).rejects.toThrow('ref-safe');
  });
});
