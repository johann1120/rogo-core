import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
// The gate comment ledger from the history build (_plans/jev/jev-pilots-implementation.md 5.2,
// 5.5): a reviewer's build from round 2 on starts `gate_comment_addressed` behind it, never
// awaited — the section returned is the one returned with nothing wired, byte for byte, while the
// model or the log hangs; four parallel reviewers of a round share one row per item; a producer's
// build and round 1 ask nothing; the phase gate's request carries the uncommitted files and the
// cited diffs; a read that fails only logs. On a box with no route the ledger reads nothing at all
// (the Phase 5 follow-up): its git calls and scope reads are the unwired build's. And
// `GitGateTrails` reads the folders the builder does.
//
// The fixtures are step folders in a temp worktree with a git port that answers by its arguments,
// as the 0.5 baseline's (`gate-history-builder.baseline.spec.ts`, which stays as it is).

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  configureDecide,
  type DecideSettings,
} from '../../../src/change-requests/core/decide/decide.js';
import { FakeDecisionLog } from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionLog.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  registerDecisionLog,
  resetDecisionLog,
} from '../../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import {
  registerDecisionModel,
  resetDecisionModel,
} from '../../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import {
  type IChangeRequestService,
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type {
  CrHistory,
  CrHistoryInput,
} from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import {
  registerScopeContextResolver,
  resetScopeContextResolver,
} from '../../../src/change-requests/core/ports/ScopeContextResolver.port.js';
import { GitGateTrails } from '../../../src/change-requests/infrastructure/agents/execution/GitGateTrails.js';
import { GateHistoryBuilder } from '../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  registerModelUses,
  resetModelUses,
} from '../../../src/models/core/ports/ModelUses.port.js';
import { NullDecisionModel } from '../../../src/models/infrastructure/providers/NullDecisionModel.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import {
  type IGitService,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import {
  codeReview,
  DESIGN_GATE,
  DESIGN_OPENING,
  DOCS,
  design,
  designReview,
  developer,
  file,
  must,
  PHASE_GATE,
  PHASE_OPENING,
  resultJson,
  retainedByWorktree,
  stubGit,
  type TrailFile,
  writeTrail,
} from '../../_helpers/gate-trail.js';

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});

const SETTINGS: DecideSettings = {
  timeoutMs: 100,
  maxInFlight: 8,
  act: [],
  captureContent: false,
  random: () => 0,
};

let worktree: string;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  worktree = await mkdtemp(path.join(tmpdir(), 'gate-ledger-builder-'));
  configureDecide(SETTINGS);
});

afterEach(async () => {
  resetGitService();
  resetDecisionModel();
  resetDecisionLog();
  resetModelUses();
  resetChangeRequestService();
  configureDecide(SETTINGS);
  await rm(worktree, { recursive: true, force: true });
});

const DESIGN_REVISE = designReview(
  'revise',
  [
    {
      id: 'c1',
      sectionId: 'design#approach',
      comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
      kind: 'must_fix',
      conditionId: 'cond-1',
    },
    {
      id: 'c2',
      sectionId: 'design#components',
      comment: ['Which component owns the backoff clock? The design names none.'],
      kind: 'question',
    },
    { id: 'c3', sectionId: 'design#risks', comment: ['Consider the jitter.'], kind: 'suggestion' },
  ],
  [{ id: 'cond-1', condition: 'The bound is three attempts and a test proves it.' }],
);

