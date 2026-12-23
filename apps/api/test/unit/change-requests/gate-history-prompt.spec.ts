import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
import { RetainedGateHistory } from '../../_helpers/retained-gate-history.js';
// The gate history as the prompt carries it (_plans/gate-cycle-history.md,
// Phase 3): one run per gate, built by the registered builder over committed
// step folders and composed by `userMessageSections` — the path a headless
// run, a hosted session's seed and a user session's `instructions.md` share.
// The snapshots pin the sections a model actually reads.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp worktree the test itself creates */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import type { CrHistoryInput } from '../../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import { GateHistoryBuilder } from '../../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  type ChangedFile,
  type IGitService,
  type PathCommit,
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';

const DOCS = '_rogo/change-requests/CR-1-readme';
const STEPS = `${DOCS}/steps`;
const PHASE_GATE = 'phase-1--default-phase-2';
const OPENING_DEV = 'phase-1--default-phase-1--developer';

let worktree: string;
let retained: RetainedGateHistory;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(async () => {
  retained = new RetainedGateHistory('cr-1', 'phase-row-1');
  worktree = await mkdtemp(path.join(tmpdir(), 'gate-history-prompt-'));
});

afterEach(async () => {
  retained.reset();
  resetGitService();
  await rm(worktree, { recursive: true, force: true });
});

