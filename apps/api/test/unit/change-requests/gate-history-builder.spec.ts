import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
import { RetainedGateHistory } from '../../_helpers/retained-gate-history.js';
// The gate history's I/O (_plans/gate-cycle-history.md, Phases 2–3): the step
// folders read off a real directory, the "Now" block from the git port — the
// worktree, never the developer's report — and what happens when either read
// fails. The git port is a stub: which rows it returns IS the scenario.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree the test itself creates */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  type DefinitionSnapshot,
  hashDefinitions,
} from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import { withGateSettings } from '../../../src/change-requests/core/pipeline/gate-settings.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { CrHistoryInput } from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import {
  type IRunHistory,
  registerRunHistory,
  resetRunHistory,
} from '../../../src/change-requests/core/ports/RunHistory.port.js';
import {
  GateHistoryBuilder,
  readGateTrail,
} from '../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  type ChangedFile,
  type IGitService,
  type PathCommit,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const DOCS = '_rogo/change-requests/CR-1-readme';
const STEPS = `${DOCS}/steps`;
const GATE = 'phase-1--default-phase-2';

let worktree: string;
let retained: RetainedGateHistory;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  retained = new RetainedGateHistory('cr-1', 'phase-row-1');
  worktree = await mkdtemp(path.join(tmpdir(), 'gate-history-'));
});

afterEach(async () => {
  retained.reset();
  resetChangeRequestService();
  resetGitService();
  await rm(worktree, { recursive: true, force: true });
});

describe('GateHistoryBuilder — recorded limits', () => {
  it.each([
    { activityType: 'design_review_l2', gateId: 'default-cr-3', level: 2, expected: 8 },
    { activityType: 'design_review_l1', gateId: 'default-cr-3', level: 1, expected: 4 },
    { activityType: 'cr_reviewer', gateId: 'default-cr-10', level: 2, expected: 7 },
  ])('reads the captured dispatch allowance for $activityType', async (given) => {
    const settings = {
      'review-and-ship.maxCycles': 8,
      'review-and-ship.finalReviewMaxCycles': 7,
      'review-and-ship.l1MaxCycles': 4,
    };
    const defaults = await gateDefinitionFixture();
    const definition = {
      cr: withGateSettings(defaults.cr, settings),
      phase: withGateSettings(defaults.phase, settings),
    };
    let readFor: string | null = null;
    const recorded = { ...definition, hash: hashDefinitions(definition) };
    registerChangeRequestService({
      readDefinition: (crId) => {
        readFor = crId;
        return Promise.resolve(recorded);
      },
    } as Partial<IChangeRequestService> as IChangeRequestService);
    await put(
      `${STEPS}/${given.gateId}--${given.activityType}/cycle-1/result.json`,
      JSON.stringify({
        verdict: 'revise',
        revisionId: 1,
        comments: [{ id: 'c1', comment: ['Fix it.'], kind: 'must_fix' }],
      }),
    );
    stubGit({});
    // Today's defaults remain 5/2; the reader must use the recorded values instead.
    const history = await new GateHistoryBuilder().build(
      input({
        activityType: given.activityType,
        activityRole: 'reviewer',
        stepKey: `${given.gateId}--${given.activityType}/cycle-2`,
        phaseId: null,
        stepParameters: {
          assuranceLevel: given.level,
          gateBudget: {
            physicalCycle: 2,
            reviewRounds: 2,
            roundAllowance: given.expected,
            baseRoundAllowance: given.expected,
            checkFailures: 0,
            checkAllowance: 5,
          },
        },
        reviewComments: [],
      }),
    );
    expect(readFor).toBe(input().changeRequestId);
    expect(history.text).toContain(
      `## Gate history — attempt 2; reviews 2/${String(given.expected)}; local check failures 0/5`,
    );
  });

  it.each([
    'missing',
    'corrupt',
    'unavailable',
  ])('uses only the base history when the recorded definition is %s', async (kind) => {
    await cr1Round1();
    stubGit({});
    const definition: DefinitionSnapshot = await gateDefinitionFixture();
    const recorded = kind === 'missing' ? null : { ...definition, hash: 'wrong-hash' };
    registerChangeRequestService({
      readDefinition: () =>
        kind === 'unavailable'
          ? Promise.reject(new Error('definition store down'))
          : Promise.resolve(recorded),
    } as Partial<IChangeRequestService> as IChangeRequestService);
    const history = await new GateHistoryBuilder().build(input());
    expect(history.text).toContain('## CR history');
    expect(history.text).not.toContain('## Gate history');
    expect(history.reviewCommentsFromCycle).toBeNull();
  });
});