// Round 1 of the design gate at L2: the lead reviewer and one lens reject, two lenses approve;
// round 2's revise turn delivered, its reviewers in flight.
const DESIGN_TRAIL: TrailFile[] = [
  file(
    DESIGN_OPENING,
    1,
    'result.json',
    resultJson(design(['Retry with backoff.'], 'Sender')),
    100,
  ),
  file(`${DESIGN_GATE}--design_review_l2`, 1, 'result.json', resultJson(DESIGN_REVISE), 110),
  file(
    `${DESIGN_GATE}--design_review_security`,
    1,
    'result.json',
    resultJson(
      designReview('revise', [
        {
          id: 's1',
          sectionId: 'design#interfaces',
          comment: [
            'Name who may call the retry endpoint.',
            "Say where the caller's token is verified.",
          ],
          kind: 'must_fix',
        },
      ]),
    ),
    111,
  ),
  file(
    `${DESIGN_GATE}--design_review_ops`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    112,
  ),
  file(
    `${DESIGN_GATE}--design_review_cost`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    113,
  ),
  file(
    `${DESIGN_GATE}--solution_architect`,
    2,
    'result.json',
    resultJson(design(['Retry at most three times.'], 'Sender')),
    120,
  ),
  file(`${DESIGN_GATE}--design_review_l2`, 2, 'instructions.md', 'brief', null),
];

// The l2 reviewer's must-fix and question, and the security lens's two asks.
const DESIGN_ITEMS = 4;

function stubDesignGit(commits: Awaited<ReturnType<typeof writeTrail>>): void {
  stubGit({
    worktree,
    commits,
    committed: new Map([[`${DOCS}/design/`, [`${DOCS}/design/design.md`]]]),
    diffRows: (from) =>
      from === 'sha100'.padEnd(40, '0')
        ? [{ path: `${DOCS}/design/design.md`, op: 'M', additions: 6, deletions: 2 }]
        : [],
  });
}

function input(over: Partial<CrHistoryInput> & Pick<CrHistoryInput, 'stepKey'>): CrHistoryInput {
  return {
    activityType: 'design_review_l2',
    activityRole: 'reviewer',
    crDocsDirRel: DOCS,
    phaseId: null,
    repositoryId: 'repo-1',
    changeRequestId: 'cr-7',
    changeRequestBranch: 'feature/cr-7-retry-bound',
    worktreePath: worktree,
    stepParameters: { assuranceLevel: 2 },
    reviewComments: [],
    ...over,
  };
}

const reviewer = (type: string, cycle = 2): CrHistoryInput =>
  input({ activityType: type, stepKey: `${DESIGN_GATE}--${type}/cycle-${String(cycle)}` });

// The decide ports on fakes; `reply` scripts the model.
function wireDecide(reply?: ScriptedDecision): { model: FakeDecisionModel; log: FakeDecisionLog } {
  const model = new FakeDecisionModel();
  if (reply !== undefined) model.script('typesafe/jev-1.13.0', reply);
  const log = new FakeDecisionLog();
  const uses = new FakeModelUses([JEV]);
  void uses.set(
    'decide.gate_comment_addressed',
    { entryId: 'e-jev', fallbackEntryIds: [] },
    'test',
  );
  registerDecisionModel(model);
  registerDecisionLog(log);
  registerModelUses(uses);
  return { model, log };
}

const hang = (): Promise<never> =>
  new Promise<never>(() => {
    // Never settles.
  });

// The section a build returns with nothing of Decide wired: the 0.5 baseline's world.
async function unwired(run: CrHistoryInput): Promise<CrHistory> {
  const builder = new GateHistoryBuilder(gateDefinitionFixture);
  const history = await builder.build(run);
  await builder.settled();
  return history;
}

