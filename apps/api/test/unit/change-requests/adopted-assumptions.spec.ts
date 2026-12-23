// One owner per requester question (pipeline-efficiency #13).
//
// CR-3's design triage asked the requester three non-blocking questions, each
// with the assumption the design proceeds on (`fr1`..`fr3`). Every one became a
// must-answer question for every design reviewer: four reviewers answered all
// three (12 answers, 12 decision files), two were refused for skipping them,
// and the release planner carried them into a closeout phase.
//
// Now Rogo adopts the stated assumption once, when the triage is accepted, and
// every reader takes the record from the triage output:
//
// - the design lists it under its Assumptions section;
// - the design review shows it as answered and no longer asks it;
// - the final review and the pull request list it for the requester.
//
// Fixtures are CR-3's own stored records.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { readDoerDelivery, submitDesignSchema, submitDesignTriageSchema } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import { renderCrReviewDocs } from '../../../src/change-requests/core/activities/cr-reviewer/renderers.js';
import { CR_REVIEW_CONTRACT_ID } from '../../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { normaliseDesignReviewVerdict } from '../../../src/change-requests/core/activities/design-review/normalise.js';
import {
  designReviewTargets,
  renderDesignReviewTargets,
} from '../../../src/change-requests/core/activities/design-review/targets.js';
import { designTriageContract } from '../../../src/change-requests/core/activities/design-triage/contract.js';
import type { DesignTriageGateContext } from '../../../src/change-requests/core/activities/design-triage/gate.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { DesignGateContext } from '../../../src/change-requests/core/activities/solution-design/gate.js';
import { redlineDocuments } from '../../../src/change-requests/core/design-review/redline.js';
import {
  namesAdoptedQuestion,
  selectMustAnswer,
} from '../../../src/change-requests/core/design-review/review-state.js';
import type { AdoptedAssumption } from '../../../src/change-requests/core/domain/adopted-assumptions.js';
import {
  ADOPTED_ASSUMPTIONS_KEY,
  adoptedAssumptionsOf,
  adoptRequesterQuestions,
  withAdoptedAssumptions,
} from '../../../src/change-requests/core/domain/adopted-assumptions.js';
import {
  getArtifactPersister,
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { renderReviewRoster } from '../../../src/change-requests/core/review-protocol/roster.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { gateSubmit } from '../../../src/change-requests/core/structured-contract/index.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { recordedFinalReviewDefinition } from '../../_helpers/final-review-gate.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');

function fixture(name: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as Record<string, unknown>;
}

// CR-3's stored design triage output (recorded before #13, so it carries no
// `adoptedAssumptions`) and its stored design.
const CR3_TRIAGE_OUTPUT = fixture('prior-outputs/cr-3/design_triage.json');
const CR3_DESIGN_OUTPUT = fixture('prior-outputs/cr-3/solution_architect.json');
const CR3_TRIAGE_PAYLOAD = submitDesignTriageSchema.parse(
  fixture('triage/cr-3-design-triage.json'),
);

const CR3_ADOPTED: AdoptedAssumption[] = [
  {
    questionId: 'fr1',
    question:
      'Confirm the 201 body from POST /api/invoices/:id/payments is the full invoice read shape — stored fields, computed total and balance, embedded client — so the detail page can update in place.',
    assumption:
      'Design proceeds on the full GET /api/invoices/:id shape, computed fields included, with the embedded client.',
    raisedBy: 'design_triage',
  },
  {
    questionId: 'fr2',
    question:
      'What shape should the API accept for paidAt — a date (YYYY-MM-DD) as the form sends, a full ISO timestamp, or both?',
    assumption:
      'Both date and timestamp are accepted and stored as an ISO string, like issuedAt/dueAt; an invalid value is a 400.',
    raisedBy: 'design_triage',
  },
  {
    questionId: 'fr3',
    question:
      "Is R4's list of four test cases a minimum — is the 401-without-token case that rule.auth-on-every-route requires for every new route in scope?",
    assumption:
      'R4 is a minimum list; the 401-without-token case is included in the named test set.',
    raisedBy: 'design_triage',
  },
];