async function put(rel: string, content: string): Promise<void> {
  retained.put(rel, content);
  const abs = path.join(worktree, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
}

function devPayload(files: string[]) {
  return JSON.stringify({
    summary: ['Added the README line.'],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: ['changed'],
    })),
  });
}

const REVISE = JSON.stringify({
  verdict: 'revise',
  findings: [
    {
      id: 'f1',
      file: 'package.json',
      line: 33,
      quote: '"pretest": "x"',
      finding: ['Out of scope; drop the hunk.'],
      category: 'design_fit',
      severity: 'major',
      verification: 'static_confirmed',
    },
  ],
  summary: ['revise'],
});

// The developer reported README.md and biome.json; the worktree also still
// has package.json modified.
async function cr1Round1(): Promise<void> {
  await put(
    `${STEPS}/phase-1--default-phase-1--developer/cycle-1/result.json`,
    devPayload(['README.md', 'biome.json']),
  );
  await put(`${STEPS}/${GATE}--code_review_l2/cycle-1/result.json`, REVISE);
  await put(`${STEPS}/${GATE}--local_verification/cycle-1/result.md`, 'RESULT: passed\n');
  // Rogo's brief for the run in flight — never history, never "Now".
  await put(`${STEPS}/${GATE}--developer/cycle-2/instructions.md`, 'brief');
}

const WORKTREE_ROWS: ChangedFile[] = [
  { path: 'README.md', op: 'M', additions: 2, deletions: 0 },
  { path: 'biome.json', op: 'M', additions: 1, deletions: 0 },
  { path: 'package.json', op: 'M', additions: 1, deletions: 1 },
  { path: `${DOCS}/documents-profile.json`, op: 'M', additions: 3, deletions: 1 },
  {
    path: `${STEPS}/${GATE}--developer/cycle-2/instructions.md`,
    op: 'A',
    additions: 1,
    deletions: 0,
  },
];

function stubGit(opts: { rows?: ChangedFile[]; diffFails?: boolean; logFails?: boolean }): void {
  retained.fail = opts.logFails === true;
  const stub: Partial<IGitService> = {
    lastCommits: (): Promise<Map<string, PathCommit>> =>
      opts.logFails === true
        ? Promise.reject(new Error('git log failed'))
        : Promise.resolve(new Map<string, PathCommit>()),
    headSha: () => Promise.resolve('a'.repeat(40)),
    changedFiles: () =>
      opts.diffFails === true
        ? Promise.reject(new Error('git diff failed'))
        : Promise.resolve(opts.rows ?? []),
  };
  registerGitService(stub as IGitService);
}

function input(over: Partial<CrHistoryInput> = {}): CrHistoryInput {
  return {
    activityType: 'developer',
    activityRole: 'developer',
    crDocsDirRel: DOCS,
    stepKey: `${GATE}--developer/cycle-2`,
    phaseId: 'phase-row-1',
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    changeRequestBranch: 'feature/cr-1-readme',
    worktreePath: worktree,
    stepParameters: {},
    reviewComments: ['[cycle 1][code_review_l2] package.json:33 — drop the hunk'],
    ...over,
  };
}

describe('GateHistoryBuilder — the "Now" block', () => {
  it('lists every uncommitted file, not the two the report named', async () => {
    await cr1Round1();
    stubGit({ rows: WORKTREE_ROWS });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(input());

    expect(history.reviewCommentsFromCycle).toBe(1);
    expect(history.text).toContain('Reported: README.md, biome.json');
    expect(history.text).toContain(
      '### Now — uncommitted in this phase (from git, not from any report)\n' +
        '  M README.md     +2 −0\n' +
        '  M biome.json    +1 −0\n' +
        '  M package.json  +1 −1\n' +
        `  Pipeline records edited by an agent: 1 (${DOCS}/documents-profile.json)`,
    );
    expect(history.text).not.toContain('instructions.md');
  });

  it('gives a reviewer the same block', async () => {
    await cr1Round1();
    stubGit({ rows: WORKTREE_ROWS });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'code_review_l2',
        activityRole: 'reviewer',
        stepKey: `${GATE}--code_review_l2/cycle-2`,
        stepParameters: { assuranceLevel: 2 },
        reviewComments: [],
      }),
    );
    expect(history.text).toContain('## Gate history — attempt 2');
    expect(history.text).toContain('### Cycle 1 (latest)');
    expect(history.text).toContain('  M package.json  +1 −1');
  });

  // A revise keeps the "Now" block — checkpoint N's tree, the work it edits — and nothing of the
  // earlier rounds (verified-review-cycle 5.3): `nowBlocks` is that block alone, as `build`
  // renders it.
  it('gives a revise the "Now" block alone, as build renders it (5.3)', async () => {
    await cr1Round1();
    stubGit({ rows: WORKTREE_ROWS });
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const now = await builder.nowBlocks(input());
    expect(now).toBe(
      '### Now — uncommitted in this phase (from git, not from any report)\n' +
        '  M README.md     +2 −0\n' +
        '  M biome.json    +1 −0\n' +
        '  M package.json  +1 −1\n' +
        `  Pipeline records edited by an agent: 1 (${DOCS}/documents-profile.json)`,
    );
    expect((await builder.build(input())).text).toContain(now ?? 'missing');
    expect(now).not.toContain('Cycle 1');
    // Round 1, outside a gate and an unreadable diff: none.
    expect(await builder.nowBlocks(input({ stepKey: `${GATE}--developer/cycle-1` }))).toBeNull();
    expect(await builder.nowBlocks(input({ stepKey: 'not-a-gate/cycle-2' }))).toBeNull();
    stubGit({ diffFails: true });
    expect(await builder.nowBlocks(input())).toBeNull();
  });

  it('drops only the "Now" block when the diff fails', async () => {
    await cr1Round1();
    stubGit({ diffFails: true });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(input());
    expect(history.text).toContain('## Gate history — attempt 2');
    expect(history.text).toContain('code_review_l2: REVISE');
    expect(history.text).not.toContain('### Now');
  });
});

