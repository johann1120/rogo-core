import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
// Phase 6 — exercises the new snapshot + events replay routes against the
// in-memory harness. The snapshot shape mirrors what the web UI consumes.

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  requirementsPathRel,
  stepDirRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { reviewEvidenceStoreFor } from '../../src/change-requests/core/doer-flows/doer-review-and-do/evidence-store.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { writeDecided } from '../../src/change-requests/core/run-history/cr-store-write.js';
import { EVENTS_REPLAY_MAX_AGE_HOURS } from '../../src/platform/core/domain/settings/events-plumbing.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

async function seedCr(): Promise<string> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'snapshot demo',
      requirements: '# snapshot demo\n',
    },
    'tester',
  );
  return cr.id;
}

function evidenceCr(title: string) {
  return createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title, requirements: '# reqs' },
    'tester',
  );
}

function evidenceAttempt(crId: string, agentId: string, inputData: Record<string, unknown>) {
  return getCrStore().attempts.start({
    id: randomUUID(),
    changeRequestId: crId,
    phaseId: null,
    activityType: 'detailed_design_review_l2',
    agentId,
    attemptNumber: 1,
    inputData,
    correlationId: null,
    headAtStart: null,
    deploySha: null,
    taskQueue: null,
    startedAt: new Date(),
    placement: null,
    retry: false,
    placeOnRetry: false,
  });
}

const ofAttempt = (changeRequestId: string, activityRecordId: string) => ({
  changeRequestId,
  activityRecordId,
});

function readEvidence(harness: TestHarness, crId: string, recordId: string) {
  return request(harness.app)
    .get(`/api/change-requests/${crId}/attempts/${recordId}/review-evidence`)
    .set('Authorization', 'Bearer test');
}

describe('GET /api/change-requests/:id/snapshot', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('404 for an unknown CR', async () => {
    const res = await request(harness.app).get(
      '/api/change-requests/00000000-0000-4000-8000-deadbeefbeef/snapshot',
    );
    expect(res.status).toBe(404);
  });

  it('returns the seeded definitions + empty phases/records on a fresh CR', async () => {
    const crId = await seedCr();
    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    expect(res.body.data.changeRequest.id).toBe(crId);
    expect(res.body.data.workflowDefinition.kind).toBe('cr');
    expect(res.body.data.phaseWorkflowDefinition.kind).toBe('phase');
    expect(res.body.data.workflowDefinition.steps.length).toBeGreaterThan(0);
    expect(res.body.data.phases).toEqual([]);
    expect(res.body.data.crActivityRecords).toEqual([]);
    // Phase 10 — a draft has no workflow to be healthy or stuck, and no gate
    // has run.
    expect(res.body.data.health).toBeNull();
    expect(res.body.data.gateExhaustions).toEqual([]);
    // Resolved agents — Null agent at global scope for every seeded type.
    expect(res.body.data.resolvedAgents.length).toBeGreaterThan(0);
    for (const r of res.body.data.resolvedAgents) {
      expect(r.scopeLevel).toBe('global');
      expect(r.agentName).toBe('Null Agent');
    }
  });
});

describe('GET /api/change-requests/:id/snapshot — the base run (early-lint-and-lint-limits 4.4)', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('carries no base fact before the base run starts, and the fact the CR store holds after', async () => {
    const crId = await seedCr();
    const before = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(before.status).toBe(200);
    expect(before.body.data.baseVerification).toBeUndefined();
    const fact = {
      baseSha: 'abcdef0123456789',
      outcome: 'red' as const,
      red: [{ name: 'lint', command: 'pnpm run lint', exitCode: 1, output: 'src/a.ts: error' }],
      reason: null,
      ran: ['install', 'lint'],
      durationMs: 1200,
      at: '2026-11-14T10:00:01.200Z',
      startedAt: '2026-11-14T10:00:00.000Z',
      checks: [
        { name: 'install', state: 'passed' as const, reason: null },
        { name: 'lint', state: 'failed' as const, reason: 'pnpm run lint exited 1' },
      ],
      runId: 'rec-b:1',
      generation: (await getCrStore().read(crId))?.generation ?? 0,
    };
    // The run takes the fact first (`running`), then its own result replaces it (4.11).
    await writeDecided(getCrStore(), crId, () => ({
      change: {
        kind: 'baseVerificationRecorded',
        result: { ...fact, outcome: 'running', red: [], ran: [], checks: [], durationMs: 0 },
      },
      opId: 'base-verification:test:running',
    }));
    await writeDecided(getCrStore(), crId, () => ({
      change: { kind: 'baseVerificationRecorded', result: fact },
      opId: 'base-verification:test',
    }));
    const after = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(after.status).toBe(200);
    expect(after.body.data.baseVerification).toEqual(fact);
  });
});

