// The reviewer roster at every gate with more than one validator (design-review-convergence
// 8.6, the generalisation of 6.1's design roster): who reviews this round — read from the step
// table at the told level — each with the scope it owns, the checks that run before them, "(you)"
// marked, and the run's panel seat.
//
//   - the scope lines are pinned, and every validator a default table names has one;
//   - plan review runs one reviewer per level: nothing alone, the roster for a panel seat;
//   - code review lists `local_verification` as a check, never as a reviewer;
//   - a panel member is told its seat and that a consolidator merges; the consolidator, its members;
//   - the final review runs one reviewer after one check: the roster names the check;
//   - the design gate runs one reviewer per level, its scope the obligation list — no lens, no skip;
//   - the design roster keeps its own rendering, ending with a panel seat when it has one.
//
// mvp-rework 07 (design split): the detailed design's three level reviewers gain their scope line.

import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { CODE_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/code-review/tools.js';
import { CR_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { renderDesignReviewRoster } from '../../../src/change-requests/core/activities/design-review/roster.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullPlanReviewPayload } from '../../../src/change-requests/core/activities/plan-review/null-payload.js';
import { PLAN_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/plan-review/tools.js';
import type {
  PanelMemberDelivery,
  PanelRunContext,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  CHECK_SCOPE,
  DESIGN_LEVEL_SCOPE,
  REVIEWER_SCOPE,
} from '../../../src/change-requests/core/domain/reviewer-scope.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  renderReviewRoster,
  reviewRoster,
} from '../../../src/change-requests/core/review-protocol/roster.js';
import type { PromptBriefRun } from '../../../src/change-requests/core/structured-contract/index.js';
import { contractPromptBrief } from '../../../src/change-requests/core/structured-contract/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { recordedFinalReviewDefinition } from '../../_helpers/final-review-gate.js';
import { gateDefinitionFixture } from '../../_helpers/gate-definition-fixture.js';
import { registerReviewsAsNonReviews } from '../../_helpers/reviews-as-non-reviews.js';

beforeAll(() => {
  registerActivityContracts();
});

describe('recorded reviewer roster', () => {
  it('uses the exact renamed gate and keeps only its recorded retired reviewers', async () => {
    const definition = await gateDefinitionFixture();
    const gate = definition.cr.steps.find((step) => step.id === 'default-cr-3');
    if (gate?.kind !== 'gate_cycle') throw new Error('missing design gate');
    gate.id = 'recorded-review';
    gate.config.validatorsByLevel = {
      1: ['design_review_security'],
      2: ['design_review_ops', 'design_review_security'],
      3: ['design_review_ops'],
    };
    const run = {
      activityType: 'design_review_ops',
      stepKey: 'recorded-review--design_review_ops/cycle-2',
      stepParameters: { assuranceLevel: 2 },
      definition,
    };
    expect(reviewRoster(run)?.reviewers.map((reviewer) => reviewer.activityType)).toEqual([
      'design_review_ops',
      'design_review_security',
    ]);
    const context = messageContext('design_review_ops', 'design_review@1', run.stepParameters);
    const brief = briefOf({ ...context, stepKey: run.stepKey, definition });
    expect(brief).toContain('`design_review_ops` (you)');
    expect(brief).toContain('`design_review_security`');
    expect(brief).not.toContain('`design_review_l2`');
    expect(brief).not.toContain('`design_review_cost`');
    expect(reviewRoster({ ...run, definition: null })).toBeNull();
    expect(reviewRoster({ ...run, stepKey: 'default-cr-3--design_review_ops/cycle-2' })).toBeNull();
  });
});

// Every validator the default tables name, at any level.
function tableValidators(): string[] {
  const out = new Set<string>();
  for (const step of [...CR_STEPS, ...PHASE_STEPS]) {
    if (step.kind !== 'gate_cycle') continue;
    const byLevel = step.config.validators_by_level;
    const lists =
      byLevel === undefined
        ? [step.config.validator_activity_types ?? []]
        : [byLevel['1'], byLevel['2'], byLevel['3']];
    for (const list of lists) for (const type of list) out.add(type);
  }
  return [...out];
}

describe('the scope lines', () => {
  it('give every validator a default table names a line — a reviewer scope or a check', () => {
    for (const type of tableValidators()) {
      expect(REVIEWER_SCOPE.has(type) || CHECK_SCOPE.has(type), type).toBe(true);
      expect(REVIEWER_SCOPE.has(type) && CHECK_SCOPE.has(type), type).toBe(false);
    }
  });

  it('give no retired lens a line, and one line for every design level reviewer', () => {
    for (const type of ['design_review_cost', 'design_review_security', 'design_review_ops']) {
      expect(REVIEWER_SCOPE.has(type), type).toBe(false);
    }
    for (const type of ['design_review_l1', 'design_review_l2', 'design_review_l3']) {
      expect(REVIEWER_SCOPE.get(type)).toBe(DESIGN_LEVEL_SCOPE);
    }
  });

  it('are pinned: an edit changes what every reviewer is told is someone else’s ground', () => {
    expect(Object.fromEntries(REVIEWER_SCOPE)).toMatchSnapshot();
    expect(Object.fromEntries(CHECK_SCOPE)).toMatchSnapshot();
  });
});

describe('plan review — one reviewer per level', () => {
  for (const level of [1, 2] as const) {
    const activityType = `plan_review_l${String(level)}`;

    it(`L${String(level)} alone: nothing, through the contract too`, () => {
      const run = { activityType, stepParameters: { assuranceLevel: level } };
      expect(reviewRoster(run)?.reviewers.map((r) => r.activityType)).toEqual([activityType]);
      expect(renderReviewRoster(run, 'This plan')).toBeNull();
      expect(contractPromptBrief(PLAN_REVIEW_CONTRACT_ID, {}, run)).toBeNull();
    });

    it(`L${String(level)} on a panel: the roster, the reviewer as you, and the seat`, () => {
      const run: PromptBriefRun = {
        activityType,
        stepParameters: { assuranceLevel: level },
        panel: { role: 'member', key: 'm2' },
      };
      const text = contractPromptBrief(PLAN_REVIEW_CONTRACT_ID, {}, run) ?? '';
      expect(text).toMatch(/^## Reviewers this round\n/);
      expect(text).toContain(`This plan is reviewed at assurance level ${String(level)}`);
      expect(text).toContain(
        `- \`${activityType}\` (you) — owns ${REVIEWER_SCOPE.get(activityType) ?? '?'}.`,
      );
      expect(text).toContain(
        `**Panel:** you are one of the panel members on \`${activityType}\` (seat \`m2\`).`,
      );
      expect(text).toContain('a consolidator merges');
      expect(text).not.toContain('**Checks:**');
    });
  }
});

describe('code review — a reviewer and a check', () => {
  const run = { activityType: 'code_review_l2', stepParameters: { assuranceLevel: 2 } };
  const roster = reviewRoster(run);
  // Read once the contracts are registered (`beforeAll`), not at collection.
  const brief = (): string => contractPromptBrief(CODE_REVIEW_CONTRACT_ID, {}, run) ?? '';

  it('lists local verification as a check, never as a running reviewer', () => {
    expect(roster?.reviewers.map((r) => r.activityType)).toEqual(['code_review_l2']);
    expect(roster?.checks.map((c) => c.activityType)).toEqual(['local_verification']);
    const running = brief().split('**Checks:**')[0] ?? '';
    expect(running).not.toContain('local_verification');
    expect(brief()).toContain(
      `- checks: local verification (\`local_verification\`) — ${CHECK_SCOPE.get('local_verification')?.scope ?? '?'}.`,
    );
    expect(brief()).toContain('They run before any reviewer starts');
  });

  it('marks the reviewer as you, with its scope, and says nobody else reads the code', () => {
    expect(brief()).toContain(
      `- \`code_review_l2\` (you) — owns ${REVIEWER_SCOPE.get('code_review_l2') ?? '?'}.`,
    );
    expect(brief()).toContain(
      "This phase's code is reviewed at assurance level 2 by one reviewer only",
    );
    expect(brief()).not.toContain('**Panel:**');
  });

  it('reaches the reviewer’s message as its submit_ids section', () => {
    expect(
      briefOf(messageContext('code_review_l2', CODE_REVIEW_CONTRACT_ID, { assuranceLevel: 2 })),
    ).toBe(brief());
  });
});

describe('a panel seat, from the agent context', () => {
  it('a member is told it is one of the panel members, its seat, and that a consolidator merges', () => {
    const brief = briefOf(
      messageContext(
        'code_review_l3',
        CODE_REVIEW_CONTRACT_ID,
        { assuranceLevel: 3 },
        { role: 'member', key: 'm1' },
      ),
    );
    expect(brief).toContain('by one reviewer, listed under **Running**, sitting as a panel');
    expect(brief).toContain(
      "**Panel:** you are one of the panel members on `code_review_l3` (seat `m1`). Each member reviews on its own, with the same scope; a consolidator merges the members' verdicts into the one verdict the gate reads.",
    );
    expect(brief).toContain('- checks: local verification');
  });

  // No review contract declares a consolidate mode since 5.2: the seat is pinned on the review
  // type as the panel type it was (`registerReviewsAsNonReviews`).
  it('the consolidator is told how many members it merges, by key', () => {
    registerReviewsAsNonReviews();
    onTestFinished(() => {
      resetStructuredContracts();
      registerActivityContracts();
    });
    const brief = briefOf(
      messageContext(
        'plan_review_l1',
        PLAN_REVIEW_CONTRACT_ID,
        { assuranceLevel: 1 },
        { role: 'consolidator', members: [delivery('m1'), delivery('m2'), delivery('m3')] },
      ),
    );
    expect(brief).toContain(
      '**Panel:** you are the consolidator on `plan_review_l1`: you merge the verdicts of 3 panel members (`m1`, `m2`, `m3`) into the one verdict the gate reads.',
    );
  });

  it('a single run is told no seat', () => {
    expect(
      briefOf(messageContext('plan_review_l1', PLAN_REVIEW_CONTRACT_ID, { assuranceLevel: 1 })),
    ).toBe('');
  });
});

// final-review-sends-fixes-to-developer 3.1: the final review checks the developer's fix with
// `local_verification` before `cr_reviewer` reads it, so its roster names that check. Read on
// the definition a change request that runs the final review froze.
describe('final review — one reviewer and a check', () => {
  it('lists cr_reviewer alone as the reviewer, and local verification as the check before it', () => {
    const run = {
      activityType: 'cr_reviewer',
      stepParameters: {},
      definition: recordedFinalReviewDefinition(),
    };
    const roster = reviewRoster(run);
    expect(roster?.reviewers.map((r) => r.activityType)).toEqual(['cr_reviewer']);
    expect(roster?.checks.map((c) => c.activityType)).toEqual(['local_verification']);
    const text = renderReviewRoster(run, 'This change') ?? '';
    expect(text).toContain('This change is reviewed by one reviewer only');
    expect(text).toContain('- checks: local verification (`local_verification`)');
    expect(contractPromptBrief(CR_REVIEW_CONTRACT_ID, {}, run)).toBe(text);
  });
});

describe('the design gate — one reviewer per level, on the obligation list', () => {
  const run = {
    activityType: 'design_review_l3',
    stepParameters: {
      assuranceLevel: 3,
      skippedLenses: [{ activityType: 'design_review_cost', reason: 'nothing metered' }],
    },
  };

  it('runs the level reviewer alone, owning the obligation list, and lists no lens or skip', () => {
    const roster = reviewRoster(run);
    expect(roster?.reviewers.map((r) => r.activityType)).toEqual(['design_review_l3']);
    expect(roster?.reviewers[0]?.scope).toBe(DESIGN_LEVEL_SCOPE);
    expect(roster?.checks).toEqual([]);
    expect(renderReviewRoster(run, 'This design')).toBeNull();
  });
});

describe('the design roster', () => {
  it('is unchanged for a single run, and ends with the seat on a panel', () => {
    const run = { activityType: 'design_review_l2', stepParameters: { assuranceLevel: 2 } };
    const single = renderDesignReviewRoster(run) ?? '';
    const member = renderDesignReviewRoster({ ...run, panel: { role: 'member', key: 'm2' } }) ?? '';
    expect(single).not.toContain('**Panel:**');
    expect(member).toBe(
      `${single}\n\n**Panel:** you are one of the panel members on \`design_review_l2\` (seat \`m2\`). Each member reviews on its own, with the same scope; a consolidator merges the members' verdicts into the one verdict the gate reads.`,
    );
  });
});

// A reviewer's whole message, as the executor builds it.
function messageContext(
  activityType: string,
  structuredContract: string,
  stepParameters: Record<string, unknown>,
  panel?: PanelRunContext,
): AgentContext {
  return {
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
    structuredContract,
    stepKey: `default-phase-2--${activityType}/cycle-1`,
    priorOutputs: {},
    stepParameters,
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    ...(panel !== undefined && { panel }),
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
  };
}

// A member's delivery as the consolidator's context carries it: an approving plan review.
function delivery(key: string): PanelMemberDelivery {
  return {
    key,
    agentId: `agent-${key}`,
    agentName: key,
    family: null,
    ranOnFamily: null,
    recordId: `rec-${key}`,
    stepKey: `step~${key}`,
    outputData: { structuredVerdict: nullPlanReviewPayload('minimal') },
  };
}

function briefOf(context: AgentContext): string {
  return userMessageSections(context).find((section) => section.name === 'submit_ids')?.text ?? '';
}