// Every file dated by its position in the list, the way git would date a
// trail written in that order.
async function trail(files: [string, string][]): Promise<void> {
  const commits = new Map<string, PathCommit>();
  for (const [i, [rel, content]] of files.entries()) {
    retained.put(`${STEPS}/${rel}`, content, { sha: String(i), at: 100 + i });
    const abs = path.join(worktree, STEPS, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
    commits.set(`${STEPS}/${rel}`, { sha: String(i), at: 100 + i });
  }
  const rows: ChangedFile[] = [
    { path: 'README.md', op: 'M', additions: 2, deletions: 0 },
    { path: 'biome.json', op: 'M', additions: 1, deletions: 0 },
    { path: 'package.json', op: 'M', additions: 1, deletions: 1 },
  ];
  const stub: Partial<IGitService> = {
    lastCommits: () => Promise.resolve(commits),
    headSha: () => Promise.resolve('a'.repeat(40)),
    changedFiles: () => Promise.resolve(rows),
  };
  registerGitService(stub as IGitService);
}

const dev = (summary: string, files: string[]): string =>
  JSON.stringify({
    summary: [summary],
    fileChanges: files.map((filePath) => ({
      filePath,
      operation: 'modify',
      isTest: false,
      summary: ['changed'],
    })),
  });

const codeReview = (finding: string[], file = 'package.json'): string =>
  JSON.stringify({
    verdict: 'revise',
    findings: [
      {
        id: 'f1',
        file,
        line: 33,
        quote: '"pretest": "npm run lint"',
        finding,
        category: 'design_fit',
        severity: 'major',
        verification: 'static_confirmed',
      },
    ],
    summary: ['Out-of-scope edit.'],
  });

const PASSED = 'RESULT: passed\n\nverification passed\n';

async function cr1(): Promise<void> {
  await trail([
    [
      `${OPENING_DEV}/cycle-1/result.json`,
      dev('Added the README line.', ['README.md', 'package.json']),
    ],
    [
      `${PHASE_GATE}--code_review_l2/cycle-1/result.json`,
      codeReview(['The pretest hook is out of scope.', 'Drop the hunk.']),
    ],
    [`${PHASE_GATE}--local_verification/cycle-1/result.md`, PASSED],
    [
      `${PHASE_GATE}--developer/cycle-2/result.json`,
      dev('Dropped the hunk from the report.', ['README.md', 'biome.json']),
    ],
    [
      `${PHASE_GATE}--code_review_l2/cycle-2/result.json`,
      codeReview(['package.json still carries the pretest hook.', 'Revert the file.']),
    ],
    [`${PHASE_GATE}--local_verification/cycle-2/result.md`, PASSED],
  ]);
}

async function run(
  over: Pick<AgentContext, 'activityType' | 'activityRole' | 'stepKey'> &
    Partial<Pick<AgentContext, 'reviewComments' | 'stepParameters'>> & { phaseId: string | null },
): Promise<Record<string, string>> {
  const reviewComments = over.reviewComments ?? [];
  const stepParameters = over.stepParameters ?? {};
  const input: CrHistoryInput = {
    activityType: over.activityType,
    activityRole: over.activityRole,
    crDocsDirRel: DOCS,
    stepKey: over.stepKey,
    phaseId: over.phaseId,
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    changeRequestBranch: 'feature/cr-1-readme',
    worktreePath: worktree,
    stepParameters,
    reviewComments,
  };
  const history = await new GateHistoryBuilder(gateDefinitionFixture).build(input);
  const context: AgentContext = {
    correlationId: 'corr-1',
    activityType: over.activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'README',
    changeRequestSlug: 'readme',
    changeRequestBranch: 'feature/cr-1-readme',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: worktree,
    crDocsDir: path.join(worktree, DOCS),
    activityRole: over.activityRole,
    activityOutputShape: 'structured',
    structuredContract: null,
    stepKey: over.stepKey,
    priorOutputs: {},
    stepParameters,
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments,
    history: history.text,
    reviewCommentsFromCycle: history.reviewCommentsFromCycle,
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
  return Object.fromEntries(userMessageSections(context).map((s) => [s.name, s.text]));
}

const CR1_COMMENTS = [
  '[cycle 1][code_review_l2] [major] package.json:33 — The pretest hook is out of scope. Drop the hunk.',
  '[cycle 2][code_review_l2] [major] package.json:33 — package.json still carries the pretest hook. Revert the file.',
];

describe('gate history in the prompt', () => {
  it('phase gate — the round-3 developer: history of both rounds, the newest comments once, and Now', async () => {
    await cr1();
    const sections = await run({
      activityType: 'developer',
      activityRole: 'developer',
      stepKey: `${PHASE_GATE}--developer/cycle-3`,
      phaseId: 'phase-row-1',
      reviewComments: CR1_COMMENTS,
    });
    expect(sections['history']).toMatchSnapshot();
    expect(sections['review_comments']).toBe(
      `## Review Comments (address every one)\n\n${CR1_COMMENTS[1] ?? ''}`,
    );
    // Nothing reaches the prompt twice.
    expect(sections['history']).not.toContain('Revert the file.');
  });

  it('phase gate — a code reviewer in cycle 2 sees round 1 in full, and Now', async () => {
    await cr1();
    const sections = await run({
      activityType: 'code_review_l2',
      activityRole: 'reviewer',
      stepKey: `${PHASE_GATE}--code_review_l2/cycle-2`,
      phaseId: 'phase-row-1',
      stepParameters: { assuranceLevel: 2 },
    });
    expect(sections['history']).toMatchSnapshot();
    expect(sections['history']).toContain('### Now');
    expect(sections['review_comments']).toBeUndefined();
  });

  // pipeline-efficiency #10 — from cycle 1 the phase gate's reviewer opens
  // with the verification that ran before it, and Now.
  it('phase gate — a code reviewer in cycle 1 is told the verification that ran before it', async () => {
    await trail([
      [`${OPENING_DEV}/cycle-1/result.json`, dev('Added the README line.', ['README.md'])],
      [
        `${PHASE_GATE}--local_verification/cycle-1/result.md`,
        'RESULT: passed\n\n$ npm run typecheck (exit 0)\n$ npm run test (exit 0)\n',
      ],
    ]);
    const sections = await run({
      activityType: 'code_review_l1',
      activityRole: 'reviewer',
      stepKey: `${PHASE_GATE}--code_review_l1/cycle-1`,
      phaseId: 'phase-row-1',
      stepParameters: { assuranceLevel: 1 },
    });
    expect(sections['history']).toMatchSnapshot();
    expect(sections['history']).toContain('  $ npm run test (exit 0)');
    expect(sections['review_comments']).toBeUndefined();
  });

  it('design gate — a design reviewer in cycle 2, no Now', async () => {
    const verdict = JSON.stringify({
      verdict: 'revise',
      revisionId: 1,
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design#approach',
          comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
          kind: 'must_fix',
        },
      ],
    });
    await trail([
      [
        'default-cr-2--solution_architect/cycle-1/result.json',
        JSON.stringify(nullDesignPayload('minimal', ['R1'])),
      ],
      ['default-cr-3--design_review_l1/cycle-1/result.json', verdict],
      [
        'default-cr-3--solution_architect/cycle-2/result.json',
        JSON.stringify(nullDesignPayload('minimal', ['R1'])),
      ],
    ]);
    const sections = await run({
      activityType: 'design_review_l1',
      activityRole: 'reviewer',
      stepKey: 'default-cr-3--design_review_l1/cycle-2',
      phaseId: null,
      stepParameters: { assuranceLevel: 1 },
    });
    expect(sections['history']).toMatchSnapshot();
    expect(sections['history']).toContain('## Gate history — attempt 2');
    expect(sections['history']).not.toContain('### Now');
  });

  it('plan gate — the release planner in cycle 2', async () => {
    const review = JSON.stringify({
      verdict: 'revise',
      comments: [
        { id: 'c1', phaseId: 'P1', comment: ['P1 cannot be verified alone.'], kind: 'must_fix' },
      ],
    });
    await trail([
      [
        'default-cr-7--release_planner/cycle-1/result.json',
        JSON.stringify(nullReleasePlanPayload('minimal')),
      ],
      ['default-cr-8--plan_review_l1/cycle-1/result.json', review],
    ]);
    const comments = ['[cycle 1][plan_review_l1] [must_fix] P1 — P1 cannot be verified alone.'];
    const sections = await run({
      activityType: 'release_planner',
      activityRole: 'planner',
      stepKey: 'default-cr-8--release_planner/cycle-2',
      phaseId: null,
      reviewComments: comments,
    });
    expect(sections['history']).toMatchSnapshot();
    expect(sections['review_comments']).toContain(comments[0]);
  });

  it('falls back to the base reference and every comment when the trail is missing', async () => {
    registerGitService({
      lastCommits: () => Promise.resolve(new Map()),
    } as Partial<IGitService> as IGitService);
    const sections = await run({
      activityType: 'developer',
      activityRole: 'developer',
      stepKey: `${PHASE_GATE}--developer/cycle-3`,
      phaseId: 'phase-row-1',
      reviewComments: CR1_COMMENTS,
    });
    expect(sections['history']).toContain('## CR history');
    expect(sections['review_comments']).toBe(
      `## Review Comments (address every one)\n\n${CR1_COMMENTS.join('\n')}`,
    );
  });
});