describe('GateHistoryBuilder — fallbacks', () => {
  it('returns the base reference in cycle 1 and outside a gate', async () => {
    stubGit({});
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const first = await builder.build(input({ stepKey: `${GATE}--developer/cycle-1` }));
    expect(first).toEqual({
      text: expect.stringContaining('## CR history'),
      reviewCommentsFromCycle: null,
    });
    const outside = await builder.build(
      input({ stepKey: 'phase-1--default-phase-1--developer/cycle-1' }),
    );
    expect(outside.reviewCommentsFromCycle).toBeNull();
  });

  it('returns the base reference when the trail cannot be read, and never throws', async () => {
    await cr1Round1();
    stubGit({ logFails: true });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(input());
    expect(history.text).toContain('## CR history');
    expect(history.reviewCommentsFromCycle).toBeNull();
  });
});

function commitsOf(entries: [string, string, number][]): Map<string, PathCommit> {
  return new Map(entries.map(([rel, sha, at]) => [`${STEPS}/${rel}`, { sha, at }]));
}

function stubDocs(opts: {
  commits: Map<string, PathCommit>;
  committed: ReadonlyMap<string, string[]>;
  changed: string[];
  seen: { from: string | null; to: string | null };
}): void {
  retained.commits(opts.commits);
  retained.documents([...opts.committed.values()].flat(), opts.changed);
  const stub: Partial<IGitService> = {
    lastCommits: () => Promise.reject(new Error('trail git forbidden')),
    listCommittedFiles: (_wt: string, prefix: string) =>
      Promise.resolve(opts.committed.get(prefix) ?? []),
    changedFiles: (_repo: string, _cr: string, from: string, to: string | null) => {
      opts.seen.from = from;
      opts.seen.to = to;
      return Promise.resolve(
        opts.changed.map((p) => ({ path: p, op: 'M' as const, additions: 1, deletions: 1 })),
      );
    },
  };
  registerGitService(stub as IGitService);
}