// CR-3's triage as it is recorded now: the same output, with the list its
// `toOutput` writes.
const CR3_TRIAGE_RECORDED = { ...CR3_TRIAGE_OUTPUT, [ADOPTED_ASSUMPTIONS_KEY]: CR3_ADOPTED };

// What the final reviewer's run is told beside its prior outputs.
const FINAL_REVIEW_RUN = {
  activityType: 'cr_reviewer',
  stepParameters: {},
  definition: recordedFinalReviewDefinition(),
};

const CR3_PRIOR_OUTPUTS = {
  design_triage: CR3_TRIAGE_RECORDED,
  solution_architect: CR3_DESIGN_OUTPUT,
};

beforeAll(() => {
  registerActivityContracts();
});

// A requester question as the triage schema stores it.
function requesterQuestion(over: Record<string, unknown>): Record<string, unknown> {
  return { id: 'fr9', question: 'Which currency?', blocking: false, ...over };
}

function triageWith(forRequester: Record<string, unknown>[]): Record<string, unknown> {
  return { depth: 'full', payload: { questions: { forDesign: [], forRequester } } };
}

// An area of CR-3's code map: none declares a class.
function area(id: string): CompiledArea {
  return {
    dir: id,
    areas: [id],
    area: id,
    coversSubfolders: true,
    name: id,
    purpose: 'fixture',
    features: [],
    sensitivity: 'normal',
    rigor: null,
    maturity: null,
    contractSurface: false,
    risk: null,
    parent: null,
    crossCutting: false,
    depth: 0,
    sourceFile: `${id}/_rogo/policy.yaml`,
  };
}

function mustAnswerIds(
  designPayload: Record<string, unknown>,
  triageOutput: Record<string, unknown> | null,
): string[] {
  return selectMustAnswer({ designPayload, triageOutput, answers: [], answeredAt: null }).map(
    (question) => question.id,
  );
}

// The architect's gate-context input, behind the given triage record.
function architectInput(triage: Record<string, unknown>): GateContextInput {
  return {
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-x',
    changeRequestId: 'cr-3',
    activityRecordId: 'record-1',
    phaseId: null,
    planPhaseId: null,
    persister: getArtifactPersister(),
    priorOutputs: { design_triage: triage },
    stepParameters: { cycle: 1 },
  };
}

// ── 13a: the rule and the record ────────────────────────────────────────────

describe('the rule — a non-blocking requester question with an assumption is adopted', () => {
  it("adopts CR-3's three questions, with the assumption the triage stated for each", () => {
    expect(adoptRequesterQuestions(CR3_TRIAGE_PAYLOAD.questions.forRequester)).toEqual(CR3_ADOPTED);
  });

  it('never adopts a blocking question, nor one that states no assumption', () => {
    expect(
      adoptRequesterQuestions([
        requesterQuestion({ id: 'b1', blocking: true, assumptionIfUnanswered: 'EUR.' }),
        requesterQuestion({ id: 'n1' }),
        requesterQuestion({ id: 'n2', assumptionIfUnanswered: '   ' }),
        requesterQuestion({ id: 'a1', assumptionIfUnanswered: 'EUR only.' }),
      ]),
    ).toEqual([
      {
        questionId: 'a1',
        question: 'Which currency?',
        assumption: 'EUR only.',
        raisedBy: 'design_triage',
      },
    ]);
  });
});

