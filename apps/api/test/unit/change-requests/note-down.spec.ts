// A reviewer's `note_down` (design-levels-adoption 8.1): a defect below the reviewer's level,
// carried into the brief of the level its own level's `noteDownTo` names, never a send-back.
//
// - The kind: an agent reviewer may file one; a verdict stored before the kind still parses.
// - Never a send-back: it never blocks (the adapters), is no ask (the gate history), never enters
//   a failed list, and a send-back verdict whose only comments are note_downs is refused — it is
//   an approve (refused at the gate unless a prepared mandatory completion condition independently
//   requires revision; no note_down itself can supply that reason).
// - Carried: the doer of the level `noteDownTo` names is shown each source reviewer's note_downs,
//   under "Passed down from <reviewer>"; a level nothing notes down to is shown nothing.

import {
  agentDetailedDesignReviewVerdictSchema,
  agentSubmitPlanReviewSchema,
  storedDetailedDesignReviewVerdictSchema,
  storedPlanReviewSchema,
  verdictDecision,
} from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  type DesignReviewGateContext,
  designReviewGateReason,
} from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewAsks } from '../../../src/change-requests/core/activities/design-review/history.js';
import { designReviewProtocol } from '../../../src/change-requests/core/activities/design-review/review-protocol.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  type PlanReviewGateContext,
  planReviewGateReason,
} from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { planReviewAsks } from '../../../src/change-requests/core/activities/plan-review/history.js';
import { planReviewProtocol } from '../../../src/change-requests/core/activities/plan-review/review-protocol.js';
import {
  noteDownSourcesOf,
  renderPassedDown,
} from '../../../src/change-requests/core/doer-reviewer/passed-down.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { passedDownBriefFor } from '../../../src/change-requests/core/levels/passed-down.js';
import { personFailedEntries } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { blockedReviewCompletionReasons } from '../../_helpers/completion-handoff.js';

beforeAll(() => {
  registerActivityContracts();
});

const mustFix = {
  id: 'c1',
  doc: 'design/design.md',
  sectionId: 'design#approach',
  comment: ['The approach leaves R2 unmet.'],
  kind: 'must_fix',
  obligationId: 'rule.x#1',
  toHold: 'A component satisfies R2.',
};

const noteDown = {
  id: 'c2',
  doc: 'design/design.md',
  sectionId: 'design#components',
  comment: ['The retry bound belongs in the worker, not the route.'],
  kind: 'note_down',
};

function designVerdict(verdict: string, comments: readonly Record<string, unknown>[]) {
  return { verdict, revisionId: 1, comments, conditions: [], mustAnswer: [] };
}

function planVerdict(verdict: string, comments: readonly Record<string, unknown>[]) {
  return { verdict, comments };
}

const planNote = {
  id: 'p1',
  phaseId: 'P2',
  stepId: 'S1',
  comment: ['Log the provider id on the timeout path.'],
  kind: 'note_down',
};

describe('the note_down kind', () => {
  it('an agent design reviewer may file one, on an approve', () => {
    const parsed = agentDetailedDesignReviewVerdictSchema.parse(
      designVerdict('approve', [noteDown]),
    );
    expect(parsed.comments.map((comment) => comment.kind)).toEqual(['note_down']);
    expect(verdictDecision(parsed.verdict)).toBe('approved');
  });

  it('an agent plan reviewer may file one, on an approve', () => {
    const parsed = agentSubmitPlanReviewSchema.parse(planVerdict('approve', [planNote]));
    expect(parsed.comments.map((comment) => comment.kind)).toEqual(['note_down']);
  });

  it('a verdict stored before the kind still parses, its kindless comment a must_fix', () => {
    const kindless = Object.fromEntries(Object.entries(mustFix).filter(([key]) => key !== 'kind'));
    const stored = storedDetailedDesignReviewVerdictSchema.parse(
      designVerdict('revise', [{ ...kindless, comment: 'One string, as stored then.' }]),
    );
    expect(stored.comments[0]?.kind).toBe('must_fix');
    const plan = storedPlanReviewSchema.parse(
      planVerdict('revise', [{ id: 'p1', phaseId: 'P1', comment: 'Split it.' }]),
    );
    expect(plan.comments[0]?.kind).toBe('must_fix');
  });
});

const designContext: DesignReviewGateContext = {
  revisionId: 1,
  knownSections: ['design#components', 'design#approach'],
  mustAnswerQuestionIds: [],
  adoptedQuestionIds: [],
  assuranceLevel: 3,
  documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
  attestation: { producers: [], pathExists: null },
};
const planContext: PlanReviewGateContext = {
  requirementIds: [],
  uncoveredRequirementIds: [],
  phaseIds: ['P2'],
  stepIds: ['P2.S1'],
  assuranceLevel: 3,
  documents: designContext.documents,
  attestation: designContext.attestation,
};

