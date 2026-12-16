import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
import { RetainedGateHistory } from '../../_helpers/retained-gate-history.js';
// BASELINE — the jev plan's Phase 0.5 (_plans/jev/jev-pilots-implementation.md): what
// `GateHistoryBuilder.build` returns today, byte for byte, for a round-2 reviewer and a round-2
// producer — at a CR-level gate (design review) and at the phase gate (code review). Round 1 is
// gate-history-builder.spec.ts's (Phase 9 of _plans/faster-check-gates.md). The ledger (Phase 5) starts a decision from the reviewer's build without awaiting it,
// and its act switch (7.3) may add a "Still open from earlier rounds" section; with every switch
// off, every output here must stay exactly as it is. This file must stay unchanged: a phase that
// needs it to change stops and says why.
//
// The fixtures are step folders as the executor commits them, in a temp worktree; the git port is
// a stub that answers by its arguments (never by call order), so a later read that adds a git call
// does not move what is pinned here.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree the test itself creates */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type {
  CrHistory,
  CrHistoryInput,
} from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import { GateHistoryBuilder } from '../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import {
  type ChangedFile,
  type IGitService,
  type PathCommit,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const DOCS = '_rogo/change-requests/CR-7-retry-bound';
const STEPS = `${DOCS}/steps`;

const DESIGN_OPENING = 'default-cr-2--solution_architect';
const DESIGN_GATE = 'default-cr-3';
const PHASE_OPENING = 'phase-1--default-phase-1--developer';
const PHASE_GATE = 'phase-1--default-phase-2';

let worktree: string;
let retained: RetainedGateHistory;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  retained = new RetainedGateHistory('cr-7', 'phase-row-1');
  worktree = await mkdtemp(path.join(tmpdir(), 'gate-history-baseline-'));
});

afterEach(async () => {
  retained.reset();
  resetGitService();
  await rm(worktree, { recursive: true, force: true });
});

// A step folder file, written to the worktree and committed at `at` (sha `sha-<at>`). `at: null`
// is a file never committed.
interface TrailFile {
  rel: string;
  content: string;
  at: number | null;
}

async function writeTrail(files: readonly TrailFile[]): Promise<Map<string, PathCommit>> {
  const commits = new Map<string, PathCommit>();
  for (const file of files) {
    retained.put(
      `${STEPS}/${file.rel}`,
      file.content,
      file.at === null ? undefined : { sha: `sha-${String(file.at)}`, at: file.at },
    );
    const abs = path.join(worktree, STEPS, file.rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, file.content);
    if (file.at !== null) {
      commits.set(`${STEPS}/${file.rel}`, { sha: `sha-${String(file.at)}`, at: file.at });
    }
  }
  return commits;
}

// The git port, answering by its arguments: the step commits for the steps folder, the CR docs
// committed under a prefix, the working-tree rows against the branch head (`to === null`) and the
// rows between two commits.
function stubGit(opts: {
  commits: ReadonlyMap<string, PathCommit>;
  committed?: ReadonlyMap<string, readonly string[]>;
  worktreeRows?: readonly ChangedFile[];
  diffRows?: (from: string) => readonly ChangedFile[];
}): void {
  retained.documents(
    [...(opts.committed?.values() ?? [])].flat(),
    (opts.diffRows?.('sha-100') ?? []).map((r) => r.path),
  );
  const stub: Partial<IGitService> = {
    lastCommits: (_wt: string, prefix: string) =>
      Promise.resolve(prefix === STEPS ? new Map(opts.commits) : new Map<string, PathCommit>()),
    listCommittedFiles: (_wt: string, prefix: string) =>
      Promise.resolve([...(opts.committed?.get(prefix) ?? [])]),
    headSha: () => Promise.resolve('h'.repeat(40)),
    changedFiles: (_repo: string, _cr: string, from: string, to: string | null) =>
      Promise.resolve(
        to === null ? [...(opts.worktreeRows ?? [])] : [...(opts.diffRows?.(from) ?? [])],
      ),
  };
  registerGitService(stub as IGitService);
}

