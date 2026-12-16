import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// K2 — the Operator (propose-and-approve) wired to the real ports (in-memory
// fakes). Proves the whole safe loop: a stuck CR yields a PROPOSAL (not an
// action), nothing executes until a human approves, approve runs the remediation
// through IRemediation, deny runs nothing, and a healthy CR proposes nothing.

import type { Server } from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  CrProgressQueryResult,
  CrStatusQueryResult,
} from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import type { RemediationProposal } from '../../src/platform/core/domain/remediation.js';
import {
  approveProposal,
  denyProposal,
  proposeRemediation,
} from '../../src/platform/features/operator/operator.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import type { FakeRemediation } from '../../src/shared/core/ports/__fakes__/FakeRemediation.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

// Narrow a possibly-null proposal for the tests that require one (avoids `!`).
function must(p: RemediationProposal | null): RemediationProposal {
  if (!p) throw new Error('expected a proposal, got null');
  return p;
}

let store: InMemoryStore;
let app: Server;
let remediation: FakeRemediation;
const CR_ID = 'cr-op-1';
const WORKFLOW_ID = `cr-${CR_ID}`;
const auth = { 'x-test-user': 'op-tester' };

function crRow(status: string): ChangeRequest {
  const now = new Date('2026-06-01T00:00:00.000Z');
  return {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 51,
    slug: 'op-cr',
    title: 'Operator CR',
    description: null,
    status,
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: null,
    worktreePath: null,
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
  };
}

let clock = Date.parse('2026-06-01T01:00:00.000Z');
function pushStateChanged(from: string, to: string): void {
  clock += 1000;
  const row: EventLogRow = {
    id: `evt-${String(clock)}`,
    eventType: 'cr.state.changed',
    changeRequestId: CR_ID,
    correlationId: 'corr-op',
    occurredAt: new Date(clock),
    entityType: 'change_request',
    entityId: CR_ID,
    eventData: { fromStatus: from, toStatus: to },
    createdAt: new Date(clock),
  };
  store.eventLog.push(row);
  installStoredCrFixture(store, CR_ID);
}

function scriptLiveWorkflow(status: string): void {
  const statusResult: CrStatusQueryResult = {
    status: status as CrStatusQueryResult['status'],
    currentStepIndex: 0,
    currentActivityType: null,
    currentPhaseId: null,
    currentPhaseIndex: 0,
    totalPhases: 2,
    isPaused: false,
    resumeRequested: false,
    errorMessage: null,
    definitionHash: null,
    rejectedSignals: [],
  };
  const progressResult: CrProgressQueryResult = {
    status: status as CrProgressQueryResult['status'],
    totalPhases: 2,
    completedPhaseCount: 1,
    cyclesUsedByStep: {},
  };
  store.workflowQueryResults.set(`${WORKFLOW_ID}:getStatus`, statusResult);
  store.workflowQueryResults.set(`${WORKFLOW_ID}:getProgress`, progressResult);
}

// A stuck CR: consistent event log (invariants pass) but its last event sits on
// the fixed past clock, stale past the threshold → triage rates it
// high/temporal-workflow → the Operator maps it to a redrive_workflow remediation.
function seedStuck(): void {
  store.changeRequests.set(CR_ID, crRow('implementation'));
  pushStateChanged('draft', 'requirements');
  pushStateChanged('requirements', 'design');
  pushStateChanged('design', 'implementation');
  scriptLiveWorkflow('implementation');
}

// A healthy CR: fresh, consistent → triage rates it info → nothing to propose.
function seedHealthy(): void {
  clock = Date.now() - 60_000;
  store.changeRequests.set(CR_ID, crRow('design'));
  pushStateChanged('draft', 'requirements');
  pushStateChanged('requirements', 'design');
  scriptLiveWorkflow('design');
}

beforeEach(() => {
  ({ store, app, remediation } = buildTestApp());
  clock = Date.parse('2026-06-01T01:00:00.000Z');
});
afterEach(() => {
  resetAllPorts();
});

describe('proposeRemediation', () => {
  it('proposes redrive_workflow for a stuck CR — awaiting approval, nothing executed', async () => {
    seedStuck();
    const proposal = await proposeRemediation(CR_ID);

    expect(proposal).not.toBeNull();
    expect(proposal?.kind).toBe('redrive_workflow');
    expect(proposal?.gate).toBe('approval');
    expect(proposal?.status).toBe('awaiting_approval');
    // The whole point: it did NOT act.
    expect(remediation.applied).toHaveLength(0);
  });

  it('proposes nothing for a healthy CR', async () => {
    seedHealthy();
    expect(await proposeRemediation(CR_ID)).toBeNull();
  });

  it('dedupes — a second propose returns the same open proposal', async () => {
    seedStuck();
    const first = await proposeRemediation(CR_ID);
    const second = await proposeRemediation(CR_ID);
    expect(second?.id).toBe(first?.id);
  });

  it('throws notFound for an unknown CR', async () => {
    await expect(proposeRemediation('does-not-exist')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('approve / deny', () => {
  it('approve executes the remediation through IRemediation and records the outcome', async () => {
    seedStuck();
    const proposal = await proposeRemediation(CR_ID);
    const decided = await approveProposal(must(proposal).id, 'alice');

    expect(decided.status).toBe('executed');
    expect(decided.decidedBy).toBe('alice');
    expect(remediation.applied).toEqual([{ kind: 'redrive_workflow', changeRequestId: CR_ID }]);
  });

  it('a failed remediation is recorded as failed (not executed)', async () => {
    seedStuck();
    const proposal = await proposeRemediation(CR_ID);
    remediation.failNext = true;
    const decided = await approveProposal(must(proposal).id, 'alice');
    expect(decided.status).toBe('failed');
    expect(decided.outcome?.ok).toBe(false);
  });

  it('deny records the decision and executes NOTHING', async () => {
    seedStuck();
    const proposal = await proposeRemediation(CR_ID);
    const decided = await denyProposal(must(proposal).id, 'bob');

    expect(decided.status).toBe('denied');
    expect(remediation.applied).toHaveLength(0);
  });

  it('a second decision on the same proposal is a conflict (409-class)', async () => {
    seedStuck();
    const proposal = await proposeRemediation(CR_ID);
    await approveProposal(must(proposal).id, 'alice');
    await expect(approveProposal(must(proposal).id, 'alice')).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe('operator routes', () => {
  it('propose → list → approve over HTTP', async () => {
    seedStuck();

    const proposeRes = await request(app).post(`/api/operator/propose/${CR_ID}`).set(auth);
    expect(proposeRes.status).toBe(201);
    const proposalId = proposeRes.body.data.proposal.id as string;

    const listRes = await request(app).get('/api/operator/proposals').set(auth);
    expect(listRes.body.data.some((p: { id: string }) => p.id === proposalId)).toBe(true);

    const approveRes = await request(app)
      .post(`/api/operator/proposals/${proposalId}/approve`)
      .set(auth);
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.status).toBe('executed');
    expect(remediation.applied).toHaveLength(1);
  });

  it('propose on a healthy CR returns 200 with proposal:null', async () => {
    seedHealthy();
    const res = await request(app).post(`/api/operator/propose/${CR_ID}`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.proposal).toBeNull();
  });
});