describe("GateHistoryBuilder — the design and plan gates' documents", () => {
  const verdict = JSON.stringify({
    verdict: 'revise',
    revisionId: 1,
    comments: [
      {
        id: 'c1',
        doc: 'design/design.md',
        sectionId: 'approach',
        comment: ['Bound the retry.'],
        kind: 'must_fix',
      },
    ],
  });

  it('a design reviewer in round 2 sees which documents changed since round 1', async () => {
    await put(`${STEPS}/default-cr-2--solution_architect/cycle-1/result.json`, '{}');
    await put(`${STEPS}/default-cr-3--design_review_l1/cycle-1/result.json`, verdict);
    await put(`${STEPS}/default-cr-3--solution_architect/cycle-2/result.json`, '{}');
    const seen = { from: null as string | null, to: null as string | null };
    stubDocs({
      commits: commitsOf([
        ['default-cr-2--solution_architect/cycle-1/result.json', 'sha-design-1', 100],
        ['default-cr-3--design_review_l1/cycle-1/result.json', 'sha-review-1', 110],
        ['default-cr-3--solution_architect/cycle-2/result.json', 'sha-design-2', 120],
      ]),
      committed: new Map([
        [`${DOCS}/design/`, [`${DOCS}/design/design.md`, `${DOCS}/design/risks.md`]],
      ]),
      changed: [`${DOCS}/design/design.md`, 'src/unrelated.ts'],
      seen,
    });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'design_review_l1',
        activityRole: 'reviewer',
        stepKey: 'default-cr-3--design_review_l1/cycle-2',
        phaseId: null,
        stepParameters: { assuranceLevel: 1 },
        reviewComments: [],
      }),
    );
    expect(seen).toEqual({ from: null, to: null });
    expect(history.text).toContain(
      '### Now — the documents since the cycle 1 delivery (from the store, not from any report)\n' +
        '  changed    design/design.md\n' +
        '  unchanged  design/risks.md',
    );
    expect(history.text).not.toContain('uncommitted in this phase');
  });

  // mvp-rework 07 (design split): the detailed design and its review write under `design/` too;
  // the high-level design's reviewers are not shown them as the architect's documents.
  it("a design reviewer's documents leave out the detailed design's", async () => {
    await put(`${STEPS}/default-cr-2--solution_architect/cycle-1/result.json`, '{}');
    await put(`${STEPS}/default-cr-3--design_review_l1/cycle-1/result.json`, verdict);
    await put(`${STEPS}/default-cr-3--solution_architect/cycle-2/result.json`, '{}');
    stubDocs({
      commits: commitsOf([
        ['default-cr-2--solution_architect/cycle-1/result.json', 'sha-design-1', 100],
        ['default-cr-3--design_review_l1/cycle-1/result.json', 'sha-review-1', 110],
        ['default-cr-3--solution_architect/cycle-2/result.json', 'sha-design-2', 120],
      ]),
      committed: new Map([
        [
          `${DOCS}/design/`,
          [
            `${DOCS}/design/design.md`,
            `${DOCS}/design/detailed-design.md`,
            `${DOCS}/design/detailed-review.md`,
          ],
        ],
      ]),
      changed: [`${DOCS}/design/design.md`, `${DOCS}/design/detailed-design.md`],
      seen: { from: null, to: null },
    });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'design_review_l1',
        activityRole: 'reviewer',
        stepKey: 'default-cr-3--design_review_l1/cycle-2',
        phaseId: null,
        stepParameters: { assuranceLevel: 1 },
        reviewComments: [],
      }),
    );
    expect(history.text).toContain('  changed    design/design.md');
    expect(history.text).not.toContain('detailed-design.md');
    expect(history.text).not.toContain('detailed-review.md');
  });

  it('the release planner in round 3 diffs its plan from its round-1 delivery', async () => {
    const review = JSON.stringify({
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P1', comment: ['Split P1.'], kind: 'must_fix' }],
    });
    await put(`${STEPS}/default-cr-7--release_planner/cycle-1/result.json`, '{}');
    await put(`${STEPS}/default-cr-8--plan_review_l1/cycle-1/result.json`, review);
    await put(`${STEPS}/default-cr-8--release_planner/cycle-2/result.json`, '{}');
    await put(`${STEPS}/default-cr-8--plan_review_l1/cycle-2/result.json`, review);
    const seen = { from: null as string | null, to: null as string | null };
    stubDocs({
      commits: commitsOf([
        ['default-cr-7--release_planner/cycle-1/result.json', 'sha-plan-1', 100],
        ['default-cr-8--plan_review_l1/cycle-1/result.json', 'sha-r1', 110],
        ['default-cr-8--release_planner/cycle-2/result.json', 'sha-plan-2', 120],
        ['default-cr-8--plan_review_l1/cycle-2/result.json', 'sha-r2', 130],
      ]),
      committed: new Map([[`${DOCS}/plan.yaml`, [`${DOCS}/plan.yaml`]]]),
      changed: [],
      seen,
    });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'release_planner',
        activityRole: 'planner',
        stepKey: 'default-cr-8--release_planner/cycle-3',
        phaseId: null,
        reviewComments: ['[cycle 2][plan_review_l1] Split P1.'],
      }),
    );
    expect(seen.from).toBeNull();
    expect(history.text).toContain('  unchanged  plan.yaml');
    // The revise keeps the documents block alone (5.3).
    const now = await new GateHistoryBuilder(gateDefinitionFixture).nowBlocks(
      input({
        activityType: 'release_planner',
        activityRole: 'planner',
        stepKey: 'default-cr-8--release_planner/cycle-3',
        phaseId: null,
        reviewComments: [],
      }),
    );
    expect(now).toContain('### Now — the documents since the cycle');
    expect(now).toContain('  unchanged  plan.yaml');
    expect(now).not.toContain('### Cycle');
  });

  it('has no documents block in round 2 of the producer — nothing to diff from yet', async () => {
    await put(`${STEPS}/default-cr-7--release_planner/cycle-1/result.json`, '{}');
    await put(
      `${STEPS}/default-cr-8--plan_review_l1/cycle-1/result.json`,
      JSON.stringify({
        verdict: 'revise',
        comments: [{ id: 'c1', comment: ['x'], kind: 'must_fix' }],
      }),
    );
    const seen = { from: null as string | null, to: null as string | null };
    stubDocs({
      commits: commitsOf([
        ['default-cr-7--release_planner/cycle-1/result.json', 'sha-plan-1', 100],
        ['default-cr-8--plan_review_l1/cycle-1/result.json', 'sha-r1', 110],
      ]),
      committed: new Map(),
      changed: [],
      seen,
    });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'release_planner',
        activityRole: 'planner',
        stepKey: 'default-cr-8--release_planner/cycle-2',
        phaseId: null,
      }),
    );
    expect(history.text).toContain('## Gate history — attempt 2');
    expect(history.text).not.toContain('### Now');
    expect(seen.from).toBeNull();
  });
});