type RunInput = Partial<CrHistoryInput> & Pick<CrHistoryInput, 'stepKey'>;

function build(over: RunInput): Promise<CrHistory> {
  return new GateHistoryBuilder(gateDefinitionFixture).build({
    activityType: 'developer',
    activityRole: 'coder',
    crDocsDirRel: DOCS,
    phaseId: null,
    repositoryId: 'repo-1',
    changeRequestId: 'cr-7',
    changeRequestBranch: 'feature/cr-7-retry-bound',
    worktreePath: worktree,
    stepParameters: {},
    reviewComments: [],
    ...over,
  });
}

const intro = (label: string): string =>
  `Every earlier round of this gate (${label}), oldest first: what the producer delivered and ` +
  'what each reviewer decided. These are digests of the submitted results, not the sessions — ' +
  'the full outputs are in `_rogo/change-requests/CR-7-retry-bound/steps/`.';

// ── The CR-level gate: design review, at assurance level 2 ────────────────────────────────────

// A minimal-depth design, as `solution_architect` submits it.
function design(summary: string[], component: string): string {
  return JSON.stringify({
    depth: 'minimal',
    context: ['A failed webhook delivery is retried forever.', 'Nothing bounds it.'],
    goals: ['Bound the webhook retry'],
    nonGoals: ['Changing the webhook payload'],
    approach: {
      summary,
      narrative: 'The retry loop lives in one place, so the bound is enforced there.',
      diagrams: [],
    },
    components: [
      {
        name: component,
        change: 'modified',
        responsibility: ['Retry a failed webhook delivery.'],
        satisfies: ['R1'],
        areas: ['unmapped'],
        citations: [{ path: 'README.md', line: 1, justification: 'Documents the retry.' }],
      },
    ],
    mapProposal: [],
    interfaceChanges: [],
    dataModelChanges: [],
    decisions: [
      {
        id: 'dd-1',
        slug: 'bound-in-the-loop',
        title: 'Bound the retry in the loop itself',
        context: 'A scheduler-level bound would cover every job, but only this one retries.',
        decision: 'The retry loop stops after three attempts.',
        consequences: 'A second retrying job needs this revisited.',
        reversibility: 'two_way',
        areas: [],
        tags: [],
        derivedRequirements: [],
      },
    ],
    derivedRequirements: [],
    alternatives: [],
    risks: [],
    assumptions: { none: true, reason: ['The bound was stated exactly.'] },
    verification: [
      {
        requirementId: 'R1',
        method: 'test',
        shape: 'example',
        strategy: 'A test asserts the fourth attempt is never made.',
      },
    ],
    openQuestions: [],
    notAddressed: [],
    documentConformance: [],
    mustCoverEcho: [],
  });
}

// Round 1's structured rejection: a must-fix with its condition, a question and a suggestion.
const DESIGN_REVIEW_L2_REVISE = JSON.stringify({
  verdict: 'revise',
  revisionId: 1,
  conditions: [
    {
      id: 'cond-1',
      condition: 'The bound is three attempts and a test proves the fourth is never made.',
      checkAt: 'final_review',
    },
  ],
  comments: [
    {
      id: 'c1',
      doc: 'design/design.md',
      sectionId: 'design#approach',
      comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
      kind: 'must_fix',
      conditionId: 'cond-1',
    },
    {
      id: 'c2',
      doc: 'design/design.md',
      sectionId: 'design#components',
      comment: ['Which component owns the backoff clock? The design names none.'],
      kind: 'question',
    },
    {
      id: 'c3',
      doc: 'design/design.md',
      sectionId: 'design#risks',
      comment: ['Consider naming the jitter source.'],
      kind: 'suggestion',
    },
  ],
});

// Round 1's prose rejection: a `result.md` verdict with its asks as a list — the shape a
// verdict-file delivery commits, which the trail still reads beside the structured ones.
const DESIGN_REVIEW_SECURITY_REJECTED =
  'VERDICT: rejected\n\n' +
  'The retry endpoint is reachable without a check.\n' +
  '- Name who may call the retry endpoint.\n' +
  "- Say where the caller's token is verified.\n";