describe('GET /api/change-requests/:id/snapshot — Phase 10 health + gate exhaustions', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a started CR reports a healthy workflow', async () => {
    const crId = await seedCr();
    await setCrFixtureStatus(harness.store, crId, 'design');
    installStoredCrFixture(harness.store, crId);
    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    expect(res.body.data.health).toEqual({
      stuck: false,
      attempt: 1,
      reason: null,
      pending: null,
      runId: null,
    });
  });

  it('a started CR whose workflow cannot replay reports health.stuck', async () => {
    const crId = await seedCr();
    await setCrFixtureStatus(harness.store, crId, 'design');
    installStoredCrFixture(harness.store, crId);
    harness.store.stuckWorkflows = new Map([
      [workflowIdFor(crId), { attempt: 3, reason: 'nondeterminism' }],
    ]);
    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    expect(res.body.data.health).toEqual({
      stuck: true,
      attempt: 3,
      reason: 'nondeterminism',
      pending: null,
      runId: null,
    });
  });

  it('a terminal CR has no health (its workflow is closed), a draft none either', async () => {
    const crId = await seedCr();
    await setCrFixtureStatus(harness.store, crId, 'completed');
    harness.store.stuckWorkflows = new Map([
      [workflowIdFor(crId), { attempt: 3, reason: 'nondeterminism' }],
    ]);
    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.body.data.health).toBeNull();

    const draftId = await seedCr();
    const draft = await request(harness.app).get(`/api/change-requests/${draftId}/snapshot`);
    expect(draft.body.data.health).toBeNull();
  });

  it('surfaces every cr.gate.max_cycles event as a gate exhaustion, oldest first', async () => {
    const crId = await seedCr();
    await setCrFixtureStatus(harness.store, crId, 'implementation');
    const now = Date.now();
    const gateRow = (over: Partial<EventLogRow>): EventLogRow => ({
      id: 'gate-1',
      eventType: 'cr.gate.max_cycles',
      changeRequestId: crId,
      correlationId: 'corr-1',
      occurredAt: new Date(now - 1000),
      entityType: 'change_request',
      entityId: crId,
      eventData: {
        producer: 'design',
        validators: ['design_review_l1'],
        accumulated: ['Section 3 contradicts the plan', 'Missing rollback story'],
        passed: true,
        mustFixOutstanding: false,
      },
      createdAt: new Date(now - 1000),
      ...over,
    });
    // Pushed newest first to prove the fold orders by occurredAt, not insertion.
    harness.store.eventLog.push(
      gateRow({
        id: 'gate-2',
        occurredAt: new Date(now),
        createdAt: new Date(now),
        // The archiver stores the envelope's phaseId as entityId.
        entityId: 'phase-7',
        eventData: {
          producer: 'developer',
          validators: ['code_review'],
          accumulated: ['Tests missing'],
          passed: false,
          mustFixOutstanding: true,
        },
      }),
      gateRow({}),
      // Unrelated event types never become an exhaustion.
      {
        id: 'other',
        eventType: 'cr.state.changed',
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: new Date(now - 500),
        entityType: 'change_request',
        entityId: crId,
        eventData: { fromStatus: 'draft', toStatus: 'requirements' },
        createdAt: new Date(now - 500),
      },
    );

    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    expect(res.body.data.gateExhaustions).toEqual([
      {
        phaseId: null,
        producer: 'design',
        validators: ['design_review_l1'],
        accumulated: ['Section 3 contradicts the plan', 'Missing rollback story'],
        passed: true,
        mustFixOutstanding: false,
        occurredAt: new Date(now - 1000).toISOString(),
      },
      {
        phaseId: 'phase-7',
        producer: 'developer',
        validators: ['code_review'],
        accumulated: ['Tests missing'],
        passed: false,
        mustFixOutstanding: true,
        occurredAt: new Date(now).toISOString(),
      },
    ]);
  });

  it('a cr.gate.max_cycles row with a malformed payload fails the snapshot loudly', async () => {
    const crId = await seedCr();
    harness.store.eventLog.push({
      id: 'gate-bad',
      eventType: 'cr.gate.max_cycles',
      changeRequestId: crId,
      correlationId: 'corr-1',
      occurredAt: new Date(),
      entityType: 'change_request',
      entityId: crId,
      eventData: { producer: 'design' },
      createdAt: new Date(),
    });
    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(500);
  });
});