// pipeline-efficiency #10 — the phase gate's reviewer is told this round's
// verification from cycle 1: under `verify-before-review` the verifier has
// delivered before any reviewer starts, so its `result.md` is on disk.
const VERIFIED =
  'RESULT: passed\n\n$ npm run lint (exit 0)\n$ npm run typecheck (exit 0)\n$ npm run test (exit 0)\n';
const OPENING = 'phase-1--default-phase-1--developer';

function stubCommits(entries: [string, number][], rows: ChangedFile[] = WORKTREE_ROWS): void {
  const commits = new Map(
    entries.map(([rel, at]): [string, PathCommit] => [
      `${STEPS}/${rel}`,
      { sha: `sha-${String(at)}`, at },
    ]),
  );
  retained.commits(commits);
  const stub: Partial<IGitService> = {
    lastCommits: () => Promise.reject(new Error('trail git forbidden')),
    headSha: () => Promise.resolve('a'.repeat(40)),
    changedFiles: () => Promise.resolve(rows),
  };
  registerGitService(stub as IGitService);
}

const reviewer = (cycle: number, over: Partial<CrHistoryInput> = {}): CrHistoryInput =>
  input({
    activityType: 'code_review_l2',
    activityRole: 'reviewer',
    stepKey: `${GATE}--code_review_l2/cycle-${String(cycle)}`,
    stepParameters: { assuranceLevel: 2 },
    reviewComments: [],
    ...over,
  });

