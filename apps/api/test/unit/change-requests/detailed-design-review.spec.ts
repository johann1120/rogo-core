// The detailed design's review (_plans/mvp-rework/07-design-split.md, 7.4): `detailed_design_review@1`,
// built by the same factory as `design_review@1`, which stays as it was; its targets and revisions
// read the detailed design; a person's verdict on a detailed review ticket; both verdicts written
// to their own documents; and an approved detailed review promotes neither decisions nor the map.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DesignReviewVerdict } from '@rogo/api-schemas';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import {
  designReviewContract,
  detailedDesignReviewContract,
} from '../../../src/change-requests/core/activities/design-review/contract.js';
import type { DesignReviewGateContext } from '../../../src/change-requests/core/activities/design-review/gate.js';
import { designReviewTargets } from '../../../src/change-requests/core/activities/design-review/targets.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  designReviewProducer,
  designRevisions,
  traceabilityOf,
} from '../../../src/change-requests/core/design-review/index.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import { promoteMapOnApproval } from '../../../src/governance/core/code-map-driven-governance/on-approval.js';
import { promoteOnApproval } from '../../../src/governance/core/design-decision-driven-governance/on-approval.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { installProjectedInputUpdates } from '../../_helpers/cr-state-controls.js';
import { installTicketWaitFixture } from '../../_helpers/ticket-wait-fixture.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CR3 = path.join(HERE, '../../fixtures/prior-outputs/cr-3');

function cr3(type: string): Record<string, unknown> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(path.join(CR3, `${type}.json`), 'utf8')) as Record<
    string,
    unknown
  >;
}

// The triage with a requester question: the architect's review must answer it, the detail's not.
const TRIAGE = {
  depth: 'full',
  payload: {
    questions: {
      forRequester: [{ id: 'q1', question: 'Who owns the vendor contract?', blocking: true }],
    },
  },
};

const NO_MAP: DetailedDesignGateContext['areaIndex'] = {
  format: 'none',
  areas: [],
  definitions: [],
  hubs: [],
  warnings: [],
  errors: [],
  hierarchyErrors: [],
};

function detailContext(): DetailedDesignGateContext {
  return {
    triage: { depth: 'minimal', requiredAnalyses: [] },
    highLevel: {
      components: [{ key: 'P1', name: 'Formatter', change: 'modified', satisfies: ['R1'] }],
      proposedAreas: [],
      riskIds: [],
      derivedIds: [],
    },
    requirementIds: ['R1'],
    listing: null,
    fileExists: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: NO_MAP,
  };
}

// The detailed design's stored output — through its contract's real `toOutput` — with one blocking
// and one other open question, so it has must-answer questions of its own.
function detailOutput(summary = 'The summary line is reworded.'): Record<string, unknown> {
  const ctx = detailContext();
  const payload = {
    ...nullDetailedDesignPayload('minimal', ctx),
    summary: [summary],
    openQuestions: [
      { question: 'Keep the old wording behind a flag?', owner: 'design' as const, blocking: true },
      { question: 'Which locale first?', owner: 'requester' as const, blocking: false },
    ],
  };
  return detailedDesignContract.toOutput(payload, ctx);
}

beforeAll(() => {
  resetStructuredContracts();
  registerActivityContracts();
});
afterAll(() => {
  resetStructuredContracts();
});

describe('one factory, two review families', () => {
  it('builds design_review@1 as it was', () => {
    expect(designReviewContract).toMatchObject({
      id: 'design_review@1',
      activityType: 'design_review_l1',
      alsoServes: ['design_review_l2', 'design_review_l3'],
      serverName: 'rogo_design_review',
      submitTool: 'submit_design_review',
      allowedTools: ['mcp__rogo_design_review__submit_design_review', 'Read', 'Grep', 'Glob'],
    });
  });

  it('builds detailed_design_review@1 for the three detailed reviewers, on its own tool', () => {
    expect(detailedDesignReviewContract).toMatchObject({
      id: 'detailed_design_review@1',
      activityType: 'detailed_design_review_l1',
      alsoServes: ['detailed_design_review_l2', 'detailed_design_review_l3'],
      serverName: 'rogo_detailed_design_review',
      submitTool: 'submit_detailed_design_review',
    });
    for (const level of [1, 2, 3]) {
      const def = activityTypeDefinition(`detailed_design_review_l${String(level)}`);
      expect(def?.structuredContract).toBe('detailed_design_review@1');
      expect(def?.role).toBe('reviewer');
      // It reads the detail and the triage — never the architect's record, whose list it does
      // not attest.
      expect(
        def?.contextRequirements.flatMap((req) =>
          req.kind === 'prior_output' ? [req.activity_type] : [],
        ),
      ).toEqual(['design_triage', 'detailed_design']);
    }
    expect(designReviewProducer('detailed_design_review@1')).toBe('detailed_design');
    expect(designReviewProducer('design_review@1')).toBe('solution_architect');
  });
});

