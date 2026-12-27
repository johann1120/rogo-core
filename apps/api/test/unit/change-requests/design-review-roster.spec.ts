// Who reviews a design this round (design-review-convergence 6.1): the roster every
// `design_review@1` run is shown in its brief — the reviewers the gate names at the told level
// (read from the step table, never restated), each with the scope it owns. Since
// obligation-list-review-and-scoped-revision Phase 1 the gate names one reviewer per level, and its
// scope is the obligation list. The concern lenses are retired (Phase 5): the roster names none,
// and a lens skip a past round told its runs is not read.
//
//   - L2: the level reviewer alone, its scope the obligation list, no lens's ground handed to it;
//   - a lens skip on the run's parameters is ignored;
//   - L3 with no panel: the roster reaches the message, keyed on the contract;
//   - L1: only the level reviewer, and no lens runs at all;
//   - every design reviewer's message carries it, whatever its activity type.

import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  designReviewRoster,
  renderDesignReviewBrief,
  renderDesignReviewRoster,
} from '../../../src/change-requests/core/activities/design-review/roster.js';
import { DESIGN_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/design-review/tools.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { DESIGN_LEVEL_SCOPE } from '../../../src/change-requests/core/domain/reviewer-scope.js';
import { CR_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { contractPromptBrief } from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';

beforeAll(() => {
  registerActivityContracts();
});

const LEVEL_REVIEWERS = ['design_review_l1', 'design_review_l2', 'design_review_l3'];

// The level reviewers, and the concern lenses the gate ran until Phase 1 retired them — a lens
// type still finds its gate's roster (`RETIRED_GATE_VALIDATORS`).
const DESIGN_REVIEWERS = [
  ...LEVEL_REVIEWERS,
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
];

// The design gate's reviewers per level, read off the literal table the workflow runs from.
function tableValidators(level: '1' | '2' | '3'): string[] {
  const gate = CR_STEPS.find(
    (step) =>
      step.kind === 'gate_cycle' && step.config.producer_activity_type === 'solution_architect',
  );
  if (gate?.kind !== 'gate_cycle') throw new Error('no design gate');
  const byLevel = gate.config.validators_by_level;
  if (byLevel === undefined) throw new Error('the design gate names no reviewers per level');
  if (level === '1') return [...byLevel['1']];
  if (level === '2') return [...byLevel['2']];
  return [...byLevel['3']];
}

const LENSES = ['design_review_security', 'design_review_ops', 'design_review_cost'];

const OPS_SKIPPED = {
  activityType: 'design_review_ops',
  reason: 'nothing to deploy, store or roll back differently',
};

describe('L2 — one reviewer, on the obligation list', () => {
  const run = { activityType: 'design_review_l2', stepParameters: { assuranceLevel: 2 } };
  const roster = designReviewRoster(run);
  const text = renderDesignReviewRoster(run) ?? '';

  it("runs the step table's one reviewer at L2, and no lens", () => {
    expect(roster?.level).toBe(2);
    expect(roster?.running.map((r) => r.activityType)).toEqual(tableValidators('2'));
    expect(roster?.running.map((r) => r.activityType)).toEqual(['design_review_l2']);
  });

  it('marks this run as you, its scope the obligation list', () => {
    expect(roster?.running.filter((r) => r.you).map((r) => r.activityType)).toEqual([
      'design_review_l2',
    ]);
    expect(text).toContain(
      `- \`design_review_l2\` (you) — the level reviewer; owns ${DESIGN_LEVEL_SCOPE}.`,
    );
    expect(DESIGN_LEVEL_SCOPE).toContain('the obligation list under **Obligations you attest**');
  });

  it("hands it no lens's ground", () => {
    expect(text).toMatch(/^## Reviewers this round\n/);
    expect(text).toContain('at assurance level 2');
    expect(text).toContain(
      "No other reviewer reads it this round; that reviewer's domain scope is the obligation list under **Obligations you attest**, alongside the prepared mandatory completion conditions.",
    );
    expect(text).not.toContain('Not run at this level');
    expect(text).not.toContain('lens');
    expect(text).not.toContain("that scope is the level reviewer's");
    expect(text).not.toContain('every concern below is in that reviewer');
    expect(text).not.toContain('skipped:');
  });
});

describe('a lens skip', () => {
  it('is not read: the roster names the level reviewer alone, and nothing skipped', () => {
    for (const level of [1, 2, 3] as const) {
      const run = {
        activityType: `design_review_l${String(level)}`,
        stepParameters: {
          assuranceLevel: level,
          skippedLenses: [null, 'design_review_cost', { reason: 'no type' }, OPS_SKIPPED],
        },
      };
      expect(designReviewRoster(run)?.running.map((r) => r.activityType)).toEqual([
        `design_review_l${String(level)}`,
      ]);
      const text = renderDesignReviewRoster(run) ?? '';
      expect(text).not.toContain('skipped');
      expect(text).not.toContain(OPS_SKIPPED.reason);
    }
  });
});

// A design reviewer's whole message, as the executor builds it — no panel anywhere.
function messageContext(activityType: string, stepParameters: Record<string, unknown>) {
  const context: AgentContext = {
    correlationId: 'corr-1',
    activityType,
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 5,
    changeRequestTitle: 'Retry budget',
    changeRequestSlug: 'retry-budget',
    changeRequestBranch: 'feature/cr-5-retry-budget',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-5-retry-budget',
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: DESIGN_REVIEW_CONTRACT_ID,
    stepKey: `default-cr-3--${activityType}/cycle-1`,
    priorOutputs: {},
    stepParameters,
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
  return context;
}

function briefOf(context: AgentContext): string {
  return userMessageSections(context).find((section) => section.name === 'submit_ids')?.text ?? '';
}

it('gives the combined reviewer the entire design and only the relevant observations', () => {
  const run = messageContext('detailed_design_review_l3', { assuranceLevel: 3 });
  run.structuredContract = 'detailed_design_review@1';
  run.stepKey = 'default-cr-5--detailed_design_review_l3/cycle-1';
  expect(briefOf(run)).toContain('Reviewers this round');
  run.reviewAndDoProducer = 'detailed_design';
  run.reviewHandoff = ['Check the recovery path.'];
  const message = userMessageSections(run)
    .map((part) => part.text)
    .join('\n');
  expect(message).toContain('Review the whole design');
  expect(message).toContain('Check the recovery path.');
  expect(message).not.toContain('Reviewers this round');
  expect(message).not.toContain('not the detail beyond it');
});

it.each([
  ['detailed_design', 'design', true],
  ['developer', 'code', false],
])('words a %s review by its own level, and shows independent evidence only where declared', (producer, work, evidence) => {
  const sections = userMessageSections({
    ...messageContext('code_review_l2', { assuranceLevel: 2 }),
    reviewAndDoProducer: producer,
    reviewHandoff: ['Check the recovery path.'],
    reviewExperiment: 'Observed output.',
  });
  expect(sections.find((section) => section.name === 'review_comments')?.text).toContain(
    `Verify the revised ${work} independently.`,
  );
  expect(sections.some((section) => section.name === 'review_experiment')).toBe(evidence);
});

describe('L3 without a panel', () => {
  const context = messageContext('design_review_l3', { assuranceLevel: 3 });

  it('reaches the message through the contract, with no panel in the context', () => {
    expect(context.panel).toBeUndefined();
    const brief = briefOf(context);
    expect(brief).toBe(
      renderDesignReviewRoster({
        activityType: 'design_review_l3',
        stepParameters: { assuranceLevel: 3 },
      }),
    );
    expect(brief).toContain(
      `- \`design_review_l3\` (you) — the level reviewer; owns ${DESIGN_LEVEL_SCOPE}.`,
    );
    expect(brief).not.toContain('Not run at this level');
    expect(brief).not.toContain('lens');
  });

  it('is the roster alone when there is no design to list ids from, and comes first when there is', () => {
    const run = { activityType: 'design_review_l3', stepParameters: { assuranceLevel: 3 } };
    expect(renderDesignReviewBrief({}, run)).toBe(renderDesignReviewRoster(run));
    const withDesign = renderDesignReviewBrief(
      {
        solution_architect: {
          payload: {},
          renderedDocuments: { 'design.md': '## Approach\n- It retries.' },
        },
      },
      run,
    );
    expect(withDesign?.indexOf('## Reviewers this round')).toBe(0);
    expect(withDesign).toContain('## Anchors and must-answer questions');
  });
});

describe('L1 — no lens runs', () => {
  const run = { activityType: 'design_review_l1', stepParameters: { assuranceLevel: 1 } };
  const roster = designReviewRoster(run);
  const text = renderDesignReviewRoster(run) ?? '';

  it('runs only the level reviewer the step table names at L1', () => {
    expect(roster?.running.map((r) => r.activityType)).toEqual(tableValidators('1'));
  });

  it('names no lens and hands the level reviewer none of their ground', () => {
    expect(text).not.toContain('Not run at this level');
    expect(text).not.toContain('lens');
    expect(text).toContain('by one reviewer only');
    expect(text).not.toContain('in parallel');
    for (const lens of LENSES) expect(text).not.toContain(`\`${lens}\``);
  });
});

// The level a design reviewer runs at in this spec: its own for a level reviewer, L3 for a lens.
function levelOf(type: string): number {
  if (type === 'design_review_l1') return 1;
  if (type === 'design_review_l2') return 2;
  return 3;
}

describe('every design reviewer, keyed on the contract', () => {
  it('each design review activity type gets the roster in its message', () => {
    for (const type of DESIGN_REVIEWERS) {
      const level = levelOf(type);
      const brief = briefOf(messageContext(type, { assuranceLevel: level }));
      expect(brief, type).toContain('## Reviewers this round');
    }
  });

  it('marks each level reviewer as you', () => {
    for (const type of LEVEL_REVIEWERS) {
      const brief = briefOf(messageContext(type, { assuranceLevel: levelOf(type) }));
      expect(brief, type).toContain(`- \`${type}\` (you) — the level reviewer; owns `);
    }
  });

  it('falls back to the lowest level that names the reviewer when the level was not told', () => {
    expect(
      designReviewRoster({ activityType: 'design_review_l2', stepParameters: {} })?.level,
    ).toBe(2);
    expect(
      designReviewRoster({ activityType: 'design_review_l3', stepParameters: {} })?.level,
    ).toBe(3);
  });

  it('renders no roster for an activity type no gate names', () => {
    expect(
      contractPromptBrief(
        DESIGN_REVIEW_CONTRACT_ID,
        {},
        {
          activityType: 'not_a_reviewer',
          stepParameters: { assuranceLevel: 2 },
        },
      ),
    ).toBeNull();
  });
});
