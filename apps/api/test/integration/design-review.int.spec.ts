import { crStateInputSchema } from '@rogo/api-schemas';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
// The design-review HTTP surface end to end against the in-memory harness:
// the reviewer's read model, and the three verdicts.
//
// What matters here is the write ordering. machinery §5.2 makes the verdict a
// two-beat operation — merge the structured verdict onto the review record,
// THEN signal the exact parked workflow and resolve the ticket — because a crash between
// the beats must leave "what exactly did I approve, and on what conditions"
// on disk rather than nowhere. The last test forces the signal to fail and
// asserts the record is already durable, which is the only way to observe the
// order from outside. The canonical verdict park has already admitted this ticket before
// contract finalization; creating its row alone does not authorize a verdict.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { FakeArtifactPersister } from '../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'operator' };
const TICKET_ID = '00000000-0000-4000-8000-00000000dd01';
const REVIEW_RECORD_ID = 'record-design-review';

const DESIGN_PAYLOAD = {
  depth: 'full',
  components: [
    { name: 'ImportScheduler', satisfies: ['R1'] },
    { name: 'VendorCache', satisfies: ['R1', 'R2'] },
  ],
  verification: [
    { requirementId: 'R1', method: 'test', shape: 'example', strategy: 'poll under load' },
  ],
  notAddressed: [{ id: 'R3', reason: 'out of scope for this CR' }],
  derivedRequirements: [
    { id: 'D1', statement: ['cache TTL is configurable'], fromDecisionId: 'd1' },
  ],
  alternatives: [
    { id: 'a0', title: 'Do nothing', isDoNothing: true, whyRejected: ['the importer stays slow'] },
    { id: 'a1', title: 'Poll hourly', isDoNothing: false, whyRejected: ['chosen'] },
  ],
  openQuestions: [
    { question: 'Is a one-hour staleness window acceptable?', owner: 'requester', blocking: true },
    { question: 'Which vendor tier are we on?', owner: 'operator', blocking: false },
  ],
};

// The must-answer set the surface shows for this design + triage (design
// blocking first, then the triage's requester question, then the rest):
// an approval must answer every one of them (gate R3).
const ANSWERS = [
  { questionId: 'dq-1', answer: ['Yes, one hour is fine.'] },
  { questionId: 'tq-q1', answer: ['The platform team owns it.'] },
  { questionId: 'dq-2', answer: ['The standard tier.'] },
];

const REV1_DOCS = {
  'design.md': '## Context\n\nThe importer runs once a night.\n\n## Approach\n\nPoll hourly.\n',
};
const REV2_DOCS = {
  'design.md':
    '## Context\n\nThe importer runs once a night.\n\n## Approach\n\nPoll every minute.\n',
};

const TRIAGE_OUTPUT = {
  shape: 'structured',
  depth: 'full',
  payload: {
    questions: {
      forRequester: [{ id: 'q1', question: 'Who owns the vendor contract?', blocking: true }],
    },
  },
};

function seedRecord(harness: TestHarness, over: Partial<ActivityRecordRow> & { id: string }): void {
  const now = new Date();
  harness.store.activityRecords.set(over.id, {
    changeRequestId: '',
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'completed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-dr',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
    ...over,
  });
}