describe("GateHistoryBuilder — this round's verification, for the phase gate's reviewer", () => {
  it('cycle 1: the verification that ran before the reviewer, and Now', async () => {
    await put(`${STEPS}/${OPENING}/cycle-1/result.json`, devPayload(['README.md']));
    await put(`${STEPS}/${GATE}--local_verification/cycle-1/result.md`, VERIFIED);
    stubCommits([
      [`${OPENING}/cycle-1/result.json`, 100],
      [`${GATE}--local_verification/cycle-1/result.md`, 110],
    ]);

    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));

    expect(history.reviewCommentsFromCycle).toBeNull();
    expect(history.text).toBe(
      [
        '## Gate history — attempt 1',
        'The first round of this gate (Code review): there is no earlier round. What the gate has ' +
          'already established about the work you are reviewing, from its own records:',
        [
          '### Verification — this round (cycle 1), run before you (from its result, not from any report)',
          'local_verification: pass',
          '  $ npm run lint (exit 0)',
          '  $ npm run typecheck (exit 0)',
          '  $ npm run test (exit 0)',
          '  These checks already passed on the worktree you are reviewing. Do not run them again ' +
            'to confirm it; run a check only to establish a finding of your own.',
        ].join('\n'),
        [
          '### Now — uncommitted in this phase (from git, not from any report)',
          '  M README.md     +2 −0',
          '  M biome.json    +1 −0',
          '  M package.json  +1 −1',
          `  Pipeline records edited by an agent: 1 (${DOCS}/documents-profile.json)`,
        ].join('\n'),
      ].join('\n\n'),
    );
  });

  it('preserves executed specs and touched omissions in the reviewer verification brief', async () => {
    await put(`${STEPS}/${OPENING}/cycle-1/result.json`, devPayload(['README.md']));
    const browser =
      'Browser execution evidence:\nTouched specs not run: tests/omitted.flow.spec.ts\nExecuted: tests/login.spec.ts [chromium] — 2 passed';
    await put(
      `${STEPS}/${GATE}--local_verification/cycle-1/result.md`,
      `${VERIFIED}\n${browser}\n`,
    );
    stubCommits([
      [`${OPENING}/cycle-1/result.json`, 100],
      [`${GATE}--local_verification/cycle-1/result.md`, 110],
    ]);
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));
    expect(history.text).toContain(browser);
  });

  it("cycle 2: the earlier round, then this round's verification, then Now", async () => {
    await cr1Round1();
    await put(`${STEPS}/${GATE}--developer/cycle-2/result.json`, devPayload(['README.md']));
    await put(`${STEPS}/${GATE}--local_verification/cycle-2/result.md`, VERIFIED);
    stubCommits([
      [`${OPENING}/cycle-1/result.json`, 100],
      [`${GATE}--code_review_l2/cycle-1/result.json`, 110],
      [`${GATE}--local_verification/cycle-1/result.md`, 105],
      [`${GATE}--developer/cycle-2/result.json`, 120],
      [`${GATE}--local_verification/cycle-2/result.md`, 130],
    ]);

    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(2));

    expect(history.reviewCommentsFromCycle).toBe(1);
    const text = history.text;
    expect(text).toContain('### Cycle 1 (latest)');
    const verification = text.indexOf('### Verification — this round (cycle 2)');
    expect(verification).toBeGreaterThan(text.indexOf('### Cycle 1 (latest)'));
    expect(verification).toBeLessThan(text.indexOf('### Now'));
  });

  it("a verification left over from an earlier run of the gate is not this round's", async () => {
    await put(`${STEPS}/${OPENING}/cycle-1/result.json`, devPayload(['README.md']));
    await put(`${STEPS}/${GATE}--local_verification/cycle-1/result.md`, VERIFIED);
    stubCommits([
      // Committed before the delivery this round reviews.
      [`${GATE}--local_verification/cycle-1/result.md`, 90],
      [`${OPENING}/cycle-1/result.json`, 100],
    ]);

    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));

    expect(history.text).not.toContain('### Verification');
    expect(history.text).toContain('### Now');
  });

  it('a failed verification (a reviewer that ran beside it) names the commands and where the output is', async () => {
    await put(`${STEPS}/${OPENING}/cycle-1/result.json`, devPayload(['README.md']));
    await put(
      `${STEPS}/${GATE}--local_verification/cycle-1/result.md`,
      'RESULT: failed\n\n$ npm run test (exit 1)\nFAIL src/a.test.ts\n',
    );
    stubCommits([]);

    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));

    expect(history.text).toContain('local_verification: fail\n  $ npm run test (exit 1)\n');
    expect(history.text).toContain(
      `The full output: \`${STEPS}/${GATE}--local_verification/cycle-1/result.md\`.`,
    );
    expect(history.text).not.toContain('FAIL src/a.test.ts');
  });

  it('the verifier itself, the developer, and a design reviewer in cycle 1 get the base reference', async () => {
    await put(`${STEPS}/${GATE}--local_verification/cycle-1/result.md`, VERIFIED);
    stubCommits([]);
    const builder = new GateHistoryBuilder(gateDefinitionFixture);

    const verifier = await builder.build(
      input({
        activityType: 'local_verification',
        activityRole: 'verifier',
        stepKey: `${GATE}--local_verification/cycle-1`,
        reviewComments: [],
      }),
    );
    const developer = await builder.build(
      input({ stepKey: `${OPENING}/cycle-1`, reviewComments: [] }),
    );
    const design = await builder.build(
      input({
        activityType: 'design_review_l1',
        activityRole: 'reviewer',
        stepKey: 'default-cr-3--design_review_l1/cycle-1',
        phaseId: null,
        reviewComments: [],
      }),
    );

    for (const history of [verifier, developer, design]) {
      expect(history.text).toContain('## CR history');
      expect(history.reviewCommentsFromCycle).toBeNull();
    }
  });

  // #10 settles #17's half: Rogo's `report_step` handler writes plan.yaml, so
  // an uncommitted plan.yaml is not an agent's edit.
  it('Now never lists plan.yaml as a record an agent edited', async () => {
    await put(`${STEPS}/${OPENING}/cycle-1/result.json`, devPayload(['README.md']));
    await put(`${STEPS}/${GATE}--local_verification/cycle-1/result.md`, VERIFIED);
    stubCommits(
      [],
      [...WORKTREE_ROWS, { path: `${DOCS}/plan.yaml`, op: 'M', additions: 4, deletions: 4 }],
    );
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));
    expect(history.text).toContain(
      `  Pipeline records edited by an agent: 1 (${DOCS}/documents-profile.json)`,
    );
    expect(history.text).not.toContain('plan.yaml');
  });

  it('still never fails the run: an unreadable trail is the base reference', async () => {
    stubCommits([]);
    registerGitService({
      lastCommits: () => Promise.reject(new Error('git log failed')),
    } as Partial<IGitService> as IGitService);
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(reviewer(1));
    expect(history.text).toContain('## CR history');
  });
});