describe('a note_down never yields revise', () => {
  it('a note_down alone cannot send a design back, while a distinct prepared system reason may', () => {
    const design = agentDetailedDesignReviewVerdictSchema.parse(
      designVerdict('revise', [noteDown]),
    );
    expect(designReviewGateReason(design, designContext)).toContain('not a note_down');
    expect(
      designReviewGateReason(design, {
        ...designContext,
        completionReasons: blockedReviewCompletionReasons(),
      }),
    ).toBeNull();
    expect(storedDetailedDesignReviewVerdictSchema.parse(design)).toEqual(design);
  });

  it('a plan send-back needs a domain comment, with prepared system reasons supporting only revise', () => {
    for (const verdict of ['revise', 'defer', 'hold', 'kill']) {
      const parsed = agentSubmitPlanReviewSchema.parse(planVerdict(verdict, [planNote]));
      expect(planReviewGateReason(parsed, planContext)).toContain('not a note_down');
      const actual = planReviewGateReason(parsed, {
        ...planContext,
        completionReasons: blockedReviewCompletionReasons(),
      });
      if (verdict === 'revise') expect(actual).toBeNull();
      else expect(actual).toContain('not a note_down');
    }
  });

  it('a revise with a must_fix beside a note_down goes back on the must_fix alone', () => {
    const parsed = agentDetailedDesignReviewVerdictSchema.parse(
      designVerdict('revise', [mustFix, noteDown]),
    );
    const findings = designReviewProtocol.findingsOf(parsed);
    expect(findings.filter((finding) => finding.blocking).map((finding) => finding.id)).toEqual([
      'c1',
    ]);
    expect(findings.find((finding) => finding.id === 'c2')).toMatchObject({
      blocking: false,
      kind: 'note_down',
    });
  });

  it('is never blocking at the plan review either', () => {
    const parsed = agentSubmitPlanReviewSchema.parse(planVerdict('approve', [planNote]));
    expect(planReviewProtocol.findingsOf(parsed)).toEqual([
      expect.objectContaining({ id: 'p1', blocking: false, kind: 'note_down', anchor: 'P2.S1' }),
    ]);
  });

  it('is no ask: a rejection never asks the doer to fix it', () => {
    const design = agentDetailedDesignReviewVerdictSchema.parse(
      designVerdict('revise', [mustFix, noteDown]),
    );
    expect(designReviewAsks(design, { refutedIds: new Set() }).map((ask) => ask.id)).toEqual([
      'c1',
    ]);
    const plan = agentSubmitPlanReviewSchema.parse(
      planVerdict('revise', [{ ...planNote, id: 'p0', kind: 'must_fix' }, planNote]),
    );
    expect(planReviewAsks(plan, { refutedIds: new Set() }).map((ask) => ask.id)).toEqual(['p0']);
  });

  it("never enters a person's failed list", () => {
    const entries = personFailedEntries({
      validator: 'design_review_l2',
      recordId: 'rec-1',
      outputData: { structuredVerdict: designVerdict('revise', [mustFix, noteDown]) },
      byPerson: true,
    });
    expect(entries.map((entry) => (entry.source === 'person' ? entry.comment : null))).toEqual([
      'The approach leaves R2 unmet.',
    ]);
  });
});

describe('where a note_down goes: the level its noteDownTo names', () => {
  it("the architect's reviewers note down to the detailed design", () => {
    expect(noteDownSourcesOf(LEVELS, 'detailed_design')).toEqual([
      { reviewer: 'design_review_l1', level: 'architect' },
      { reviewer: 'design_review_l2', level: 'architect' },
      { reviewer: 'design_review_l3', level: 'architect' },
    ]);
  });

  it("the detailed design's and the planner's reviewers note down to the developer", () => {
    expect(noteDownSourcesOf(LEVELS, 'developer').map((source) => source.reviewer)).toEqual([
      'detailed_design_review_l1',
      'detailed_design_review_l2',
      'detailed_design_review_l3',
      'plan_review_l1',
      'plan_review_l2',
      'plan_review_l3',
    ]);
  });

  it('nothing notes down to the top level, nor to an activity that is no level’s doer', () => {
    expect(noteDownSourcesOf(LEVELS, 'solution_architect')).toEqual([]);
    expect(noteDownSourcesOf(LEVELS, 'release_planner')).toEqual([]);
    expect(noteDownSourcesOf(LEVELS, 'design_review_l2')).toEqual([]);
  });
});

// A run's upstream read by id, holding a delivery of each type given.
function upstream(types: readonly string[]) {
  return {
    levelDoers: new Set(['solution_architect', 'detailed_design', 'release_planner']),
    deliveries: new Map(types.map((type) => [type, { recordId: `${type}-1`, output: {} }])),
  };
}

// A prior-output reader over stored outputs, by activity type.
function readerOf(outputs: Readonly<Record<string, Record<string, unknown>>>) {
  const byType = new Map(Object.entries(outputs));
  return {
    latestOutput: (_crId: string, activityType: string) =>
      Promise.resolve(byType.get(activityType) ?? null),
  };
}

function storedOutput(contractId: string, payload: unknown): Record<string, unknown> {
  return { shape: 'structured', contractId, payload, decision: 'approved' };
}