const DESIGN_ROUND_1: TrailFile[] = [
  {
    rel: `${DESIGN_OPENING}/cycle-1/result.json`,
    content: design(
      ['Retry the delivery with backoff.', 'The loop is unchanged otherwise.'],
      'Webhook sender',
    ),
    at: 100,
  },
  {
    rel: `${DESIGN_GATE}--design_review_l2/cycle-1/result.json`,
    content: DESIGN_REVIEW_L2_REVISE,
    at: 110,
  },
  {
    rel: `${DESIGN_GATE}--design_review_security/cycle-1/result.md`,
    content: DESIGN_REVIEW_SECURITY_REJECTED,
    at: 111,
  },
  {
    rel: `${DESIGN_GATE}--design_review_ops/cycle-1/result.json`,
    content: JSON.stringify({ verdict: 'approve', revisionId: 1 }),
    at: 112,
  },
];

// The producer's revise turn of round 2, delivered before round 2's reviewers start, and the
// brief of the reviewer in flight.
const DESIGN_ROUND_2_DELIVERY: TrailFile[] = [
  {
    rel: `${DESIGN_GATE}--solution_architect/cycle-2/result.json`,
    content: design(
      ['Retry the delivery at most three times.', 'The sender enforces the bound.'],
      'Webhook sender',
    ),
    at: 120,
  },
  { rel: `${DESIGN_GATE}--design_review_l2/cycle-2/instructions.md`, content: 'brief', at: null },
];

// The design documents at HEAD, and what changed since the round-1 delivery (`sha-100`).
function stubDesignGit(commits: ReadonlyMap<string, PathCommit>): void {
  stubGit({
    commits,
    committed: new Map([
      [`${DOCS}/design/`, [`${DOCS}/design/design.md`, `${DOCS}/design/risks.md`]],
    ]),
    diffRows: (from) =>
      from === 'sha-100'
        ? [
            { path: `${DOCS}/design/design.md`, op: 'M', additions: 6, deletions: 2 },
            { path: 'src/unrelated.ts', op: 'M', additions: 1, deletions: 1 },
          ]
        : [],
  });
}

const designReviewer = (cycle: number): RunInput => ({
  activityType: 'design_review_l2',
  activityRole: 'reviewer',
  stepKey: `${DESIGN_GATE}--design_review_l2/cycle-${String(cycle)}`,
  stepParameters: { assuranceLevel: 2 },
});

describe('baseline 0.5 — CR-level gate (design review, L2)', () => {
  it('round 2: the reviewer — round 1 in full, then the documents since its delivery', async () => {
    stubDesignGit(await writeTrail([...DESIGN_ROUND_1, ...DESIGN_ROUND_2_DELIVERY]));
    const history = await build(designReviewer(2));
    expect(history.reviewCommentsFromCycle).toBe(1);
    expect(history.text).toBe(
      [
        '## Gate history — attempt 2',
        '',
        intro('Design review'),
        '',
        '### Cycle 1 (latest)',
        'solution_architect: Retry the delivery with backoff.',
        '  Components: Webhook sender (modified)',
        'design_review_l2: REVISE',
        '  - [must_fix] design#approach (condition cond-1)',
        '    The retry has no bound.',
        '    Name the bound and where it is enforced.',
        '  - [question] design#components',
        '    Which component owns the backoff clock? The design names none.',
        '  - [suggestion] design#risks',
        '    Consider naming the jitter source.',
        '  - condition cond-1: The bound is three attempts and a test proves the fourth is never made.',
        'design_review_security: REJECTED',
        '  The retry endpoint is reachable without a check.',
        '  - Name who may call the retry endpoint.',
        "  - Say where the caller's token is verified.",
        'design_review_ops: APPROVE',
        '',
        '### Now — the documents since the cycle 1 delivery (from the store, not from any report)',
        '  changed    design/design.md',
        '  unchanged  design/risks.md',
      ].join('\n'),
    );
  });

  it('round 2: the producer, handed the round-1 comments — digests that point at them', async () => {
    stubDesignGit(await writeTrail(DESIGN_ROUND_1));
    const history = await build({
      activityType: 'solution_architect',
      activityRole: 'designer',
      stepKey: `${DESIGN_GATE}--solution_architect/cycle-2`,
      reviewComments: [
        '[cycle 1][design_review_l2] [must_fix] design#approach — The retry has no bound. Name the bound and where it is enforced.',
        '[cycle 1][design_review_l2] [question] design#components — Which component owns the backoff clock? The design names none.',
        '[cycle 1][design_review_security] The retry endpoint is reachable without a check.',
      ],
    });
    expect(history.reviewCommentsFromCycle).toBe(1);
    // A producer is not told the level, so a discountable gate's budget is left out.
    expect(history.text).toBe(
      [
        '## Gate history — attempt 2',
        '',
        intro('Design review'),
        '',
        '### Cycle 1 (latest — the Review Comments below are the ask, verbatim)',
        'solution_architect: Retry the delivery with backoff.',
        '  Components: Webhook sender (modified)',
        'design_review_l2: REVISE',
        '  - [must_fix] design#approach — The retry has no bound.',
        '  - [question] design#components — Which component owns the backoff clock?',
        'design_review_security: REJECTED',
        '  The retry endpoint is reachable without a check.',
        'design_review_ops: APPROVE',
      ].join('\n'),
    );
  });
});