describe('the record — written once, by the design triage', () => {
  // CR-3's world, as far as `toOutput` reads it: classified areas, none
  // declaring a class.
  const areaIndex: CompiledAreaIndex = {
    format: 'folders',
    areas: ['getting-paid', 'dashboard', 'invoicing', 'amounts'].map((id) => area(id)),
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
  const triageCtx: DesignTriageGateContext = {
    areaIndex,
    assessmentAreas: [{ area: 'getting-paid', role: 'primary' }],
    requirementIds: ['R1', 'R2', 'R3', 'R4', 'R5'],
    acceptedDecisionIds: [],
    knownAnalysisKinds: ['threat_model', 'failure_modes', 'capacity'],
    assuranceLevelPin: null,
    documentProfile: {
      schemaVersion: 1,
      profileDigest: 'e3b0c44298fc1c14',
      warnings: [],
      entries: [],
    },
  };

  it("hoists CR-3's adopted assumptions beside the payload", () => {
    const output = designTriageContract.toOutput(CR3_TRIAGE_PAYLOAD, triageCtx);
    expect(output['adoptedAssumptions']).toEqual(CR3_ADOPTED);
  });

  it('records an empty list when every requester question blocks', () => {
    const payload = {
      ...CR3_TRIAGE_PAYLOAD,
      questions: {
        forDesign: [],
        forRequester: [{ id: 'fr1', question: 'Which currency?', blocking: true }],
      },
    };
    expect(designTriageContract.toOutput(payload, triageCtx)['adoptedAssumptions']).toEqual([]);
  });

  it('is read from the record, and a triage recorded before it gets the same rule', () => {
    expect(adoptedAssumptionsOf(CR3_TRIAGE_RECORDED)).toEqual(CR3_ADOPTED);
    // CR-3 itself predates the record.
    expect(CR3_TRIAGE_OUTPUT['adoptedAssumptions']).toBeUndefined();
    expect(adoptedAssumptionsOf(CR3_TRIAGE_OUTPUT)).toEqual(CR3_ADOPTED);
    // The record wins over the payload when both are there.
    expect(adoptedAssumptionsOf({ ...CR3_TRIAGE_OUTPUT, [ADOPTED_ASSUMPTIONS_KEY]: [] })).toEqual(
      [],
    );
    expect(adoptedAssumptionsOf(null)).toEqual([]);
    expect(adoptedAssumptionsOf({})).toEqual([]);
  });
});

// ── 13a: no longer a reviewer's must-answer ─────────────────────────────────

describe('selectMustAnswer', () => {
  it("leaves out CR-3's adopted questions: the design's own questions take the slots", () => {
    const design = CR3_DESIGN_OUTPUT['payload'] as Record<string, unknown>;
    // Before #13 these three were `tq-fr1`, `tq-fr2`, `tq-fr3`.
    expect(mustAnswerIds(design, CR3_TRIAGE_RECORDED)).toEqual(['dq-1', 'dq-2', 'dq-3']);
    expect(mustAnswerIds(design, CR3_TRIAGE_OUTPUT)).toEqual(['dq-1', 'dq-2', 'dq-3']);
  });

  it('keeps a blocking requester question and the design’s own questions, in their order', () => {
    const design = {
      openQuestions: [
        { question: 'Is the floor zero?', owner: 'requester', blocking: true },
        { question: 'Which log level?', owner: 'design', blocking: false },
      ],
    };
    const triage = triageWith([
      requesterQuestion({ id: 'fr1', assumptionIfUnanswered: 'USD only.' }),
      requesterQuestion({ id: 'fr2', blocking: true, question: 'Who may override the floor?' }),
    ]);
    expect(mustAnswerIds(design, triage)).toEqual(['dq-1', 'tq-fr2', 'dq-2']);
  });

  it('keeps a non-blocking question that states no assumption — nothing was adopted for it', () => {
    const triage = triageWith([requesterQuestion({ id: 'fr1' })]);
    expect(mustAnswerIds({}, triage)).toEqual(['tq-fr1']);
  });
});

// ── 13a: the design review sees them as answered ────────────────────────────

describe('the design review', () => {
  const targets = designReviewTargets(CR3_PRIOR_OUTPUTS);

  function gateCtx(): DesignReviewGateContext {
    return {
      revisionId: 1,
      knownSections: targets.sections.map((section) => section.id),
      mustAnswerQuestionIds: targets.mustAnswer.map((question) => question.id),
      adoptedQuestionIds: targets.adopted.map((entry) => entry.questionId),
      assuranceLevel: 1,
      documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
      attestation: { producers: [], pathExists: null },
    };
  }

  it('derives the adopted list beside the must-answer list, from the same prior outputs', () => {
    expect(targets.adopted).toEqual(CR3_ADOPTED);
    expect(targets.mustAnswer.map((question) => question.id)).toEqual(['dq-1', 'dq-2', 'dq-3']);
  });

  it('shows them as answered in the brief, never as must-answer, with the anchor to object on', () => {
    const brief = renderDesignReviewTargets(CR3_PRIOR_OUTPUTS) ?? '';
    expect(brief).toContain('**Requester questions Rogo answered.**');
    expect(brief).toContain('leave them out of `mustAnswer`');
    expect(brief).toContain('in a comment on `design#assumptions`, where the design lists them');
    expect(brief).toContain(`- \`fr2\` ${CR3_ADOPTED[1]?.question ?? ''}`);
    expect(brief).toContain(`  - adopted: ${CR3_ADOPTED[1]?.assumption ?? ''}`);
    expect(brief).not.toContain('tq-fr');
    // The must-answer list is the design's own three.
    expect(brief).toMatch(/- `dq-1` — Is a payment against an invoice/);
  });

  it('says nothing about adopted questions when there are none', () => {
    const brief =
      renderDesignReviewTargets({
        solution_architect: CR3_DESIGN_OUTPUT,
        design_triage: { ...CR3_TRIAGE_OUTPUT, [ADOPTED_ASSUMPTIONS_KEY]: [] },
      }) ?? '';
    expect(brief).toContain('## Anchors and must-answer questions');
    expect(brief).not.toContain('Rogo answered');
  });

  it('drops an answer to an adopted question, however it names it, and keeps the rest', () => {
    const out = normaliseDesignReviewVerdict(
      {
        mustAnswer: [
          { questionId: 'tq-fr1', answer: ['The full read shape.'] },
          { questionId: 'fr2', answer: ['Both.'] },
          { questionId: 'TQ-FR3', answer: ['A minimum.'] },
          { questionId: 'dq-1', answer: ['A 400.'] },
          { questionId: 'oq-made-up', answer: ['?'] },
        ],
      },
      gateCtx(),
    );
    expect(out['mustAnswer']).toEqual([
      { questionId: 'dq-1', answer: ['A 400.'] },
      // Not ours to judge: the gate refuses it with the valid ids.
      { questionId: 'oq-made-up', answer: ['?'] },
    ]);
  });

  it('matches an adopted id exactly, with or without its old stamp', () => {
    expect(namesAdoptedQuestion('fr1', ['fr1'])).toBe(true);
    expect(namesAdoptedQuestion(' TQ-fr1 ', ['fr1'])).toBe(true);
    expect(namesAdoptedQuestion('dq-fr1', ['fr1'])).toBe(false);
    expect(namesAdoptedQuestion('fr', ['fr1'])).toBe(false);
  });

  describe('through the submit gate', () => {
    const toolCtx: SessionToolContext = {
      callId: 'call-1',
      emitEvent: (): void => {
        // A submit emits nothing; the gate is what is under test.
      },
      awaitOwnerAnswer: () => Promise.reject(new Error('headless')),
    };

    function submit(sent: Record<string, unknown>): Promise<unknown> {
      const tool = gateSubmit(
        {
          name: 'submit_design_review',
          description: '',
          inputSchema: {},
          handler: (input) => Promise.resolve(input),
        },
        designReviewContract,
        gateCtx(),
        () => Promise.resolve(),
      );
      return tool.handler(sent, toolCtx);
    }

    it('approves on the design’s own questions alone — skipping fr1..fr3 is no refusal', async () => {
      const stored = (await submit({
        verdict: 'approve',
        revisionId: 1,
        mustAnswer: [
          { questionId: 'dq-1', answer: ['A 400.'] },
          { questionId: 'dq-2', answer: ['Keep them.'] },
          { questionId: 'dq-3', answer: ['Not outstanding.'] },
        ],
      })) as Record<string, unknown>;
      expect(stored['verdict']).toBe('approve');
    });

    it('stores a CR-3-style verdict that answered them anyway without those answers', async () => {
      const stored = (await submit({
        verdict: 'approve',
        revisionId: 1,
        mustAnswer: [
          { questionId: 'tq-fr1', answer: ['The full read shape.'] },
          { questionId: 'tq-fr2', answer: ['Both.'] },
          { questionId: 'tq-fr3', answer: ['A minimum.'] },
          { questionId: 'dq-1', answer: ['A 400.'] },
          { questionId: 'dq-2', answer: ['Keep them.'] },
          { questionId: 'dq-3', answer: ['Not outstanding.'] },
        ],
      })) as Record<string, unknown>;
      // Only these become decision files on approval.
      expect(stored['mustAnswer']).toEqual([
        { questionId: 'dq-1', answer: ['A 400.'] },
        { questionId: 'dq-2', answer: ['Keep them.'] },
        { questionId: 'dq-3', answer: ['Not outstanding.'] },
      ]);
    });
  });
});

// ── 13a: the design lists them ──────────────────────────────────────────────

describe('the design lists them under its Assumptions', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
    registerCoChangeIndex(new FakeCoChangeIndex());
    const store = createInMemoryStore();
    store.activityRecords.set('record-1', {
      id: 'record-1',
      changeRequestId: 'cr-3',
      phaseId: null,
      activityType: 'solution_architect',
      agentId: null,
      status: 'running',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    registerArtifactPersister(new FakeArtifactPersister(store));
  });

  afterEach(() => {
    resetArtifactPersister();
    resetCoChangeIndex();
    resetDecisionMemory();
  });

  const payload = submitDesignSchema.parse(CR3_DESIGN_OUTPUT['payload']);
  const renderCtx = {
    crNumber: 3,
    crSlug: 'record-payments',
    crTitle: 'Record payments',
    degraded: false,
    today: '2026-09-25',
  };

  function assumptionsSection(gateCtx: DesignGateContext): string {
    const rendered = readDoerDelivery(solutionDesignContract.toOutput(payload, gateCtx)).delivered[
      'renderedDocuments'
    ] as Record<string, string>;
    const section = redlineDocuments(rendered, null).find((s) => s.id === 'design#assumptions');
    expect(section).toBeDefined();
    const design = rendered['design.md'] ?? '';
    return design.slice(design.indexOf('## Assumptions'));
  }

  it('reads them off the triage record into the gate context', async () => {
    const gateCtx = await solutionDesignContract.buildGateContext(
      architectInput(CR3_TRIAGE_RECORDED),
    );
    expect(gateCtx.presentation.adoptedAssumptions).toEqual(CR3_ADOPTED);
  });

  it("renders them after the design's own, in the section a reviewer anchors to", async () => {
    const gateCtx = await solutionDesignContract.buildGateContext(
      architectInput(CR3_TRIAGE_RECORDED),
    );
    const section = assumptionsSection(gateCtx);
    // The architect's own first — CR-3's restated fr1 as its own assumption.
    expect(section.indexOf('- The 201 body is the full GET')).toBeGreaterThan(0);
    expect(section.indexOf('**Adopted by Rogo.**')).toBeGreaterThan(
      section.indexOf('- The 201 body is the full GET'),
    );
    for (const entry of CR3_ADOPTED) {
      expect(section).toContain(`- \`${entry.questionId}\` ${entry.question}`);
      expect(section).toContain(`  - adopted: ${entry.assumption}`);
    }
    // The written documents say the same as the stored redline.
    const designDoc = solutionDesignContract
      .render(payload, renderCtx, gateCtx)
      .find((doc) => doc.relativePath.endsWith('/design/design.md'));
    expect(designDoc?.content).toContain('  - adopted: R4 is a minimum list;');
  });

  it('adds nothing when the triage adopted nothing', async () => {
    const gateCtx = await solutionDesignContract.buildGateContext(
      architectInput({ ...CR3_TRIAGE_OUTPUT, [ADOPTED_ASSUMPTIONS_KEY]: [] }),
    );
    expect(assumptionsSection(gateCtx)).not.toContain('Adopted by Rogo');
  });
});