describe('the ledger behind the history build', () => {
  it('the same with a log that hangs, and with every decide port failing', async () => {
    stubDesignGit(await writeTrail(worktree, DESIGN_TRAIL));
    const expected = await unwired(reviewer('design_review_l2'));

    const hanging = wireDecide();
    hanging.log.beforeClaim = () => hang();
    const behindHang = new GateHistoryBuilder(gateDefinitionFixture);
    expect(await behindHang.build(reviewer('design_review_l2'))).toEqual(expected);
    // The claim gives up at DECIDE_TIMEOUT_MS; nothing of it stays in flight.
    await behindHang.settled();

    const failing = wireDecide();
    failing.log.beforeClaim = () => Promise.reject(new Error('db down'));
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    expect(await builder.build(reviewer('design_review_l2'))).toEqual(expected);
    await builder.settled();
    expect(failing.log.rows.size).toBe(0);
  });

  it('asks every earlier item against the delivery, one row each, answered', async () => {
    stubDesignGit(await writeTrail(worktree, DESIGN_TRAIL));
    const { model, log } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    await builder.build(reviewer('design_review_l2'));
    await builder.settled();

    expect(model.requests).toHaveLength(1);
    const request = must(model.requests[0]);
    expect(request.questions).toHaveLength(DESIGN_ITEMS);
    expect(Object.keys(request.state).slice(0, 3)).toEqual([
      'gate',
      'delivery',
      'delivery_documents',
    ]);
    expect(request.state['delivery']).toContain('Retry at most three times.');
    expect(request.state['delivery_documents']).toContain('changed    design/design.md');
    const rows = [...log.rows.values()];
    expect(rows).toHaveLength(DESIGN_ITEMS);
    expect(rows.every((r) => r.outcome === 'ok' && r.mode === 'shadow')).toBe(true);
    expect(rows.every((r) => r.subject.key.startsWith('cr-7:3:cr:2:sha120000000:'))).toBe(true);
    expect(rows.map((r) => r.stateSummary.split('\n')[0])).toEqual([
      expect.stringContaining('[must_fix] design#approach — The retry has no bound.'),
      expect.stringContaining('[question] design#components — Which component owns'),
      expect.stringContaining('[must_fix] design#interfaces — Name who may call'),
      expect.stringContaining("[must_fix] design#interfaces — Say where the caller's token"),
    ]);
    expect(rows[0]?.changeRequestId).toBe('cr-7');
    expect(rows[0]?.repositoryId).toBe('repo-1');
  });

  // _plans/review-panels.md 3.7: the ask is one per gate round, not one per run. Every reviewer run
  // of the round starts it, but each item's row is claimed by its subject — the change request, the
  // gate, the round, the delivery and the item, never the run — so a panel's members (each under
  // its own `~m<k>` step id) and its consolidator add reads, not model asks.
  it("a panel's members and its consolidator share the round's rows; every item asked once", async () => {
    stubDesignGit(await writeTrail(worktree, DESIGN_TRAIL));
    const { model, log } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    const runs = ['~m1', '~m2', ''].map((suffix) =>
      input({
        activityType: 'design_review_l2',
        stepKey: `${DESIGN_GATE}--design_review_l2${suffix}/cycle-2`,
      }),
    );
    const histories = await Promise.all(runs.map((run) => builder.build(run)));
    await builder.settled();

    expect(histories.every((h) => h.text.includes('## Gate history — attempt 2'))).toBe(true);
    expect(log.rows.size).toBe(DESIGN_ITEMS);
    const asked = model.requests.flatMap((r) =>
      Object.keys(r.state).filter((key) => key.startsWith('item_')),
    );
    expect(asked).toHaveLength(DESIGN_ITEMS);
    expect(new Set(asked).size).toBe(DESIGN_ITEMS);
  });

  it("a producer's build and round 1 ask nothing", async () => {
    stubDesignGit(await writeTrail(worktree, DESIGN_TRAIL));
    const { model, log } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    await builder.build(
      input({
        activityType: 'solution_architect',
        activityRole: 'designer',
        stepKey: `${DESIGN_GATE}--solution_architect/cycle-2`,
      }),
    );
    await builder.build(reviewer('design_review_l2', 1));
    await builder.settled();
    expect(model.requests).toHaveLength(0);
    expect(log.rows.size).toBe(0);
  });

  it("the phase gate's request carries the uncommitted files and each cited file's diff", async () => {
    const commits = await writeTrail(worktree, [
      file(
        PHASE_OPENING,
        1,
        'result.json',
        resultJson(developer(['Bounded it.'], [['src/retry.ts', false]])),
        100,
      ),
      file(`${PHASE_GATE}--local_verification`, 1, 'result.md', 'RESULT: passed\n', 105),
      file(
        `${PHASE_GATE}--code_review_l2`,
        1,
        'result.json',
        resultJson(
          codeReview('revise', [
            {
              id: 'f1',
              file: 'src/retry.ts',
              line: 14,
              finding: ['Stop at `i < max`.'],
              severity: 'blocking',
            },
            { id: 'f2', file: 'test/retry.test.ts', line: 9, finding: ['Assert the delay.'] },
          ]),
        ),
        110,
      ),
      file(
        `${PHASE_GATE}--developer`,
        2,
        'result.json',
        resultJson(developer(['Stopped at three.'], [['src/retry.ts', false]])),
        120,
      ),
      file(`${PHASE_GATE}--local_verification`, 2, 'result.md', 'RESULT: passed\n', 130),
    ]);
    stubGit({
      worktree,
      commits,
      worktreeRows: [{ path: 'src/retry.ts', op: 'M', additions: 4, deletions: 2 }],
      fileDiffs: new Map([['src/retry.ts', '-  i <= max\n+  i < max']]),
    });
    const { model, log } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    await builder.build(
      input({
        activityType: 'code_review_l2',
        stepKey: `${PHASE_GATE}--code_review_l2/cycle-2`,
        phaseId: 'phase-row-1',
      }),
    );
    await builder.settled();
    const state = model.requests[0]?.state ?? {};
    expect(state['delivery']).toContain('Stopped at three.');
    expect(state['delivery_changes']).toContain('  M src/retry.ts  +4 −2');
    expect(state['delivery_changes']).toContain(
      '### Diff now: src/retry.ts\n-  i <= max\n+  i < max',
    );
    // A cited file with no diff now is left out.
    expect(state['delivery_changes']).not.toContain('test/retry.test.ts');
    expect(
      [...log.rows.values()].map((r) => r.subject.key.split(':').slice(0, 4).join(':')),
    ).toEqual(['cr-7:2:phase-row-1:2', 'cr-7:2:phase-row-1:2']);
  });

  // _plans/one-citation-reader-and-shared-helpers.md, 4.7: a cited file is diffed as a repo path
  // (`./src/retry.ts` and `src\retry.ts` are `src/retry.ts`, once); a path outside the repository
  // is not diffed.
  it('diffs each cited file once, as a repo path', async () => {
    const commits = await writeTrail(worktree, [
      file(
        PHASE_OPENING,
        1,
        'result.json',
        resultJson(developer(['Bounded it.'], [['src/retry.ts', false]])),
        100,
      ),
      file(`${PHASE_GATE}--local_verification`, 1, 'result.md', 'RESULT: passed\n', 105),
      file(
        `${PHASE_GATE}--code_review_l2`,
        1,
        'result.json',
        resultJson(
          codeReview('revise', [
            { id: 'f1', file: './src/retry.ts', line: 14, finding: ['Stop at `i < max`.'] },
            { id: 'f2', file: String.raw`src\retry.ts`, line: 15, finding: ['Name the bound.'] },
            { id: 'f3', file: '/etc/retry.ts', line: 1, finding: ['Not in the repository.'] },
          ]),
        ),
        110,
      ),
      file(
        `${PHASE_GATE}--developer`,
        2,
        'result.json',
        resultJson(developer(['Stopped at three.'], [['src/retry.ts', false]])),
        120,
      ),
      file(`${PHASE_GATE}--local_verification`, 2, 'result.md', 'RESULT: passed\n', 130),
    ]);
    const stub = stubGit({
      worktree,
      commits,
      worktreeRows: [{ path: 'src/retry.ts', op: 'M', additions: 4, deletions: 2 }],
      fileDiffs: new Map([['src/retry.ts', '-  i <= max\n+  i < max']]),
    });
    const diffed: string[] = [];
    const fileDiff = must(stub.fileDiff);
    registerGitService({
      ...stub,
      fileDiff: (repo, cr, from, to, rel) => {
        diffed.push(rel);
        return fileDiff(repo, cr, from, to, rel);
      },
    } as IGitService);
    const { model } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    await builder.build(
      input({
        activityType: 'code_review_l2',
        stepKey: `${PHASE_GATE}--code_review_l2/cycle-2`,
        phaseId: 'phase-row-1',
      }),
    );
    await builder.settled();
    expect(diffed).toEqual(['src/retry.ts']);
    expect(model.requests[0]?.state['delivery_changes']).toContain(
      '### Diff now: src/retry.ts\n-  i <= max\n+  i < max',
    );
  });

  it('a read that fails only logs: the build returns as it did, nothing is asked', async () => {
    await writeTrail(worktree, DESIGN_TRAIL);
    must(retainedByWorktree.get(worktree)).fail = true;
    const stub: Partial<IGitService> = {
      lastCommits: () => Promise.reject(new Error('git broke')),
    };
    registerGitService(stub as IGitService);
    const expected = await unwired(reviewer('design_review_l2'));
    const { model } = wireDecide();
    const builder = new GateHistoryBuilder(gateDefinitionFixture);
    expect(await builder.build(reviewer('design_review_l2'))).toEqual(expected);
    await builder.settled();
    expect(model.requests).toHaveLength(0);
  });
});