// ── The phase gate: code review, at assurance level 2 ─────────────────────────────────────────

function developer(summary: string[], files: [filePath: string, isTest: boolean][]): string {
  return JSON.stringify({
    summary,
    fileChanges: files.map(([filePath, isTest]) => ({
      filePath,
      operation: 'modify',
      isTest,
      summary: ['changed'],
    })),
  });
}

// Round 1's structured rejection: three findings, one with evidence.
const CODE_REVIEW_L2_REVISE = JSON.stringify({
  verdict: 'revise',
  findings: [
    {
      id: 'f1',
      file: 'src/retry.ts',
      line: 14,
      quote: 'for (let i = 0; i <= max; i++) {',
      finding: ['The loop makes four attempts, not three.', 'Stop at `i < max`.'],
      category: 'correctness',
      severity: 'blocking',
      verification: 'test_fails',
      evidence: ['test/retry.test.ts > stops after three attempts fails'],
    },
    {
      id: 'f2',
      file: 'test/retry.test.ts',
      line: 9,
      quote: "it('retries', async () => {",
      finding: ['The test never asserts the delay between attempts.'],
      category: 'tests',
      severity: 'major',
      verification: 'static_confirmed',
    },
    {
      id: 'f3',
      file: 'src/retry.ts',
      line: 3,
      quote: 'const n = 3; // attempts',
      finding: ['`n` does not say what it counts. Name it `maxAttempts`.'],
      category: 'naming',
      severity: 'minor',
      verification: 'static_confirmed',
    },
  ],
  summary: ['Revise: the bound is off by one.', 'The delay is untested.'],
});

const VERIFIED =
  'RESULT: passed\n\n$ npm run lint (exit 0)\n$ npm run typecheck (exit 0)\n$ npm run test (exit 0)\n';

// A verifier's failed report: the phase gate's prose rejection — no reviewer ran on it.
const VERIFY_FAILED =
  'RESULT: failed\n\n' +
  '$ npm run test (exit 1)\n' +
  'FAIL test/retry.test.ts > stops after three attempts\n' +
  '  expected 3 calls, received 4\n';

const OPENING_DELIVERY: TrailFile = {
  rel: `${PHASE_OPENING}/cycle-1/result.json`,
  content: developer(
    ['Bounded the webhook retry.', 'Added a test for the bound.'],
    [
      ['src/retry.ts', false],
      ['test/retry.test.ts', true],
      [`${DOCS}/plan.yaml`, false],
    ],
  ),
  at: 100,
};

const CODE_ROUND_1: TrailFile[] = [
  OPENING_DELIVERY,
  { rel: `${PHASE_GATE}--local_verification/cycle-1/result.md`, content: VERIFIED, at: 105 },
  {
    rel: `${PHASE_GATE}--code_review_l2/cycle-1/result.json`,
    content: CODE_REVIEW_L2_REVISE,
    at: 110,
  },
];