// ── 13b: the final review ───────────────────────────────────────────────────

describe('the final review lists them for the requester', () => {
  it('reads the triage record, and shows the reviewer none of it as JSON', () => {
    expect(activityTypeDefinition('cr_reviewer')?.contextRequirements).toContainEqual({
      kind: 'prior_output',
      activity_type: 'design_triage',
      required: false,
    });
    expect(activityTypeDefinition('cr_reviewer')?.priorOutputPrompt?.['design_triage']).toEqual({
      payload: [],
      hoisted: [],
    });
  });

  it('briefs the reviewer to check the change holds to each', () => {
    const brief =
      crReviewContract.promptBrief?.({ design_triage: CR3_TRIAGE_RECORDED }, FINAL_REVIEW_RUN) ??
      '';
    expect(brief).toContain('## Assumptions Rogo adopted');
    expect(brief).toContain('code that contradicts one is an issue');
    for (const entry of CR3_ADOPTED) expect(brief).toContain(`  - adopted: ${entry.assumption}`);
    // With none adopted, the brief is the roster alone: the final review names its check
    // (final-review-sends-fixes-to-developer 3.1).
    const rosterOnly = renderReviewRoster(FINAL_REVIEW_RUN, 'This change');
    expect(rosterOnly).toContain('## Reviewers this round');
    expect(brief.startsWith(rosterOnly ?? '')).toBe(true);
    expect(crReviewContract.promptBrief?.({}, FINAL_REVIEW_RUN)).toBe(rosterOnly);
    expect(
      crReviewContract.promptBrief?.(
        { design_triage: { ...CR3_TRIAGE_RECORDED, [ADOPTED_ASSUMPTIONS_KEY]: [] } },
        FINAL_REVIEW_RUN,
      ),
    ).toBe(rosterOnly);
  });

  it("reaches the final reviewer's message as its own section, not as triage JSON", () => {
    const sections = userMessageSections(
      finalReviewContext({ design_triage: CR3_TRIAGE_RECORDED }),
    );
    expect(sections.find((section) => section.name === 'submit_ids')?.text).toBe(
      crReviewContract.promptBrief?.({ design_triage: CR3_TRIAGE_RECORDED }, FINAL_REVIEW_RUN),
    );
    expect(sections.map((section) => section.name)).not.toContain('prior_output');
  });

  it('writes them into final-review.md, and only when there are any', async () => {
    const gateCtx = await crReviewContract.buildGateContext({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-x',
      changeRequestId: 'cr-3',
      activityRecordId: 'record-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: { design_triage: CR3_TRIAGE_OUTPUT },
      stepParameters: {},
    });
    expect(gateCtx.adoptedAssumptions).toEqual(CR3_ADOPTED);

    const review = {
      decision: 'approved' as const,
      comments: ['Ships as planned.'],
      issues: [],
      upstreamConformance: [],
    };
    const [doc] = crReviewContract.render(
      review,
      {
        crNumber: 3,
        crSlug: 'record-payments',
        crTitle: 'Record payments',
        degraded: false,
        today: '2026-09-25',
      },
      gateCtx,
    );
    expect(doc?.relativePath).toMatch(/final-review\.md$/);
    expect(doc?.content).toContain('## Assumptions Rogo adopted');
    expect(doc?.content).toContain('If one is wrong, say so before this change merges.');
    expect(doc?.content).toContain(`- \`fr1\` ${CR3_ADOPTED[0]?.question ?? ''}`);

    const [plain] = renderCrReviewDocs({
      crNumber: 3,
      crSlug: 'record-payments',
      crTitle: 'Record payments',
      payload: review,
    });
    expect(plain?.content).not.toContain('Assumptions Rogo adopted');
  });
});

