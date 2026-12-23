// The review-panels baseline, the review prompts (_plans/review-panels.md, step 1.0.1). Taken
// before any of the plan's changes — Phase 3 gives a consolidator run a lead block in the prompt
// resolver — so each later phase can tell the diffs it meant from the ones it did not: for a
// single reviewer, every prompt here must stay byte-for-byte what it is. Update a snapshot only
// on purpose, with the reason written in the phase that does it.
//
// The real `PromptResolver` over the repository's own `_docs/prompts` (the files the deploy
// installs as PROMPT_ROOT), per review activity type — the level reviewers and the final review:
// the lead blocks, the template interpolated for a fixed CR, and the appended blocks. No delivered document profile (`documents: null`), so the shared
// repository-documents section is left out: it is one fixed file whatever the reviewer.
//
// The rest of this baseline is named in review-panels-baseline.spec.ts.
//
// plans-in-rogo-work-units 1.5's intended diff: the three design reviewers' prompts gain "The
// proposed approach" paragraph — a departure from a work item's guidance with no stated reason is
// a finding — and their bytes, prompt hashes and template shas move with it.
//
// mvp-rework 07 (design split) 7.5's intended diff: the three design reviewers' prompts gain an
// Altitude section — they review the high-level design.
//
// design-review-convergence's intended diffs: the attestation section of every reviewer (7.7, the
// obligation ledger), the shared `review-threads.md` block (8.3), the ops lens reviewing against
// `check.side-effects` and L3's scope (3.3, 6.2), the retired "every must_fix needs a condition"
// lines in favour of `toHold`, and a plan review comment's `stepId` (8.2).
//
// obligation-list-review-and-scoped-revision Phase 5's intended diffs: the design concern lenses,
// their prompts and their roster runs are gone (5.1), and so is L3 code review's paragraph on the
// refuter (5.5); the design level reviewer's scope line no longer mentions a lens's ground.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import {
  activityLeadBlocks,
  activityPromptBlocks,
  activityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { CODE_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/code-review/tools.js';
import { CR_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { renderDesignReviewRoster } from '../../../src/change-requests/core/activities/design-review/roster.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { PLAN_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/plan-review/tools.js';
import type { PromptBriefRun } from '../../../src/change-requests/core/structured-contract/index.js';
import { contractPromptBrief } from '../../../src/change-requests/core/structured-contract/index.js';
import { PromptResolver } from '../../../src/change-requests/infrastructure/agents/execution/prompt-resolver.js';
import { recordedFinalReviewDefinition } from '../../_helpers/final-review-gate.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const PROMPT_ROOT = path.join(REPO_ROOT, '_docs', 'prompts');

const REVIEW_TYPES = [
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'cr_reviewer',
];

// A fixed CR as the gatherer hands it; a worktree that does not exist, so no per-CR override
// is found and the prompt root's template is the one resolved.
function contextFor(activityType: string): AgentContext {
  const worktreePath = '/nonexistent/review-panels-baseline/worktree';
  return {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'record-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 42,
    changeRequestTitle: 'Record a payment against an invoice',
    changeRequestSlug: 'record-a-payment-against-an-invoice',
    changeRequestBranch: 'feature/cr-42-record-a-payment-against-an-invoice',
    repositoryId: 'repo-1',
    repositoryName: 'ledgerly',
    worktreePath,
    crDocsDir: `${worktreePath}/_rogo/change-requests/CR-42-record-a-payment-against-an-invoice`,
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: activityTypeDefinition(activityType)?.structuredContract ?? null,
    stepKey: `default-cr-3--${activityType}/cycle-1`,
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: {
      id: 'agent-1',
      name: 'stub',
      type: 'null',
      mode: null,
      harness: 'none',
      effort: null,
      model: null,
      modelEntryId: null,
      fallbackEntryIds: [],
      maxTurns: null,
      maxBudgetUsd: null,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: null,
      contextWindow: null,
      parameters: {},
    },
  };
}

describe('the resolved prompt of each review type, for a single reviewer', () => {
  beforeAll(() => {
    // The harness's activity catalog names `_docs/prompts/<type>.md`, as the seed does.
    buildTestApp();
    registerActivityContracts();
  });
  afterAll(() => {
    resetAllPorts();
  });

  it('which template and blocks each one is made of', async () => {
    const resolver = new PromptResolver(PROMPT_ROOT);
    const made = new Map<string, unknown>();
    for (const type of REVIEW_TYPES) {
      const meta = await resolver.resolveWithMeta(type, contextFor(type));
      made.set(type, {
        source: path.relative(REPO_ROOT, meta.sourcePath),
        templateSha: meta.templateSha,
        promptHash: meta.promptHash,
        bytes: meta.text.length,
        leadBlocks: activityLeadBlocks(type),
        promptBlocks: activityPromptBlocks(type),
      });
    }
    expect(Object.fromEntries(made)).toMatchSnapshot();
  });

  for (const type of REVIEW_TYPES) {
    it(type, async () => {
      const text = await new PromptResolver(PROMPT_ROOT).resolve(type, contextFor(type));
      expect(text).not.toMatch(/\{(crNumber|crTitle|repositoryName|submitTool)\}/);
      expect(text).toMatchSnapshot();
    });
  }
});

// The reviewer roster each design reviewer's message carries (design-review-convergence 6.1),
// at a level the gate runs it at: L1 for the L1 reviewer, L2 for the L2 reviewer, L3 for the L3
// reviewer. Part of the user message, not the system prompt above, so it is pinned here beside it.
describe('the reviewer roster each design reviewer is shown', () => {
  const runs: [string, Record<string, unknown>][] = [
    ['design_review_l1', { assuranceLevel: 1 }],
    ['design_review_l2', { assuranceLevel: 2 }],
    ['design_review_l3', { assuranceLevel: 3 }],
  ];
  for (const [activityType, stepParameters] of runs) {
    it(`${activityType} at L${String(stepParameters['assuranceLevel'])}`, () => {
      expect(renderDesignReviewRoster({ activityType, stepParameters })).toMatchSnapshot();
    });
  }
});

// The reviewer roster at the other gates (design-review-convergence 8.6), through each contract's
// brief: code review at each level, with `local_verification` as a check; plan review, which runs
// one reviewer per level, alone (nothing) and on a panel; the final review, one validator (nothing).
describe('the reviewer roster each plan, code and final reviewer is shown', () => {
  beforeAll(() => {
    registerActivityContracts();
  });

  const runs: [string, string, PromptBriefRun][] = [
    [
      'code_review_l1 at L1',
      CODE_REVIEW_CONTRACT_ID,
      { activityType: 'code_review_l1', stepParameters: { assuranceLevel: 1 } },
    ],
    [
      'code_review_l2 at L2',
      CODE_REVIEW_CONTRACT_ID,
      { activityType: 'code_review_l2', stepParameters: { assuranceLevel: 2 } },
    ],
    [
      'code_review_l3 at L3',
      CODE_REVIEW_CONTRACT_ID,
      { activityType: 'code_review_l3', stepParameters: { assuranceLevel: 3 } },
    ],
    [
      'plan_review_l1 at L1, alone',
      PLAN_REVIEW_CONTRACT_ID,
      { activityType: 'plan_review_l1', stepParameters: { assuranceLevel: 1 } },
    ],
    [
      'plan_review_l2 at L2, panel member m2',
      PLAN_REVIEW_CONTRACT_ID,
      {
        activityType: 'plan_review_l2',
        stepParameters: { assuranceLevel: 2 },
        panel: { role: 'member', key: 'm2' },
      },
    ],
    [
      'cr_reviewer, alone',
      CR_REVIEW_CONTRACT_ID,
      {
        activityType: 'cr_reviewer',
        stepParameters: {},
        definition: recordedFinalReviewDefinition(),
      },
    ],
  ];
  for (const [name, contractId, run] of runs) {
    it(name, () => {
      expect(contractPromptBrief(contractId, {}, run)).toMatchSnapshot();
    });
  }
});