describe('GET /api/change-requests/:id/events', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('400 when `since` is missing', async () => {
    const crId = await seedCr();
    const res = await request(harness.app).get(`/api/change-requests/${crId}/events`);
    expect(res.status).toBe(400);
  });

  it('400 when `since` is older than the replay window', async () => {
    const crId = await seedCr();
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString();
    const res = await request(harness.app).get(
      `/api/change-requests/${crId}/events?since=${oldDate}`,
    );
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('EVENT_REPLAY_WINDOW');
  });

  // The window is live (settings-registry 6.2): read per request, so a global override narrows it
  // for the next request without a restart.
  it('a global override of the replay window is seen on the next request', async () => {
    const crId = await seedCr();
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const url = `/api/change-requests/${crId}/events?since=${twoHoursAgo}`;

    expect((await request(harness.app).get(url)).status).toBe(200);

    await harness.settings.override(EVENTS_REPLAY_MAX_AGE_HOURS, 1);
    const res = await request(harness.app).get(url);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('EVENT_REPLAY_WINDOW');
  });

  it('returns rows ordered by occurredAt asc, filtered by changeRequestId', async () => {
    const crId = await seedCr();
    const otherCrId = '00000000-0000-4000-8000-000000999999';
    const now = Date.now();
    const rows: EventLogRow[] = [
      {
        id: 'a',
        eventType: 'cr.state.changed',
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: new Date(now - 1000),
        entityType: 'change_request',
        entityId: crId,
        eventData: { fromStatus: 'draft', toStatus: 'requirements' },
        createdAt: new Date(now - 1000),
      },
      {
        id: 'b',
        eventType: 'cr.state.changed',
        changeRequestId: otherCrId, // unrelated CR — must not be returned
        correlationId: 'corr-2',
        occurredAt: new Date(now - 500),
        entityType: 'change_request',
        entityId: otherCrId,
        eventData: {},
        createdAt: new Date(now - 500),
      },
      {
        id: 'c',
        eventType: 'cr.workflow.completed',
        changeRequestId: crId,
        correlationId: 'corr-1',
        occurredAt: new Date(now),
        entityType: 'change_request',
        entityId: crId,
        eventData: { phasesCompleted: 1 },
        createdAt: new Date(now),
      },
    ];
    for (const row of rows) harness.store.eventLog.push(row);

    const sinceIso = new Date(now - 60_000).toISOString();
    const res = await request(harness.app).get(
      `/api/change-requests/${crId}/events?since=${encodeURIComponent(sinceIso)}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].type).toBe('cr.state.changed');
    expect(res.body.data[1].type).toBe('cr.workflow.completed');
  });

  it('GET /:id/attempts/:recordId/review-evidence reads the stored body only for the attempt and change request that hold it', async () => {
    const cr = await evidenceCr('Evidence');
    const other = await evidenceCr('Other');
    const store = await reviewEvidenceStoreFor(cr.id);
    const claim = await store.claim('delivery', 'attempt');
    const body = {
      state: 'observed',
      deliveryId: 'delivery',
      calls: [{ result: { output: 'ran' } }],
    };
    const evidenceId = await store.save('delivery', claim ?? '', body);
    const agentId =
      [...harness.store.agents.values()].find((agent) => agent.type === 'null')?.id ?? '';
    const attempt = (crId: string, inputData: Record<string, unknown>) =>
      evidenceAttempt(crId, agentId, inputData);
    const held = await attempt(cr.id, { reviewEvidence: { state: 'observed', evidenceId } });
    const bare = await attempt(cr.id, {});
    const foreign = await attempt(other.id, { reviewEvidence: { state: 'observed', evidenceId } });
    const read = (crId: string, recordId: string) => readEvidence(harness, crId, recordId);
    const found = await read(cr.id, held.id);
    expect(found.status).toBe(200);
    expect(found.body.data).toEqual(body);
    expect((await read(cr.id, bare.id)).status).toBe(404);
    expect((await read(other.id, held.id)).status).toBe(404);
    expect((await read(other.id, foreign.id)).status).toBe(404);
    expect((await read(cr.id, 'not-an-id')).status).toBe(400);
    const editor = await editorOf(harness, 'tester');
    expect(await editor.ok('cr_review_evidence', ofAttempt(cr.id, held.id))).toEqual(body);
    await editor.refused('cr_review_evidence', ofAttempt(other.id, held.id));
    await closeEditors();
  });

  it('GET /:id/step-files and /file read retained CR documents and hide editor drafts', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Files', requirements: '# reqs' },
      'tester',
    );
    const git = getGitService();
    const wt = await git.resolveWorktreePath(cr.repositoryId, cr.id);
    const dir = stepDirRel(cr.crNumber, cr.slug, 'step-1/cycle-1');
    await git.writeFile(wt, `${dir}/result.md`, 'VERDICT: approved\n');
    await git.writeFile(wt, `${dir}/notes.md`, 'uncommitted');
    await git.commitAll(wt, 'result', { paths: [`${dir}/result.md`] });
    await getCrDocumentRetention().retain({
      changeRequestId: cr.id,
      activityRecordId: null,
      path: `${dir}/result.md`,
      content: 'VERDICT: approved\n',
    });

    const list = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/step-files?stepKey=step-1/cycle-1`)
      .set('Authorization', 'Bearer test');
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual({ dir, files: [`${dir}/result.md`] });
    const editor = await editorOf(harness, 'tester');
    expect(
      await editor.ok('cr_step_files', { changeRequestId: cr.id, stepKey: 'step-1/cycle-1' }),
    ).toEqual(list.body.data);
    await closeEditors();

    const notes = encodeURIComponent(`${dir}/notes.md`);
    const committed = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?committed=1&path=${notes}`)
      .set('Authorization', 'Bearer test');
    expect(committed.body.data.content).toBeNull();
    const working = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?path=${notes}`)
      .set('Authorization', 'Bearer test');
    expect(working.body.data.content).toBeNull();
  });

  // A citation names ordinary repo code, not a document any step produced —
  // so once a closed CR's worktree (and feature branch) is gone, `/file`
  // must still be able to answer for it. Regression for the bug where every
  // citation on a completed or cancelled CR read "Not found in the
  // worktree."
  it('/file falls back to the repo base branch once a closed CR has no worktree', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Closed CR', requirements: '# reqs' },
      'tester',
    );
    harness.store.branchFiles.set(
      `${TEST_IDS.repositoryId}:${cr.targetBranch}`,
      new Map([['src/pages/InvoiceDetailPage.tsx', 'export function InvoiceDetailPage() {}\n']]),
    );
    await getGitService().removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);

    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?path=src%2Fpages%2FInvoiceDetailPage.tsx`)
      .set('Authorization', 'Bearer test');
    expect(res.status).toBe(200);
    expect(res.body.data.content).toBe('export function InvoiceDetailPage() {}\n');
  });

  it('/file never substitutes base-branch bytes for an unretained historical CR document', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Closed CR', requirements: '# original brief' },
      'tester',
    );
    const paths = [
      requirementsPathRel(cr.crNumber, cr.slug),
      `${stepDirRel(cr.crNumber, cr.slug, 'step-1/cycle-1')}/result.md`,
    ];
    harness.store.branchFiles.set(
      `${TEST_IDS.repositoryId}:${cr.targetBranch}`,
      new Map(paths.map((path) => [path, '# Later content from the target branch'])),
    );
    await getGitService().removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);

    for (const path of paths) {
      const res = await request(harness.app)
        .get(`/api/change-requests/${cr.id}/file?path=${encodeURIComponent(path)}`)
        .set('Authorization', 'Bearer test');
      expect(res.status).toBe(200);
      expect(res.body.data.content).toBeNull();
    }
  });

  it('/file on a closed CR prefers a produced document over the base branch', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Closed CR', requirements: '# reqs' },
      'tester',
    );
    await getProducedDocumentRepository().save(cr.id, 'record-1', 'design.md', '# The design\n');
    harness.store.branchFiles.set(
      `${TEST_IDS.repositoryId}:${cr.targetBranch}`,
      new Map([['design.md', 'stale repo content']]),
    );
    await getGitService().removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);

    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?path=design.md`)
      .set('Authorization', 'Bearer test');
    expect(res.body.data.content).toBe('# The design\n');
  });

  it('/file on a closed CR is null when nowhere has the path', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Closed CR', requirements: '# reqs' },
      'tester',
    );
    await getGitService().removeWorktree(cr.repositoryId, cr.id, cr.featureBranchName);

    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/file?path=never-existed.ts`)
      .set('Authorization', 'Bearer test');
    expect(res.body.data.content).toBeNull();
  });

  it('the snapshot carries the activity roster display names', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Names', requirements: '# reqs' },
      'tester',
    );
    const res = await request(harness.app)
      .get(`/api/change-requests/${cr.id}/snapshot`)
      .set('Authorization', 'Bearer test');
    expect(res.status).toBe(200);
    expect(res.body.data.activities.length).toBeGreaterThan(0);
    for (const a of res.body.data.activities) {
      expect(typeof a.activityType).toBe('string');
      expect(typeof a.displayName).toBe('string');
    }
  });
});

// in-session-doer-validation 11.0 — a record's refused submits reach the web:
// what `submit_rejections` keeps, in order, and the last refusal's text.
describe('GET /api/change-requests/:id/snapshot — submit rejections', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  function seedRecord(
    crId: string,
    activityType: string,
    at: Date,
    columns: {
      submitRejections?: unknown[] | null;
      lastRejection?: string | null;
      submitAttempts?: number | null;
    },
  ): void {
    harness.store.activityRecords.set(`${activityType}-record`, {
      id: `${activityType}-record`,
      changeRequestId: crId,
      phaseId: null,
      activityType,
      agentId: null,
      status: 'completed',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: { activityType },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
      ...columns,
    });
  }

  it('carries each refusal in order, drops an entry that is not one, and keeps "not recorded" apart from none', async () => {
    const crId = await seedCr();
    const REFUSED = 'submit_design refused: obligation O-2 has no locator';
    seedRecord(crId, 'solution_architect', new Date('2026-10-16T09:00:00Z'), {
      submitRejections: [
        {
          kind: 'schema',
          issues: [{ path: 'payload.summary', code: 'too_big' }],
          codes: ['too_big'],
        },
        'not a rejection',
        { kind: 'gate', issues: [], codes: ['obligation_locator_missing'] },
        // Recorded before rule codes were kept.
        { kind: 'gate', issues: [] },
      ],
      lastRejection: REFUSED,
    });
    seedRecord(crId, 'design_review', new Date('2026-10-16T09:10:00Z'), {
      submitRejections: [],
      lastRejection: null,
    });
    // A record closed before the columns existed carries neither.
    seedRecord(crId, 'cr_intake', new Date('2026-10-16T08:50:00Z'), {});

    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    const byType = new Map<string, Record<string, unknown>>(
      (res.body.data.crActivityRecords as Record<string, unknown>[]).map((r) => [
        String(r['activityType']),
        r,
      ]),
    );
    expect(byType.get('solution_architect')).toMatchObject({
      submitRejections: [
        {
          kind: 'schema',
          issues: [{ path: 'payload.summary', code: 'too_big' }],
          codes: ['too_big'],
        },
        { kind: 'gate', issues: [], codes: ['obligation_locator_missing'] },
        { kind: 'gate', issues: [] },
      ],
      lastRejection: REFUSED,
    });
    expect(byType.get('design_review')).toMatchObject({
      submitRejections: [],
      lastRejection: null,
    });
    expect(byType.get('cr_intake')).toMatchObject({ submitRejections: null, lastRejection: null });
  });

  // The doer's accepted submit is the last attempt, not the refusals + 1: a ready-for-review turn
  // or the judge's follow-up leads to a resubmit that is no refusal.
  it('carries every submit the run made, and null where it was not recorded', async () => {
    const crId = await seedCr();
    seedRecord(crId, 'solution_architect', new Date('2026-10-16T09:00:00Z'), {
      submitRejections: [],
      lastRejection: null,
      submitAttempts: 3,
    });
    seedRecord(crId, 'design_review_l1', new Date('2026-10-16T09:10:00Z'), {
      submitRejections: [
        { kind: 'gate', issues: [], codes: ['attestation_confirm_reason_missing'] },
      ],
      lastRejection: 'This submission fails 1 check.',
      submitAttempts: 2,
    });
    // A step with no submit tool, or a record closed before the column.
    seedRecord(crId, 'cr_intake', new Date('2026-10-16T08:50:00Z'), {});

    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    const byType = new Map<string, Record<string, unknown>>(
      (res.body.data.crActivityRecords as Record<string, unknown>[]).map((r) => [
        String(r['activityType']),
        r,
      ]),
    );
    expect(byType.get('solution_architect')).toMatchObject({
      submitAttempts: 3,
      submitRejections: [],
    });
    expect(byType.get('design_review_l1')).toMatchObject({ submitAttempts: 2 });
    expect(byType.get('cr_intake')).toMatchObject({ submitAttempts: null });
  });
});

// One legacy review thread as the backfill keeps it on its reviewer record.
function thread(crId: string, threadId: string): Record<string, unknown> {
  return {
    id: `thread-${threadId}`,
    changeRequestId: crId,
    stepId: 'default-cr-5',
    threadId,
    obligationId: 'check.harness-change#10',
    anchor: '#rollback',
    openedBy: { activityType: 'design_review_security', memberKey: null },
    reviewers: ['design_review_security'],
    openedCycle: 1,
    state: 'resolved',
    disagreeRounds: 0,
    blocking: true,
    outOfScope: false,
    escalatedCycle: null,
    messages: [{ kind: 'finding', text: 'The rollback re-adds the compose service.' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

// activity-view-rework 3.1 — an old CR's reviewer record carries the review threads the backfill
// moved onto it (`activity_records.review_threads`): the snapshot serves its well-formed threads,
// and leaves the field out on a record with none.
describe('GET /api/change-requests/:id/snapshot — legacy review threads', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  function seedRecord(crId: string, activityType: string, reviewThreads?: unknown): void {
    const at = new Date('2026-01-01T00:00:00Z');
    harness.store.activityRecords.set(`${activityType}-record`, {
      id: `${activityType}-record`,
      changeRequestId: crId,
      phaseId: null,
      activityType,
      agentId: null,
      status: 'completed',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: null,
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
      ...(reviewThreads !== undefined && { reviewThreads }),
    });
  }

  it('serves a reviewer record’s threads, skips a malformed one, and leaves the field out when none', async () => {
    const crId = await seedCr();
    seedRecord(crId, 'design_review_security', [thread(crId, 'T1'), { threadId: 'T2' }]);
    seedRecord(crId, 'design_review_l2', null);
    seedRecord(crId, 'solution_architect');

    const res = await request(harness.app).get(`/api/change-requests/${crId}/snapshot`);
    expect(res.status).toBe(200);
    const byType = new Map<string, Record<string, unknown>>(
      (res.body.data.crActivityRecords as Record<string, unknown>[]).map((r) => [
        String(r['activityType']),
        r,
      ]),
    );
    expect(byType.get('design_review_security')?.['reviewThreads']).toEqual([thread(crId, 'T1')]);
    expect(byType.get('design_review_l2')).not.toHaveProperty('reviewThreads');
    expect(byType.get('solution_architect')).not.toHaveProperty('reviewThreads');
  });
});