const VERIFY_ROUND_1: TrailFile[] = [
  OPENING_DELIVERY,
  { rel: `${PHASE_GATE}--local_verification/cycle-1/result.md`, content: VERIFY_FAILED, at: 105 },
];

// The developer's revise turn of round 2 and that round's verification, both delivered before
// round 2's reviewer starts, and the reviewer's own brief.
const CODE_ROUND_2_DELIVERY: TrailFile[] = [
  {
    rel: `${PHASE_GATE}--developer/cycle-2/result.json`,
    content: developer(
      ['Stopped the loop at three attempts.', 'Asserted the delay.', 'Renamed `n`.'],
      [
        ['src/retry.ts', false],
        ['test/retry.test.ts', true],
      ],
    ),
    at: 120,
  },
  { rel: `${PHASE_GATE}--local_verification/cycle-2/result.md`, content: VERIFIED, at: 130 },
  { rel: `${PHASE_GATE}--code_review_l2/cycle-2/instructions.md`, content: 'brief', at: null },
];

// What the worktree holds uncommitted: code, Rogo's own records (left out), and one record an
// agent edited.
const WORKTREE_ROWS: ChangedFile[] = [
  { path: 'src/retry.ts', op: 'M', additions: 4, deletions: 2 },
  { path: 'test/retry.test.ts', op: 'M', additions: 18, deletions: 1 },
  { path: `${DOCS}/plan.yaml`, op: 'M', additions: 3, deletions: 3 },
  { path: `${DOCS}/documents-profile.json`, op: 'M', additions: 2, deletions: 0 },
  {
    path: `${STEPS}/${PHASE_GATE}--code_review_l2/cycle-2/instructions.md`,
    op: 'A',
    additions: 1,
    deletions: 0,
  },
];

const VERIFIED_THIS_ROUND = (cycle: number): string[] => [
  `### Verification — this round (cycle ${String(cycle)}), run before you (from its result, not from any report)`,
  'local_verification: pass',
  '  $ npm run lint (exit 0)',
  '  $ npm run typecheck (exit 0)',
  '  $ npm run test (exit 0)',
  '  These checks already passed on the worktree you are reviewing. Do not run them again to ' +
    'confirm it; run a check only to establish a finding of your own.',
];

const NOW = [
  '### Now — uncommitted in this phase (from git, not from any report)',
  '  M src/retry.ts        +4 −2',
  '  M test/retry.test.ts  +18 −1',
  '  Pipeline records edited by an agent: 1 (_rogo/change-requests/CR-7-retry-bound/documents-profile.json)',
];

const codeReviewer = (cycle: number): RunInput => ({
  activityType: 'code_review_l2',
  activityRole: 'reviewer',
  stepKey: `${PHASE_GATE}--code_review_l2/cycle-${String(cycle)}`,
  phaseId: 'phase-row-1',
  stepParameters: { assuranceLevel: 2 },
});

const codeProducer = (reviewComments: readonly string[]): RunInput => ({
  activityType: 'developer',
  activityRole: 'coder',
  stepKey: `${PHASE_GATE}--developer/cycle-2`,
  phaseId: 'phase-row-1',
  reviewComments,
});