describe('GateHistoryBuilder — retained history authority', () => {
  it('keeps the exact prompt after the worktree disappears, including bundled record references', async () => {
    await cr1Round1();
    stubCommits([
      [`${OPENING}/cycle-1/result.json`, 100],
      [`${GATE}--code_review_l2/cycle-1/result.json`, 110],
      [`${GATE}--local_verification/cycle-1/result.md`, 105],
    ]);
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const before = await builder.build(input());
    retained.bundled = true;
    await rm(worktree, { recursive: true, force: true });
    expect(await builder.build(input())).toEqual(before);
    expect(before.text).toContain('code_review_l2: REVISE');
  });

  it('excludes a state-listed running draft and an unreferenced completed revision', async () => {
    await cr1Round1();
    stubCommits([
      [`${OPENING}/cycle-1/result.json`, 100],
      [`${GATE}--code_review_l2/cycle-1/result.json`, 110],
      [`${GATE}--local_verification/cycle-1/result.md`, 105],
    ]);
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const before = await builder.build(reviewer(2));
    await put(
      `${STEPS}/${GATE}--local_verification/cycle-2/result.md`,
      'RESULT: failed\nDRAFT MUST NEVER APPEAR',
    );
    const draft = retained.rows.get(`${GATE}--local_verification/cycle-2`);
    if (draft === undefined) throw new Error('missing draft fixture');
    draft.status = 'running';
    draft.completedAt = null;
    await put(`${STEPS}/${GATE}--developer/cycle-2/result.json`, devPayload(['unaccepted.ts']));
    retained.excluded.add(`${GATE}--developer/cycle-2`);
    expect(await builder.build(reviewer(2))).toEqual(before);
  });

  it('reads Docs Now solely from accepted immutable producer revisions after worktree removal', async () => {
    const first = 'default-cr-2--solution_architect/cycle-1';
    const second = 'default-cr-3--solution_architect/cycle-2';
    await put(`${STEPS}/${first}/result.json`, '{}');
    await put(`${STEPS}/${second}/result.json`, '{}');
    retained.commits(
      commitsOf([
        [`${first}/result.json`, 'actual-first-sha', 100],
        [`${second}/result.json`, 'actual-second-sha', 120],
      ]),
    );
    retained.document(first, `${DOCS}/design/design.md`, 'initial');
    retained.document(first, `${DOCS}/design/risks.md`, 'retained unchanged');
    retained.document(second, `${DOCS}/design/design.md`, 'accepted revision');
    retained.document(
      'unreferenced-draft',
      `${DOCS}/design/risks.md`,
      'must not replace accepted content',
    );
    registerGitService({} as IGitService);
    await rm(worktree, { recursive: true, force: true });
    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        phaseId: null,
        activityType: 'design_review_l1',
        activityRole: 'reviewer',
        stepKey: 'default-cr-3--design_review_l1/cycle-2',
        reviewComments: [],
      }),
    );
    expect(history.text).toContain('  changed    design/design.md\n  unchanged  design/risks.md');
  });
});

it('dates retained files by the actual activity completion and retains a post-run failure marker', async () => {
  const key = `${GATE}--developer/cycle-1`;
  await put(`${STEPS}/${key}/result.json`, devPayload(['must-not-be-delivered.ts']));
  await put(`${STEPS}/${key}/failed.md`, 'post-run: delivery was refused');
  const record = retained.rows.get(key);
  if (record === undefined) throw new Error('missing record');
  record.completedAt = new Date(123_456);
  record.deliveredSha = 'real-delivery-sha';
  record.deliveryError = 'delivery refused';
  const position = gatePositionOf(
    `${GATE}--developer/cycle-2`,
    'developer',
    await gateDefinitionFixture(),
  );
  if (position === null) throw new Error('missing position');
  const folders = await readGateTrail(input(), position);
  expect(folders).toEqual([
    {
      stepId: `${GATE}--developer`,
      cycle: 1,
      files: [
        {
          name: 'failed.md',
          content: 'post-run: delivery was refused',
          committedAt: 123,
          commitSha: 'real-delivery-sha',
        },
      ],
    },
  ]);
});

function history(currentRunId: string | null): void {
  registerRunHistory({
    currentRun: (changeRequestId: string) =>
      Promise.resolve(
        currentRunId === null
          ? null
          : {
              id: currentRunId,
              changeRequestId,
              number: 2,
              reason: 'restart',
              redoRequestId: null,
              startedAt: new Date(0),
              startedBy: null,
              endedAt: null,
              endReason: null,
              source: 'workflow',
            },
      ),
    runs: () => Promise.resolve([]),
  } as unknown as IRunHistory);
}