function seedTicket(harness: TestHarness, crId: string): void {
  const row: InteractiveTicketRow = {
    id: TICKET_ID,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'design_review_l1',
    activityRecordId: REVIEW_RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'importer',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/data/rogo/worktrees/cr-1',
    branch: 'cr-importer',
    promptSeed: null,
    priorComments: [],
    stepKey: 'step-1/cycle-2',
    assigneeUserId: null,
    correlationId: 'corr-dr',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(row.id, row);
}

function reviewOutput(harness: TestHarness): Record<string, unknown> {
  return harness.store.activityRecords.get(REVIEW_RECORD_ID)?.outputData ?? {};
}

function stateUrl(crId: string): string {
  return `/api/change-requests/${crId}/tickets/${TICKET_ID}/design-review/state`;
}

function verdictUrl(crId: string): string {
  return `/api/change-requests/${crId}/tickets/${TICKET_ID}/design-review/verdict`;
}

describe('design review routes', () => {
  let harness: TestHarness;
  let crId: string;

  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Faster importer', requirements: '# reqs' },
      'tester',
    );
    crId = cr.id;

    // Two design revisions: distinct activity records, oldest first — ordinal
    // position in the lineage is the revision number (machinery §5.3).
    seedRecord(harness, {
      id: 'record-design-1',
      changeRequestId: crId,
      createdAt: new Date(1000),
      outputData: {
        shape: 'structured',
        payload: DESIGN_PAYLOAD,
        renderedDocuments: REV1_DOCS,
      },
    });
    seedRecord(harness, {
      id: 'record-design-2',
      changeRequestId: crId,
      createdAt: new Date(2000),
      outputData: {
        shape: 'structured',
        payload: DESIGN_PAYLOAD,
        renderedDocuments: REV2_DOCS,
      },
    });
    // The notify step created the review record before the human ever saw it;
    // beat 1 merges onto exactly this row.
    seedRecord(harness, {
      id: REVIEW_RECORD_ID,
      // The gate cycle the reviewer sits in — the revision under review.
      inputData: { parameters: { cycle: 2 } },
      changeRequestId: crId,
      activityType: 'design_review_l1',
      status: 'in_progress',
      createdAt: new Date(3000),
      outputData: { shape: 'human_task', summary: 'Waiting on human verdict' },
    });
    seedTicket(harness, crId);
    installStoredCrFixture(harness.store, crId);
    setProjectedControlFixture(harness.store, crId, {
      status: 'blocked',
      stepIndex: 3,
      cycle: 2,
      activityType: 'design_review_l1',
      park: {
        kind: 'verdict_wait',
        sourceRef: { kind: 'ticket', id: TICKET_ID },
        recordIds: [REVIEW_RECORD_ID],
      },
    });
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'design_triage', TRIAGE_OUTPUT);
    reader.set(crId, 'solution_architect', {
      shape: 'structured',
      payload: DESIGN_PAYLOAD,
      renderedDocuments: REV2_DOCS,
    });
    // The review step is a structured contract (as in the production seed):
    // the reconciler finalizes it from the committed result.json — through
    // the engine, which gates the verdict against the design's sections and
    // must-answer questions, so the row declares the prior outputs the
    // production definition does.
    const reviewActivity = harness.store.activities.get('design_review_l1');
    if (!reviewActivity) throw new Error('harness has no design_review_l1');
    reviewActivity.structuredContract = 'design_review@1';
    reviewActivity.role = 'reviewer';
    reviewActivity.contextRequirements = [
      { kind: 'prior_output', activity_type: 'design_triage' },
      { kind: 'prior_output', activity_type: 'solution_architect' },
    ] as unknown as Record<string, unknown>;
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('GET state redlines the current revision against the previous one', async () => {
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.revisionId).toBe(2);
    expect(res.body.data.priorRevisionId).toBe(1);
    expect(res.body.data.documents).toEqual(['design.md']);

    const sections = res.body.data.sections as {
      title: string;
      changed: boolean;
      status: string;
      blocks: { kind: string; spans?: { op: string; text: string }[] }[];
    }[];
    expect(sections.map((s) => s.title)).toEqual(['Context', 'Approach']);
    expect(sections.find((s) => s.title === 'Context')?.changed).toBe(false);

    const approach = sections.find((s) => s.title === 'Approach');
    expect(approach?.status).toBe('modified');
    const ops = approach?.blocks.flatMap((b) => b.spans ?? []).map((span) => span.op);
    expect(ops).toContain('delete');
    expect(ops).toContain('insert');
  });

  it('GET state carries the structured alternatives and computed traceability', async () => {
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.body.data.alternatives).toHaveLength(2);
    expect(res.body.data.traceability.rows).toEqual([
      {
        requirementId: 'R1',
        components: ['ImportScheduler', 'VendorCache'],
        verification: [{ method: 'test', shape: 'example', strategy: 'poll under load' }],
      },
      { requirementId: 'R2', components: ['VendorCache'], verification: [] },
    ]);
    expect(res.body.data.traceability.notAddressed).toEqual([
      { id: 'R3', reason: 'out of scope for this CR' },
    ]);
  });

  it('GET state carries no high-level design for a design recorded without one', async () => {
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.body.data.highLevelDesign).toBeNull();
  });

  it('GET state carries the revision under review’s high-level design with what its views draw from', async () => {
    const highLevel = {
      profile: { shape: 'feature', scale: 'small' },
      headline: 'The importer polls every minute.',
      views: [],
    };
    const record = harness.store.activityRecords.get('record-design-2');
    if (!record) throw new Error('no revision 2');
    record.outputData = {
      shape: 'structured',
      payload: {
        ...DESIGN_PAYLOAD,
        components: [
          { key: 'P1', name: 'ImportScheduler', change: 'modified', satisfies: ['R1'] },
          { key: 'P2', name: 'VendorCache', change: 'new', kind: 'store', areas: ['imports'] },
        ],
        goals: ['Fresher vendor data'],
        nonGoals: [],
        decisions: [{ id: 'd1', title: 'Poll', decision: 'Poll every minute.' }],
        risks: [{ id: 'r1', risk: 'Rate limits', mitigation: 'Back off' }],
        highLevel,
      },
      renderedDocuments: REV2_DOCS,
    };
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.highLevelDesign).toEqual({
      highLevel,
      components: [
        { key: 'P1', name: 'ImportScheduler', change: 'modified' },
        { key: 'P2', name: 'VendorCache', change: 'new', areas: ['imports'], kind: 'store' },
      ],
      goals: ['Fresher vendor data'],
      nonGoals: [],
      decisions: [{ title: 'Poll', decision: 'Poll every minute.' }],
      risks: [{ risk: 'Rate limits', mitigation: 'Back off' }],
    });
  });

  it('GET state selects the must-answer questions: design blockers, then triage', async () => {
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    const mustAnswer = res.body.data.mustAnswer as { id: string; answer: unknown }[];
    expect(mustAnswer.map((q) => q.id)).toEqual(['dq-1', 'tq-q1', 'dq-2']);
    expect(mustAnswer.every((q) => q.answer === null)).toBe(true);
  });

  it('GET state is 404 when the ticket is not on the named CR', async () => {
    const other = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Other', requirements: '# reqs' },
      'tester',
    );
    const res = await request(harness.app).get(stateUrl(other.id)).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
  });

  it('approve: durable review_decision on the record, resolved ticket, verdict in the signal', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });

    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toMatchObject({
      revisionId: 2,
      verdict: 'approve',
      decision: 'approved',
    });

    const output = reviewOutput(harness);
    // Git-derived done-ness: the record IS the finalized contract output.
    expect(output['shape']).toBe('structured');
    expect(output['decision']).toBe('approved');
    expect(output['comments']).toContain('Approved (revision 2).');
    // The verdict is the record's payload (no `structuredVerdict` copy since doer-reviewer 2.6).
    expect(output['payload']).toMatchObject({ verdict: 'approve', revisionId: 2 });
    expect(output).not.toHaveProperty('structuredVerdict');

    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('resolved');
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.outcome).toBe('approved');
    const signal = projectedInputsOf(harness.store, 'verdict').at(-1);
    const input = crStateInputSchema.parse(signal?.args[0]);
    expect(input).toMatchObject({
      kind: 'verdict',
      activityType: 'design_review_l1',
      outcome: 'approved',
    });
    expect((await getCrControlInputs().read(crId, input.id))?.data).toMatchObject({
      comments: expect.stringContaining('Approved (revision 2).'),
    });
  });

  // architect-grooms-the-code-map Phase 4: approving the design approves its
  // map proposal, and the policy file is rendered from the validated proposal
  // by code and written on the branch — the same moment the design's
  // decisions become precedent.
  it('approve writes the proposed area as a policy file on the branch', async () => {
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'solution_architect', {
      shape: 'structured',
      payload: {
        ...DESIGN_PAYLOAD,
        mapProposal: [
          {
            kind: 'add',
            dir: 'src/importer',
            functionalArea: 'importer',
            name: 'Importer',
            purpose: 'Pulls vendor data on a schedule.',
            features: ['Import vendor data'],
            rigor: 'full',
            reason: 'No area governs src/importer; the scheduler is a capability of its own.',
          },
        ],
      },
      renderedDocuments: REV2_DOCS,
    });

    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const persister = getArtifactPersister() as FakeArtifactPersister;
    const policy = persister.writtenArtifacts.find(
      (entry) => entry.artifact.relativePath === 'src/importer/_rogo/policy.yaml',
    );
    expect(policy?.artifact.artifactType).toBe('code_map_policy');
    expect(policy?.artifact.content).toContain('functionalArea: importer');
    expect(policy?.artifact.content).toContain('rigor: full');
    expect(policy?.activityRecordId).toBe(REVIEW_RECORD_ID);
  });

  // 15-functional-domain-gates (15.5): a change request its functional area list gates (intake
  // wrote revision 1) has its new functional areas written by the coder, in the phase the plan
  // names — approval writes nothing. The case above is a CR from before 15 (no list), which keeps
  // promotion on approval.
  it('approve writes no policy file for a change request the functional area list gates', async () => {
    await harness.functionalAreaLists.revise({
      changeRequestId: crId,
      revisedBy: 'cr_intake',
      entries: [
        { status: 'existing', functionalAreaId: 'unmapped', role: 'primary', reason: 'no map' },
      ],
    });
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'solution_architect', {
      shape: 'structured',
      payload: {
        ...DESIGN_PAYLOAD,
        mapProposal: [],
        functionalAreas: [
          {
            status: 'new',
            functionalAreaId: 'importer',
            role: 'primary',
            reason: 'No area governs src/importer; the scheduler is a capability of its own.',
            name: 'Importer',
            purpose: 'Pulls vendor data on a schedule.',
            dir: 'src/importer',
          },
        ],
      },
      renderedDocuments: REV2_DOCS,
    });

    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const persister = getArtifactPersister() as FakeArtifactPersister;
    expect(
      persister.writtenArtifacts.filter((entry) =>
        entry.artifact.relativePath.endsWith('_rogo/policy.yaml'),
      ),
    ).toEqual([]);
  });

  // A CR from before 15 whose design ran after it carries the list, not `mapProposal`: approval
  // promotes the list's new entry through the same writer.
  it('approve promotes a pre-15 change request’s listed new functional area', async () => {
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'solution_architect', {
      shape: 'structured',
      payload: {
        ...DESIGN_PAYLOAD,
        mapProposal: [],
        functionalAreas: [
          {
            status: 'new',
            functionalAreaId: 'importer',
            role: 'primary',
            reason: 'No area governs src/importer.',
            name: 'Importer',
            purpose: 'Pulls vendor data on a schedule.',
            dir: 'src/importer',
          },
        ],
      },
      renderedDocuments: REV2_DOCS,
    });

    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const persister = getArtifactPersister() as FakeArtifactPersister;
    const policy = persister.writtenArtifacts.find(
      (entry) => entry.artifact.relativePath === 'src/importer/_rogo/policy.yaml',
    );
    expect(policy?.artifact.content).toContain('functionalArea: importer');
  });

  it('revise writes no policy file — a proposal is applied only on approval', async () => {
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(crId, 'solution_architect', {
      shape: 'structured',
      payload: {
        ...DESIGN_PAYLOAD,
        mapProposal: [
          {
            kind: 'add',
            dir: 'src/importer',
            functionalArea: 'importer',
            name: 'Importer',
            purpose: 'Pulls vendor data on a schedule.',
            reason: 'No area governs src/importer.',
          },
        ],
      },
      renderedDocuments: REV2_DOCS,
    });

    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({
        verdict: 'revise',
        revisionId: 2,
        comments: [
          {
            id: 'c1',
            doc: 'design/design.md',
            sectionId: 'design#approach',
            comment: ['Not yet.'],
            kind: 'must_fix',
          },
        ],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(202);

    const persister = getArtifactPersister() as FakeArtifactPersister;
    expect(
      persister.writtenArtifacts.some((entry) =>
        entry.artifact.relativePath.endsWith('policy.yaml'),
      ),
    ).toBe(false);
  });

  it('approve_with_conditions approves the gate and keeps the conditions on the record', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({
        verdict: 'approve_with_conditions',
        revisionId: 2,
        mustAnswer: ANSWERS,
        conditions: [
          { id: 'cond-1', condition: 'Confirm the vendor rate limit', checkAt: 'planning' },
        ],
      });

    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const output = reviewOutput(harness);
    expect(output['decision']).toBe('approved');
    expect(output['comments']).toContain(
      '[condition @planning] cond-1: Confirm the vendor rate limit',
    );
    expect((output['payload'] as { conditions: unknown[] }).conditions).toHaveLength(1);
  });

  it('revise maps to a rejected gate verdict and carries the section-anchored comments', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({
        verdict: 'revise',
        revisionId: 2,
        comments: [
          {
            id: 'c1',
            doc: 'design.md',
            sectionId: 'design#approach',
            comment: ['Polling every minute blows the rate limit'],
            kind: 'must_fix',
          },
        ],
      });

    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data.decision).toBe('rejected');
    const output = reviewOutput(harness);
    expect(output['decision']).toBe('rejected');
    expect(output['comments']).toContain(
      '[design#approach] must_fix: Polling every minute blows the rate limit',
    );
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.outcome).toBe('rejected');
    expect(projectedInputsOf(harness.store, 'verdict').at(-1)?.args[0]).toMatchObject({
      outcome: 'rejected',
    });
  });

  it('a verdict against a revision that has moved on is rejected (req §18)', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 1 });

    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('STALE_REVISION');
    // Nothing was written and nothing was signalled.
    expect(reviewOutput(harness)['shape']).toBe('human_task');
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(0);
  });

  it('revise with no comments or prepared completion condition is refused by the gate', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'revise', revisionId: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(JSON.stringify(res.body)).toContain('revise requires at least one section-anchored');
  });

  it('approve_with_conditions with no conditions is refused by the schema', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve_with_conditions', revisionId: 2 });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(JSON.stringify(res.body)).toContain('approve_with_conditions requires at least one');
  });

  it('an approval that walks past a must-answer question is refused by the contract and leaves the ticket pending', async () => {
    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: [ANSWERS[0]] });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.error.code).toBe('INVALID_VERDICT');
    expect(JSON.stringify(res.body.error)).toContain('must-answer');
    // The verdict is in git, the contract refused it: pending, reasons on the record.
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('pending');
    expect(reviewOutput(harness)['deliverable']).toMatchObject({ state: 'invalid' });
    expect(reviewOutput(harness)['structuredVerdict']).toBeUndefined();
  });

  it('a second verdict on a resolved ticket is 409', async () => {
    await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });
    const second = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('TICKET_ALREADY_RESOLVED');
  });

  it('the record is durable BEFORE the signal: a signal failure leaves the verdict and the ticket pending', async () => {
    harness.store.updateShouldFail = new Error('worker unreachable');

    const res = await request(harness.app)
      .post(verdictUrl(crId))
      .set(auth)
      .send({ verdict: 'approve', revisionId: 2, mustAnswer: ANSWERS });

    expect(res.status, JSON.stringify(res.body)).toBe(502);
    expect(res.body.error.code).toBe('WORKFLOW_SIGNAL_FAILED');
    // Beat 1 landed even though beat 2 blew up — that is the whole point.
    const output = reviewOutput(harness);
    // Git-derived done-ness: the record IS the finalized contract output.
    expect(output['shape']).toBe('structured');
    // The verdict is the record's payload (no `structuredVerdict` copy since doer-reviewer 2.6).
    expect(output['payload']).toMatchObject({ verdict: 'approve', revisionId: 2 });
    expect(output).not.toHaveProperty('structuredVerdict');
    // The ticket is NOT resolved: the next reconcile sweep retries the signal.
    expect(harness.store.interactiveTickets.get(TICKET_ID)?.status).toBe('pending');
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(0);
  });

  it('the posted verdict reads back on the next GET state', async () => {
    await request(harness.app).post(verdictUrl(crId)).set(auth).send({
      verdict: 'approve',
      revisionId: 2,
      mustAnswer: ANSWERS,
    });

    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.verdict).toMatchObject({ verdict: 'approve', revisionId: 2 });
    const answered = (
      res.body.data.mustAnswer as { id: string; answer: { text: string } | null }[]
    ).find((q) => q.id === 'dq-1');
    expect(answered?.answer?.text).toBe('Yes, one hour is fine.');
  });

  it('a CR with no submitted design has nothing to review', async () => {
    harness.store.activityRecords.delete('record-design-1');
    harness.store.activityRecords.delete('record-design-2');
    const res = await request(harness.app).get(stateUrl(crId)).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect(res.body.error.code).toBe('NO_DESIGN_REVISION');
  });
});