describe('a note_down on approve reaches the next level’s brief', () => {
  it("the design review's note reaches the detailed design, its must_fix does not", async () => {
    const reader = readerOf({
      design_review_l2: storedOutput(
        'design_review@1',
        designVerdict('approve', [{ ...mustFix, kind: 'suggestion', outOfScope: true }, noteDown]),
      ),
    });
    const brief = await passedDownBriefFor('cr-1', 'detailed_design', reader);
    expect(brief).toContain('## Passed down from design_review_l2');
    expect(brief).toContain('`architect` level');
    expect(brief).toContain(
      '**c2** `design#components` — The retry bound belongs in the worker, not the route.',
    );
    expect(brief).not.toContain('R2 unmet');
  });

  it("the detailed design review's and the plan review's notes reach the developer", async () => {
    const reader = readerOf({
      detailed_design_review_l1: storedOutput(
        'detailed_design_review@1',
        designVerdict('approve', [{ ...noteDown, sectionId: 'detailed-design#files' }]),
      ),
      plan_review_l1: storedOutput('plan_review@1', planVerdict('approve', [planNote])),
    });
    const brief = await passedDownBriefFor('cr-1', 'developer', reader);
    expect(brief).toContain('## Passed down from detailed_design_review_l1');
    expect(brief).toContain('## Passed down from plan_review_l1');
    expect(brief).toContain('**p1** `P2.S1` — Log the provider id on the timeout path.');
    // Not the architect's reviewers': their notes went to the detailed design.
    expect(brief).not.toContain('design_review_l2');
  });

  it('at minimal, with no detailed design on record, the architect reviewers’ notes reach the planner (9.2)', async () => {
    const reader = readerOf({
      design_review_l2: storedOutput('design_review@1', designVerdict('approve', [noteDown])),
    });
    const brief = await passedDownBriefFor('cr-1', 'release_planner', reader);
    expect(brief).toContain('## Passed down from design_review_l2');
    expect(brief).toContain('The retry bound belongs in the worker, not the route.');
  });

  it('with a detailed design on record, the planner gets none of the architect reviewers’ notes', async () => {
    const reader = readerOf({
      detailed_design: { contractId: 'detailed_design@1', payload: {} },
      design_review_l2: storedOutput('design_review@1', designVerdict('approve', [noteDown])),
    });
    expect(await passedDownBriefFor('cr-1', 'release_planner', reader)).toBeNull();
  });

  // Phase 3 (3.2): told its upstream by id, the planner's parent ran exactly when its upstream
  // names it — a detailed design on record that the upstream does not name is no parent that ran.
  it('told its upstream, the planner’s parent is skipped when the upstream does not name it', async () => {
    const reader = readerOf({
      detailed_design: { contractId: 'detailed_design@1', payload: {} },
      design_review_l2: storedOutput('design_review@1', designVerdict('approve', [noteDown])),
    });
    const skipped = await passedDownBriefFor(
      'cr-1',
      'release_planner',
      reader,
      upstream(['solution_architect']),
    );
    expect(skipped).toContain('## Passed down from design_review_l2');
    expect(
      await passedDownBriefFor(
        'cr-1',
        'release_planner',
        reader,
        upstream(['solution_architect', 'detailed_design']),
      ),
    ).toBeNull();
  });

  it('a level shown no note gets no section', async () => {
    const reader = readerOf({
      design_review_l1: storedOutput('design_review@1', designVerdict('approve', [])),
    });
    expect(await passedDownBriefFor('cr-1', 'detailed_design', reader)).toBeNull();
    expect(await passedDownBriefFor('cr-1', 'solution_architect', reader)).toBeNull();
    expect(renderPassedDown([])).toBeNull();
  });

  it('an output that names no reviewer contract, or does not read, passes nothing', async () => {
    const reader = readerOf({
      design_review_l1: { shape: 'raw', rawOutput: 'approved' },
      design_review_l2: storedOutput('design_review@1', { verdict: 'nonsense' }),
      design_review_l3: storedOutput('solution_architect@1', designVerdict('approve', [noteDown])),
    });
    expect(await passedDownBriefFor('cr-1', 'detailed_design', reader)).toBeNull();
  });

  it('the brief is its own prompt section, right after the prior outputs', () => {
    const sections = userMessageSections(
      context({ priorOutputs: { solution_architect: { summary: 'design' } } }),
    );
    expect(sections.map((section) => section.name)).not.toContain('passed_down');
    const withNotes = userMessageSections(
      context({
        priorOutputs: { solution_architect: { summary: 'design' } },
        passedDown: '## Passed down from design_review_l2\n\n- **c2** — a note',
      }),
    );
    const names = withNotes.map((section) => section.name);
    expect(names).toContain('passed_down');
    expect(names.indexOf('passed_down')).toBe(names.indexOf('prior_output') + 1);
    expect(withNotes.find((section) => section.name === 'passed_down')?.text).toContain(
      'Passed down from design_review_l2',
    );
  });
});

function context(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'detailed_design',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-cr-2--detailed_design/cycle-1',
    priorOutputs: {},
    stepParameters: {},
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
    ...over,
  };
}