describe('the targets', () => {
  it("the architect's review reads the architect's design, the triage's questions with it", () => {
    const targets = designReviewTargets({
      design_triage: TRIAGE,
      solution_architect: cr3('solution_architect'),
    });
    expect(targets.sections.every((section) => !section.id.startsWith('detailed-design#'))).toBe(
      true,
    );
    expect(targets.mustAnswer.map((question) => question.id)).toContain('tq-q1');
  });

  it("the detailed review reads the detail's document, and its own questions only", () => {
    const targets = designReviewTargets(
      {
        design_triage: TRIAGE,
        solution_architect: cr3('solution_architect'),
        detailed_design: detailOutput(),
      },
      'detailed_design',
    );
    expect(targets.sections.map((section) => section.id)).toEqual([
      'detailed-design#summary',
      'detailed-design#current-behaviour',
      'detailed-design#narrative',
      'detailed-design#files',
      'detailed-design#other-artifacts',
      'detailed-design#interface-changes',
      'detailed-design#data-model-changes',
      'detailed-design#analyses',
      'detailed-design#verification',
      'detailed-design#diagrams',
      'detailed-design#open-questions',
      'detailed-design#areas-beyond-the-high-level-design',
    ]);
    expect(targets.mustAnswer.map((question) => question.id)).toEqual(['dq-1', 'dq-2']);
    expect(targets.adopted).toEqual([]);
  });
});

function record(
  id: string,
  activityType: string,
  minute: number,
  outputData: Record<string, unknown> | null,
): ActivityRecordRow {
  const at = new Date(Date.UTC(2026, 9, 18, 9, minute));
  return {
    id,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType,
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  };
}

async function detailedReviewContext(
  priorOutputs: Record<string, Record<string, unknown>>,
  cycle: number,
): Promise<DesignReviewGateContext> {
  return await detailedDesignReviewContract.buildGateContext({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'record-review',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: undefined as never,
    priorOutputs,
    stepParameters: { cycle },
  });
}

function verdict(over: Partial<DesignReviewVerdict>): DesignReviewVerdict {
  return {
    verdict: 'revise',
    revisionId: 1,
    conditions: [],
    comments: [],
    mustAnswer: [],
    documentConformance: [],
    upstreamConformance: [],
    ...over,
  };
}

// A revise with one must-fix anchored on `sectionId`.
function anchoredRevise(sectionId: string): DesignReviewVerdict {
  return verdict({
    comments: [
      {
        id: 'c1',
        doc: 'design/detailed-design.md',
        sectionId,
        comment: ['The spec for P1 is missing.'],
        kind: 'must_fix',
      },
    ],
  });
}

// A panel seat's `inputData`, as a panel run records it.
function seat(role: 'member' | 'consolidator', key?: string): Record<string, unknown> {
  return { panel: { role, key } };
}

