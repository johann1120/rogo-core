import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installProjectedInputUpdates, projectedInputsOf } from '../_helpers/cr-state-controls.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { installTicketWaitFixture } from '../_helpers/ticket-wait-fixture.js';
// The reconcile sweep — every pending ticket, evaluated from what Rogo's store
// holds for its attempt (_plans/cr-lands-as-one-commit.md 1.2), a person's own
// editor's result imported from their dev worktree first (D6). The timer's
// pass; also the manual rescan endpoint's. Convergence without any webhook.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import {
  reconcilePendingTickets,
  startReconcileTimer,
} from '../../src/change-requests/core/reconcile/index.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { buildTestApp, recordedBranch, resetAllPorts, type TestHarness } from './_setup.js';

const CR_ID = '00000000-0000-4000-8000-0000000000cc';
const REPO_ID = 'repo-1';
const OWNER = 'johann1120';
const REPO = 'rogo-mvp-test';
const BRANCH = crBranch(1, 'demo');
const STEP_KEY = 'step-review/cycle-1';
const RESULT_PATH = stepFileRel(1, 'demo', STEP_KEY, RESULT_MD);
const WORKTREE = `/fake/repos/${REPO_ID}/worktrees/cr-${CR_ID}`;

function seedRepo(harness: TestHarness): void {
  const repo: Repository = {
    id: REPO_ID,
    projectId: 'proj-1',
    name: REPO,
    description: null,
    repoUrl: `https://github.com/${OWNER}/${REPO}.git`,
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
  harness.store.repositories.set(REPO_ID, repo);
}

function seedTicket(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): string {
  const id = '00000000-0000-4000-8000-0000000000a1';
  const row: InteractiveTicketRow = {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'phase_planner',
    activityRecordId: 'rec-1',
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 1,
    crSlug: 'demo',
    repositoryId: REPO_ID,
    worktreePath: WORKTREE,
    branch: BRANCH,
    stepKey: STEP_KEY,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date('2020-01-01'),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
  harness.store.interactiveTickets.set(id, row);
  const now = new Date();
  harness.store.activityRecords.set(row.activityRecordId, {
    id: row.activityRecordId,
    changeRequestId: row.changeRequestId,
    phaseId: null,
    activityType: row.activityType,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: { shape: 'human_task', summary: 'waiting', ticketId: id, waitingFor: 'x' },
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  installTicketWaitFixture(harness.store, row);
  return id;
}

// A delivery an inlet made whose signal never landed: the attempt's revision in Rogo's store.
async function deliveredToStore(
  path: string,
  content: string,
  changeRequestId: string = CR_ID,
): Promise<void> {
  await getCrDocumentRetention().retain({
    changeRequestId,
    activityRecordId: 'rec-1',
    path,
    content,
  });
}

describe('reconcile sweep', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    seedRepo(harness);
    await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('resolves a pending ticket whose result the person wrote in their own worktree — no webhook needed', async () => {
    const ticketId = seedTicket(harness, { kind: 'user_session' });
    const git = getGitService();
    const dev = await git.createDevWorktree(REPO_ID, CR_ID, BRANCH, 'johann');
    await git.writeFile(dev.path, RESULT_PATH, 'VERDICT: completed\n\nLGTM.');

    const result = await reconcilePendingTickets();

    expect(result).toMatchObject({ scanned: 1, done: 1 });
    const ticket = harness.store.interactiveTickets.get(ticketId);
    expect(ticket?.status).toBe('resolved');
    expect(ticket?.outcome).toBe('completed');
    expect(projectedInputsOf(harness.store, 'verdict').length > 0).toBe(true);
  });

  it('resolves a pending ticket whose delivery is in the store but was never signalled', async () => {
    const ticketId = seedTicket(harness);
    await deliveredToStore(RESULT_PATH, 'VERDICT: completed\n\nLGTM.');

    const result = await reconcilePendingTickets();

    expect(result).toMatchObject({ scanned: 1, done: 1 });
    expect(harness.store.interactiveTickets.get(ticketId)).toMatchObject({
      status: 'resolved',
      outcome: 'completed',
    });
  });

  it('scans but does not resolve when nothing is delivered yet', async () => {
    const ticketId = seedTicket(harness);

    const result = await reconcilePendingTickets();

    expect(result).toMatchObject({ scanned: 1, done: 0 });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
  });

  it('is idempotent across passes: the same answer revisions are not re-projected', async () => {
    seedTicket(harness);
    // an invalid result stays open; the second pass sees the same receipt and skips
    await deliveredToStore(RESULT_PATH, 'VERDICT: approved');
    const first = await reconcilePendingTickets();
    expect(first.outcomes[0]?.outcome).toMatchObject({ done: false, state: 'invalid' });
    const second = await reconcilePendingTickets();
    expect(second.outcomes[0]?.outcome).toEqual({ done: false, state: 'unchanged' });
  });

  it('the manual rescan endpoint runs the same pass for one CR', async () => {
    const cr = await createCrWithBranch(
      { repositoryId: REPO_ID, title: 'Rescan me', requirements: '# reqs' },
      'tester',
    );
    const ticketId = seedTicket(harness, {
      changeRequestId: cr.id,
      crNumber: cr.crNumber,
      crSlug: cr.slug,
      branch: recordedBranch(cr),
      worktreePath: `/fake/repos/${REPO_ID}/worktrees/cr-${cr.id}`,
    });
    await deliveredToStore(
      stepFileRel(cr.crNumber, cr.slug, STEP_KEY, RESULT_MD),
      'VERDICT: completed\n\nAdd tests.',
      cr.id,
    );

    const res = await request(harness.app)
      .post(`/api/change-requests/${cr.id}/reconcile`)
      .set('Authorization', 'Bearer test');

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ scanned: 1, done: 1 });
    expect(harness.store.interactiveTickets.get(ticketId)?.outcome).toBe('completed');
  });

  it('a ticket of a live, unparked workflow is left pending — the workflow owns its tickets', async () => {
    const ticketId = seedTicket(harness); // createdAt 2020 → past the grace period
    harness.store.workflowQueryResults.set(`cr-${CR_ID}:getStatus`, {
      status: 'in_progress',
    });

    const result = await reconcilePendingTickets();

    expect(result.outcomes[0]?.outcome).toEqual({ done: false, state: 'absent' });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('pending');
    expect(harness.store.sentSignals).toHaveLength(0);
  });

  it('a ticket of a cancelled workflow is cancelled (the worktree is gone; the row is the audit)', async () => {
    const ticketId = seedTicket(harness);
    await setCrFixtureStatus(harness.store, CR_ID, 'cancelled');

    const result = await reconcilePendingTickets();

    expect(result.outcomes[0]?.outcome).toEqual({ done: false, state: 'orphaned' });
    const ticket = harness.store.interactiveTickets.get(ticketId);
    expect(ticket?.status).toBe('cancelled');
    expect(ticket?.comments).toBe('workflow cancelled');
    expect(harness.store.sentSignals).toHaveLength(0);
  });

  it('a ticket whose CR row is terminal is cancelled even when the workflow can no longer be asked', async () => {
    const ticketId = seedTicket(harness);
    // No query result registered: a closed workflow answers nothing. The row
    // says the run is over, and that is enough — otherwise this ticket fails
    // every sweep forever (its worktree went with the CR).
    harness.store.changeRequests.set(CR_ID, {
      id: CR_ID,
      repositoryId: REPO_ID,
      crNumber: 1,
      slug: 'demo',
      title: 'demo',
      description: null,
      status: 'cancelled',
      targetBranch: 'develop',
      autoMerge: true,
      featureBranchName: null,
      worktreePath: null,
      kind: null,
      prUrl: null,
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      revision: 0,
    });

    installStoredCrFixture(harness.store, CR_ID);
    const result = await reconcilePendingTickets();

    expect(result.outcomes[0]?.outcome).toEqual({ done: false, state: 'orphaned' });
    expect(harness.store.interactiveTickets.get(ticketId)?.status).toBe('cancelled');
    expect(harness.store.interactiveTickets.get(ticketId)?.comments).toBe('workflow cancelled');
  });

  it('a parked workflow (blocked) keeps its ticket open; a fresh ticket is never judged an orphan', async () => {
    const parked = seedTicket(harness);
    harness.store.workflowQueryResults.set(`cr-${CR_ID}:getStatus`, {
      status: 'blocked',
    });
    await reconcilePendingTickets();
    expect(harness.store.interactiveTickets.get(parked)?.status).toBe('pending');

    harness.store.workflowQueryResults.set(`cr-${CR_ID}:getStatus`, {
      status: 'in_progress',
    });
    const fresh = seedTicket(harness, { createdAt: new Date() });
    await reconcilePendingTickets();
    expect(harness.store.interactiveTickets.get(fresh)?.status).toBe('pending');
  });

  it('the timer refuses to start without a positive interval — there is no off', () => {
    expect(() => startReconcileTimer(0)).toThrow(/positive integer/);
    const stop = startReconcileTimer(60_000);
    stop();
  });
});