// ── 13b: the pull request ───────────────────────────────────────────────────

describe('the pull request lists them for the requester', () => {
  it('appends its own section to the body', () => {
    const body = withAdoptedAssumptions('Record payments against invoices.\n', CR3_ADOPTED);
    expect(
      body.startsWith('Record payments against invoices.\n\n## Assumptions Rogo adopted\n\n'),
    ).toBe(true);
    expect(body).toContain('The design triage asked you these questions');
    for (const entry of CR3_ADOPTED) {
      expect(body).toContain(
        `- \`${entry.questionId}\` ${entry.question}\n  - adopted: ${entry.assumption}`,
      );
    }
  });

  it('leaves the body as it is when there are none', () => {
    expect(withAdoptedAssumptions('Record payments.', [])).toBe('Record payments.');
  });

  it('is fed by the closer, which reads the triage record', () => {
    expect(activityTypeDefinition('cr_closer')?.contextRequirements).toContainEqual({
      kind: 'prior_output',
      activity_type: 'design_triage',
      required: false,
    });
  });
});

function finalReviewContext(priorOutputs: AgentContext['priorOutputs']): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'cr_reviewer',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-3',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-3-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-3-record-payments',
    activityRole: 'reviewer',
    activityOutputShape: 'structured',
    structuredContract: CR_REVIEW_CONTRACT_ID,
    stepKey: 'default-cr-9--cr_reviewer/cycle-1',
    priorOutputs,
    definition: FINAL_REVIEW_RUN.definition,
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
  };
}