describe("the detail's revisions and a round on them", () => {
  beforeAll(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterAll(() => {
    resetDecisionMemory();
  });

  const first = detailOutput('First.');
  const second = detailOutput('Second.');
  const records = [
    record('arch-1', 'solution_architect', 1, cr3('solution_architect')),
    record('detail-1', 'detailed_design', 2, first),
    record('detail-2', 'detailed_design', 4, second),
  ];

  it("numbers the detail's revisions on their own, beside the architect's", () => {
    expect(designRevisions(records, 'detailed_design').map((r) => r.activityRecordId)).toEqual([
      'detail-1',
      'detail-2',
    ]);
    expect(designRevisions(records).map((r) => r.activityRecordId)).toEqual(['arch-1']);
  });

  // A design panel (_plans/mvp-rework/09-design-panel.md): the members render documents under
  // their own step folders, but the review reads the consolidator's design, and the gate holds
  // it as the cycle — revision 1, not 3.
  it("counts a design panel's consolidator, never its members, as a revision", () => {
    const panelled = [
      {
        ...record('m1', 'solution_architect', 1, cr3('solution_architect')),
        inputData: seat('member', 'm1'),
      },
      {
        ...record('m2', 'solution_architect', 2, cr3('solution_architect')),
        inputData: seat('member', 'm2'),
      },
      {
        ...record('c-1', 'solution_architect', 3, cr3('solution_architect')),
        inputData: seat('consolidator'),
      },
      {
        ...record('c-2', 'solution_architect', 5, cr3('solution_architect')),
        inputData: seat('consolidator'),
      },
    ];
    expect(designRevisions(panelled).map((r) => [r.revisionId, r.activityRecordId])).toEqual([
      [1, 'c-1'],
      [2, 'c-2'],
    ]);
  });

  it('takes a revise anchored on the detail, and refuses one anchored on the high-level design', async () => {
    const ctx = await detailedReviewContext({ detailed_design: first }, 1);
    const codes = (payload: DesignReviewVerdict) =>
      (detailedDesignReviewContract.gateFindings?.(payload, ctx) ?? []).map((f) => f.code);
    expect(codes(anchoredRevise('detailed-design#files'))).toEqual([]);
    expect(codes(anchoredRevise('design#approach'))).toEqual(['unknown_section']);
  });

  it('judges the revised round against revision 2', async () => {
    const ctx = await detailedReviewContext({ detailed_design: second }, 2);
    const approve = verdict({
      verdict: 'approve',
      revisionId: 2,
      mustAnswer: [
        { questionId: 'dq-1', answer: ['No flag.'] },
        { questionId: 'dq-2', answer: ['English.'] },
      ],
    });
    expect(detailedDesignReviewContract.gate(approve, ctx)).toBeNull();
    expect(detailedDesignReviewContract.gate({ ...approve, revisionId: 1 }, ctx)).toContain(
      'revision',
    );
  });

  it("prefixes an agent's condition ids, so the planner tells the two families' apart", async () => {
    const ctx = await detailedReviewContext({ detailed_design: second }, 2);
    const normalised = detailedDesignReviewContract.normalise?.(
      { conditions: [{ id: 'cond-1' }, { id: 'dd-cond-2' }] },
      ctx,
    );
    expect(normalised?.['conditions']).toEqual([{ id: 'dd-cond-1' }, { id: 'dd-cond-2' }]);
    const asWritten = designReviewContract.normalise?.({ conditions: [{ id: 'cond-1' }] }, ctx);
    expect(asWritten?.['conditions']).toEqual([{ id: 'cond-1' }]);
  });
});

describe("a high-level design's traceability", () => {
  it('says its verification is in the detailed design; a whole design’s does not', () => {
    const payload = { components: [{ name: 'Entry point', satisfies: ['R1'] }] };
    expect(traceabilityOf({ ...payload, altitude: 'high' }).verificationIn).toBe(
      'detailed-design.md#Verification',
    );
    expect(traceabilityOf(payload)).not.toHaveProperty('verificationIn');
  });
});

describe('the verdict documents', () => {
  it('writes review.md for the architect and detailed-review.md for the detail', () => {
    const renderContext = {
      crNumber: 4,
      crSlug: 'x',
      crTitle: 'X',
      degraded: false,
      today: '2026-10-18',
    };
    const approve = verdict({ verdict: 'approve' });
    const [high] = designReviewContract.render(approve, renderContext, undefined as never);
    const [detail] = detailedDesignReviewContract.render(
      approve,
      renderContext,
      undefined as never,
    );
    expect(high?.relativePath).toBe('_rogo/change-requests/CR-4-x/design/review.md');
    expect(high?.content.split('\n')[0]).toBe('# Design review — CR-4 X');
    expect(detail?.relativePath).toBe('_rogo/change-requests/CR-4-x/design/detailed-review.md');
    expect(detail?.content.split('\n')[0]).toBe('# Detailed design review — CR-4 X');
  });
});

describe('an approved detailed review', () => {
  it('promotes neither decisions nor the map', async () => {
    const trigger = {
      changeRequestId: 'cr-1',
      crNumber: 1,
      worktreePath: '/nonexistent/worktree',
      activityType: 'detailed_design_review_l1',
      activityRole: 'reviewer',
      outputData: { shape: 'structured', decision: 'approved', comments: 'Approved.' },
      date: '2026-10-18',
    };
    expect((await promoteOnApproval(trigger)).ran).toBe(false);
    expect((await promoteMapOnApproval(trigger)).ran).toBe(false);
  });
});

// ── a person's verdict on a detailed review ticket ────────────────────────────

const auth = { 'x-test-user': 'operator' };
const TICKET_ID = '00000000-0000-4000-8000-00000000dd71';
const REVIEW_RECORD_ID = 'record-detailed-review';

describe('the review surface on a detailed review ticket', () => {
  let harness: TestHarness;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Reword', requirements: '# reqs' },
      'tester',
    );
    crId = cr.id;
    const design = cr3('solution_architect');
    const detail = detailOutput();
    seed(harness, record('record-design', 'solution_architect', 1, design), crId);
    seed(harness, record('record-detail', 'detailed_design', 2, detail), crId);
    seed(
      harness,
      {
        ...record(REVIEW_RECORD_ID, 'detailed_design_review_l1', 3, {
          shape: 'human_task',
          summary: 'Waiting on human verdict',
        }),
        status: 'in_progress',
        inputData: { parameters: { cycle: 1 } },
      },
      crId,
    );
    const waitingTicket = ticket(crId);
    harness.store.interactiveTickets.set(TICKET_ID, waitingTicket);
    installTicketWaitFixture(harness.store, waitingTicket);
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'design_triage', TRIAGE);
    reader.set(crId, 'solution_architect', design);
    reader.set(crId, 'detailed_design', detail);
    const review = harness.store.activities.get('detailed_design_review_l1');
    if (!review) throw new Error('harness has no detailed_design_review_l1');
    review.structuredContract = 'detailed_design_review@1';
    review.role = 'reviewer';
    review.contextRequirements = [
      { kind: 'prior_output', activity_type: 'design_triage' },
      { kind: 'prior_output', activity_type: 'detailed_design' },
    ] as unknown as Record<string, unknown>;
  });

  afterEach(() => {
    resetAllPorts();
  });

  it("GET state reads the detail's revision, its sections and its own questions", async () => {
    const res = await request(harness.app)
      .get(`/api/change-requests/${crId}/tickets/${TICKET_ID}/design-review/state`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.revisionId).toBe(1);
    expect(res.body.data.documents).toEqual(['detailed-design.md']);
    expect((res.body.data.sections as { id: string }[])[0]?.id).toBe('detailed-design#summary');
    expect((res.body.data.mustAnswer as { id: string }[]).map((q) => q.id)).toEqual([
      'dq-1',
      'dq-2',
    ]);
    expect(res.body.data.alternatives).toEqual([]);
    expect(res.body.data.highLevelDesign).toBeNull();
    // Its coverage: the files stand where the high-level design's components do.
    expect(res.body.data.traceability.rows).toEqual([
      {
        requirementId: 'R1',
        components: ['src/P1.ts'],
        verification: [
          {
            method: 'test',
            shape: 'example',
            strategy: 'A test of the components satisfying R1 asserts the requested behaviour.',
          },
        ],
      },
    ]);
  });

  it('POST verdict approves the detail’s revision 1', async () => {
    const res = await request(harness.app)
      .post(`/api/change-requests/${crId}/tickets/${TICKET_ID}/design-review/verdict`)
      .set(auth)
      .send({
        verdict: 'approve',
        revisionId: 1,
        mustAnswer: [
          { questionId: 'dq-1', answer: ['No flag.'] },
          { questionId: 'dq-2', answer: ['English.'] },
        ],
      });
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({
      revisionId: 1,
      verdict: 'approve',
      decision: 'approved',
    });
    const output = harness.store.activityRecords.get(REVIEW_RECORD_ID)?.outputData ?? {};
    expect(output['contractId']).toBe('detailed_design_review@1');
  });
});

function seed(harness: TestHarness, row: ActivityRecordRow, changeRequestId: string): void {
  harness.store.activityRecords.set(row.id, { ...row, changeRequestId });
}

function ticket(changeRequestId: string): InteractiveTicketRow {
  return {
    id: TICKET_ID,
    changeRequestId,
    phaseId: null,
    activityType: 'detailed_design_review_l1',
    activityRecordId: REVIEW_RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'reword',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/data/rogo/worktrees/cr-1',
    branch: 'cr-reword',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-5/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-ddr',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}