async function trail() {
  const position = gatePositionOf(
    `${GATE}--developer/cycle-2`,
    'developer',
    await gateDefinitionFixture(),
  );
  if (position === null) throw new Error('missing position');
  return readGateTrail(input(), position);
}

// Current run (_plans/activity-data-model.md 5.1): the captured ids still pick the gate's
// records; run history only constrains them to the change request's current run.
describe('GateHistoryBuilder — current run', () => {
  afterEach(() => {
    resetRunHistory();
  });

  it('two runs: a captured id an earlier run placed is refused, never read as this gate history', async () => {
    const key = `${GATE}--developer/cycle-1`;
    await put(`${STEPS}/${key}/result.json`, devPayload(['old-run.ts']));
    const record = retained.rows.get(key);
    if (record === undefined) throw new Error('missing record');
    record.runId = 'run-1';
    history('run-2');
    await expect(trail()).rejects.toThrow('Accepted gate history record is missing');
    record.runId = 'run-2';
    await expect(trail()).resolves.toHaveLength(1);
  });

  it('same run, redone: the accepted record answers, the newer unaccepted one never does', async () => {
    const key = `${GATE}--developer/cycle-1`;
    await put(`${STEPS}/${key}/result.json`, devPayload(['accepted.ts']));
    const newer = `${GATE}--developer/cycle-1-redo`;
    const accepted = retained.rows.get(key);
    if (accepted === undefined) throw new Error('missing record');
    retained.rows.set(newer, {
      ...accepted,
      id: newer,
      completedAt: new Date(999_999),
    });
    retained.excluded.add(newer);
    retained.document(newer, `${STEPS}/${key}/result.json`, devPayload(['unaccepted.ts']));
    for (const row of retained.rows.values()) row.runId = 'run-2';
    history('run-2');
    const folders = await trail();
    expect(JSON.stringify(folders)).toContain('accepted.ts');
    expect(JSON.stringify(folders)).not.toContain('unaccepted.ts');
  });

  it('legacy-tolerant: unplaced records and a CR with no current run read as before', async () => {
    const key = `${GATE}--developer/cycle-1`;
    await put(`${STEPS}/${key}/result.json`, devPayload(['legacy.ts']));
    history('run-2');
    await expect(trail()).resolves.toHaveLength(1);
    const record = retained.rows.get(key);
    if (record === undefined) throw new Error('missing record');
    record.runId = 'run-1';
    history(null);
    await expect(trail()).resolves.toHaveLength(1);
  });
});

// model-step-tools 2.5: the final gate's reviewer is told this round's verification and the Now
// block — the whole change against its base, since every phase is committed by then.
describe("GateHistoryBuilder — this round's verification, for the final gate's reviewer", () => {
  const FINAL = 'default-cr-10';
  it('cycle 1: the verification that ran before it, and the change against its base', async () => {
    retained = new RetainedGateHistory('cr-1', null as never);
    await put(`${STEPS}/${FINAL}--local_verification/cycle-1/result.md`, VERIFIED);
    stubCommits([[`${FINAL}--local_verification/cycle-1/result.md`, 110]]);
    const from: string[] = [];
    registerGitService({
      lastCommits: () => Promise.reject(new Error('trail git forbidden')),
      headSha: () => Promise.resolve('a'.repeat(40)),
      changedFiles: (_repo: string, _cr: string, start: string) => {
        from.push(start);
        return Promise.resolve(WORKTREE_ROWS);
      },
    } as Partial<IGitService> as IGitService);
    registerChangeRequestService({
      findById: () =>
        Promise.resolve({
          id: 'cr-1',
          repositoryId: 'repo-1',
          targetBranch: 'main',
          featureBranchName: 'feature/cr-1-readme',
          baseSha: 'b'.repeat(40),
        } as never),
    } as Partial<IChangeRequestService> as IChangeRequestService);

    const history = await new GateHistoryBuilder(gateDefinitionFixture).build(
      input({
        activityType: 'cr_reviewer',
        activityRole: 'reviewer',
        stepKey: `${FINAL}--cr_reviewer/cycle-1`,
        phaseId: null,
        stepParameters: { assuranceLevel: 2 },
        reviewComments: [],
      }),
    );

    expect(history.text).toContain(
      '### Verification — this round (cycle 1), run before you (from its result, not from any report)',
    );
    expect(history.text).toContain(
      'These checks already passed on the worktree you are reviewing.',
    );
    expect(history.text).toContain(
      '### Now — this change against its base, every phase (from git, not from any report)',
    );
    expect(from).toEqual(['b'.repeat(40)]);
  });
});