describe('baseline 0.5 — phase gate (code review, L2)', () => {
  it("round 2: the reviewer — round 1 in full, this round's verification, then Now", async () => {
    stubGit({
      commits: await writeTrail([...CODE_ROUND_1, ...CODE_ROUND_2_DELIVERY]),
      worktreeRows: WORKTREE_ROWS,
    });
    expect(await build(codeReviewer(2))).toEqual({
      text: [
        '## Gate history — attempt 2',
        '',
        intro('Code review'),
        '',
        '### Cycle 1 (latest)',
        'developer: Bounded the webhook retry.',
        '  Reported: src/retry.ts, test/retry.test.ts, 1 pipeline record',
        'local_verification: pass',
        'code_review_l2: REVISE',
        '  - [blocking] src/retry.ts:14 (correctness, test_fails)',
        '    The loop makes four attempts, not three.',
        '    Stop at `i < max`.',
        '    evidence: test/retry.test.ts > stops after three attempts fails',
        '  - [major] test/retry.test.ts:9 (tests, static_confirmed)',
        '    The test never asserts the delay between attempts.',
        '  - [minor] src/retry.ts:3 (naming, static_confirmed)',
        '    `n` does not say what it counts. Name it `maxAttempts`.',
        '',
        ...VERIFIED_THIS_ROUND(2),
        '',
        ...NOW,
      ].join('\n'),
      reviewCommentsFromCycle: 1,
    });
  });

  it('round 2: the producer, handed the round-1 comments — digests that point at them, and Now', async () => {
    stubGit({ commits: await writeTrail(CODE_ROUND_1), worktreeRows: WORKTREE_ROWS });
    const history = await build(
      codeProducer([
        '[cycle 1][code_review_l2] [blocking] src/retry.ts:14 — The loop makes four attempts, not three. Stop at `i < max`.',
        '[cycle 1][code_review_l2] [major] test/retry.test.ts:9 — The test never asserts the delay between attempts.',
        '[cycle 1][code_review_l2] [minor] src/retry.ts:3 — `n` does not say what it counts. Name it `maxAttempts`.',
      ]),
    );
    expect(history).toEqual({
      text: [
        '## Gate history — attempt 2',
        '',
        intro('Code review'),
        '',
        '### Cycle 1 (latest — the Review Comments below are the ask, verbatim)',
        'developer: Bounded the webhook retry.',
        '  Reported: src/retry.ts, test/retry.test.ts, 1 pipeline record',
        'local_verification: pass',
        'code_review_l2: REVISE',
        '  - [blocking] src/retry.ts:14 — The loop makes four attempts, not three.',
        '  - [major] test/retry.test.ts:9 — The test never asserts the delay between attempts.',
        '  - [minor] src/retry.ts:3 — `n` does not say what it counts.',
        '',
        ...NOW,
      ].join('\n'),
      reviewCommentsFromCycle: 1,
    });
  });

  it("round 2 after the verifier's prose rejection: the reviewer sees its report in full", async () => {
    stubGit({
      commits: await writeTrail([...VERIFY_ROUND_1, ...CODE_ROUND_2_DELIVERY]),
      worktreeRows: WORKTREE_ROWS,
    });
    expect(await build(codeReviewer(2))).toEqual({
      text: [
        '## Gate history — attempt 2',
        '',
        intro('Code review'),
        '',
        '### Cycle 1 (latest)',
        'developer: Bounded the webhook retry.',
        '  Reported: src/retry.ts, test/retry.test.ts, 1 pipeline record',
        'local_verification: fail',
        '  $ npm run test (exit 1)',
        '  FAIL test/retry.test.ts > stops after three attempts',
        '    expected 3 calls, received 4',
        '',
        ...VERIFIED_THIS_ROUND(2),
        '',
        ...NOW,
      ].join('\n'),
      reviewCommentsFromCycle: 1,
    });
  });

  it("round 2 after the verifier's prose rejection: the producer sees the failing command", async () => {
    stubGit({ commits: await writeTrail(VERIFY_ROUND_1), worktreeRows: WORKTREE_ROWS });
    const history = await build(
      codeProducer([
        '[cycle 1][local_verification] $ npm run test (exit 1)\nFAIL test/retry.test.ts > stops after three attempts\n  expected 3 calls, received 4',
      ]),
    );
    expect(history).toEqual({
      text: [
        '## Gate history — attempt 2',
        '',
        intro('Code review'),
        '',
        '### Cycle 1 (latest — the Review Comments below are the ask, verbatim)',
        'developer: Bounded the webhook retry.',
        '  Reported: src/retry.ts, test/retry.test.ts, 1 pipeline record',
        'local_verification: fail',
        '  $ npm run test (exit 1)',
        '',
        ...NOW,
      ].join('\n'),
      reviewCommentsFromCycle: 1,
    });
  });
});