// Every git call and scope read a build makes, counted: the git port the fixture stubs, each method
// wrapped, and a scope resolver that only counts.
function countReads(stub: Partial<IGitService>): { git: () => number; scope: () => number } {
  let git = 0;
  let scope = 0;
  const counted = Object.fromEntries(
    Object.entries(stub).map(([name, fn]) => [
      name,
      (...args: unknown[]): unknown => {
        git += 1;
        return (fn as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  );
  registerGitService(counted as unknown as IGitService);
  registerScopeContextResolver({
    resolve: () => {
      scope += 1;
      return Promise.reject(new Error('not resolved here'));
    },
  });
  return { git: () => git, scope: () => scope };
}

// One reviewer's build, the ledger behind it settled, and the reads it made.
async function readsOfBuild(
  stub: Partial<IGitService>,
): Promise<{ git: number; durable: number; scope: number; history: CrHistory }> {
  const counts = countReads(stub);
  const retained = must(retainedByWorktree.get(worktree));
  const initialReads = retained.reads;
  const builder = new GateHistoryBuilder(gateDefinitionFixture);
  const history = await builder.build(reviewer('design_review_l2'));
  await builder.settled();
  return {
    git: counts.git(),
    durable: retained.reads - initialReads,
    scope: counts.scope(),
    history,
  };
}

describe('the ledger on a box with no route (the Phase 5 follow-up)', () => {
  afterEach(() => {
    resetScopeContextResolver();
  });

  it("reads nothing for the ledger: the git calls are the unwired build's, no scope, no row", async () => {
    const commits = await writeTrail(worktree, DESIGN_TRAIL);
    const gitStub = (): Partial<IGitService> =>
      stubGit({
        worktree,
        commits,
        committed: new Map([[`${DOCS}/design/`, [`${DOCS}/design/design.md`]]]),
        diffRows: (from) =>
          from === 'sha100'.padEnd(40, '0')
            ? [{ path: `${DOCS}/design/design.md`, op: 'M', additions: 6, deletions: 2 }]
            : [],
      });

    // Nothing of Decide wired: the 0.5 baseline's world, and `new GateHistoryBuilder(gateDefinitionFixture)` as it is.
    const unwiredBuild = await readsOfBuild(gitStub());
    expect(unwiredBuild.history.text).toContain('## Gate history — attempt 2');
    expect(unwiredBuild.scope).toBe(0);

    // The Null model (no route on this box, as in production without the TypeSafe env).
    const log = new FakeDecisionLog();
    const uses = new FakeModelUses([JEV]);
    void uses.set(
      'decide.gate_comment_addressed',
      { entryId: 'e-jev', fallbackEntryIds: [] },
      'test',
    );
    registerDecisionModel(new NullDecisionModel());
    registerDecisionLog(log);
    registerModelUses(uses);
    const nullModel = await readsOfBuild(gitStub());
    expect(nullModel).toEqual(unwiredBuild);

    // A model the use names, but no route to it; and a use that names no model.
    const unrouted = new FakeDecisionModel();
    unrouted.unrouted.add('typesafe/jev-1.13.0');
    registerDecisionModel(unrouted);
    expect(await readsOfBuild(gitStub())).toEqual(unwiredBuild);
    registerDecisionModel(new FakeDecisionModel());
    registerModelUses(new FakeModelUses([JEV]));
    expect(await readsOfBuild(gitStub())).toEqual(unwiredBuild);
    expect(log.rows.size).toBe(0);
    expect(unrouted.requests).toHaveLength(0);

    // With a route the same counter sees the ledger's own reads: the trail again, the documents,
    // the scope.
    const routed = wireDecide();
    const withRoute = await readsOfBuild(gitStub());
    expect(withRoute.history).toEqual(unwiredBuild.history);
    expect(withRoute.git).toBe(unwiredBuild.git);
    expect(withRoute.durable).toBeGreaterThan(unwiredBuild.durable);
    expect(withRoute.scope).toBe(1);
    expect(routed.log.rows.size).toBe(DESIGN_ITEMS);
  });

  it('a route check that hangs holds only the ledger, bounded by DECIDE_TIMEOUT_MS, and reads nothing', async () => {
    const commits = await writeTrail(worktree, DESIGN_TRAIL);
    const gitStub = (): Partial<IGitService> =>
      stubGit({
        worktree,
        commits,
        committed: new Map([[`${DOCS}/design/`, [`${DOCS}/design/design.md`]]]),
      });
    const unwiredBuild = await readsOfBuild(gitStub());

    const { model, log } = wireDecide();
    const uses = new FakeModelUses([JEV]);
    void uses.set(
      'decide.gate_comment_addressed',
      { entryId: 'e-jev', fallbackEntryIds: [] },
      'test',
    );
    uses.beforeGet = () => hang();
    registerModelUses(uses);
    const started = Date.now();
    const hanging = await readsOfBuild(gitStub());
    // The build returned at once; `settled()` waited out the check's own bound (100 ms here).
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hanging).toEqual(unwiredBuild);
    expect(hanging.scope).toBe(0);
    expect(model.requests).toHaveLength(0);
    expect(log.rows.size).toBe(0);
  });
});

const names = (folders: readonly { stepId: string; cycle: number }[]): string[] =>
  folders.map((f) => `${f.stepId}/${String(f.cycle)}`).toSorted((a, b) => a.localeCompare(b));

describe('GitGateTrails', () => {
  it("reads the gate's folders from the change request's worktree, as the builder does", async () => {
    stubDesignGit(await writeTrail(worktree, DESIGN_TRAIL));
    const crs: Partial<IChangeRequestService> = {
      findById: (id: string) =>
        Promise.resolve(
          id === 'cr-7'
            ? ({ id: 'cr-7', repositoryId: 'repo-1', crNumber: 7, slug: 'retry-bound' } as never)
            : null,
        ),
    };
    registerChangeRequestService(crs as IChangeRequestService);
    const position = must(
      gatePositionOf(`${DESIGN_GATE}--design_review_l2/cycle-2`, 'design_review_l2'),
    );
    const trails = new GitGateTrails();
    const through1 = await trails.read('cr-7', position, false);
    expect(names(through1)).toEqual(
      [
        `${DESIGN_OPENING}/1`,
        `${DESIGN_GATE}--design_review_l2/1`,
        `${DESIGN_GATE}--design_review_security/1`,
        `${DESIGN_GATE}--design_review_ops/1`,
        `${DESIGN_GATE}--design_review_cost/1`,
      ].toSorted((a, b) => a.localeCompare(b)),
    );
    const through2 = await trails.read('cr-7', position, true);
    expect(names(through2)).toContain(`${DESIGN_GATE}--solution_architect/2`);
    await expect(trails.read('cr-unknown', position, false)).rejects.toThrow('not found');
  });
});
