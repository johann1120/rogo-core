// The reconciler core over the in-memory harness: a parked ticket resolves ONLY from what Rogo's
// store holds for its attempt (_plans/cr-lands-as-one-commit.md 1.2) — never from a commit.
//   absent   → still pending, no signal
//   invalid  → still pending, reasons projected on the record and written into the step folder
//   valid    → ticket resolved, verdict + branch head projected, workflow signalled
//   scribe   → deliverHumanVerdict delivers into the store; the same reconcile pass does the rest
//   user_session → the person's file in their dev worktree is imported first

import {
  type CrProgressState,
  crStateInputSchema,
  flatLegacyView,
  readDelivery,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { getInteractiveTicketService } from '../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import { nullCrReviewPayload } from '../../src/change-requests/core/activities/cr-reviewer/null-payload.js';
import { CR_REVIEW_CONTRACT_ID } from '../../src/change-requests/core/activities/cr-reviewer/tools.js';
import { nullDesignPayload } from '../../src/change-requests/core/activities/solution-design/null-payload.js';
import {
  crBranch,
  REJECTION_MD,
  RESULT_JSON,
  RESULT_MD,
  renderMarker,
  stepFileRel,
} from '../../src/change-requests/core/deliverables/index.js';
import { DOCUMENT_COMPLETION } from '../../src/change-requests/core/doer-reviewer/completion-sources.js';
import {
  deliverHumanVerdict,
  InvalidDeliverableError,
} from '../../src/change-requests/core/human-loop/deliver-verdict.js';
import { registerCompletionWorkspaceFactory } from '../../src/change-requests/core/ports/CompletionWorkspaceFactory.port.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrDocumentRetention } from '../../src/change-requests/core/ports/CrDocumentRetention.port.js';
import { getProducedDocumentRepository } from '../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import * as contractFinalize from '../../src/change-requests/core/reconcile/contract-finalize.js';
import {
  rebuildTicketProjection,
  reconcileTicket,
  WorkflowSignalError,
} from '../../src/change-requests/core/reconcile/reconcile-ticket.js';
import { DELIVERED_TREE_KEY } from '../../src/change-requests/core/review-protocol/revise-base.js';
import {
  getStructuredContract,
  listStructuredContracts,
  registerStructuredContract,
  resetStructuredContracts,
} from '../../src/change-requests/core/structured-contract/index.js';
import { FakeCompletionWorkspaceFactory } from '../../src/shared/core/ports/__fakes__/FakeCompletionWorkspaceFactory.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { completionHandoffFor } from '../_helpers/completion-handoff.js';
import {
  installProjectedInputUpdates,
  installProjectedScenario,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const CR_ID = '00000000-0000-4000-8000-0000000000cc';
const REPO_ID = 'repo-1';
const RECORD_ID = '00000000-0000-4000-8000-0000000000ee';
const STEP_KEY = 'step-review/cycle-1';
const WORKTREE = `/fake/repos/${REPO_ID}/worktrees/cr-${CR_ID}`;
const BRANCH = crBranch(4, 'demo');
const RESULT_PATH = stepFileRel(4, 'demo', STEP_KEY, RESULT_MD);

// A delivery as every inlet makes one now: the ticket's attempt's revision in Rogo's store and its
// copy in the worktree — never a commit (_plans/cr-lands-as-one-commit.md 1.1).
async function storeDelivery(path: string, content: string): Promise<void> {
  await getCrDocumentRetention().retain({
    changeRequestId: CR_ID,
    activityRecordId: RECORD_ID,
    path,
    content,
  });
  await getGitService().writeFile(WORKTREE, path, content);
}

function seed(harness: TestHarness, over: Partial<InteractiveTicketRow> = {}): string {
  const id = '00000000-0000-4000-8000-0000000000a1';
  const row: InteractiveTicketRow = {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'phase_planner',
    activityRecordId: RECORD_ID,
    kind: 'human',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 4,
    crSlug: 'demo',
    repositoryId: REPO_ID,
    worktreePath: WORKTREE,
    branch: BRANCH,
    stepKey: STEP_KEY,
    promptSeed: null,
    priorComments: [],
    assigneeUserId: 'alice',
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
    ...over,
  };
  harness.store.changeRequests.set(CR_ID, {
    id: CR_ID,
    repositoryId: REPO_ID,
    crNumber: 4,
    slug: 'demo',
    title: 'Demo',
    description: null,
    status: 'blocked',
    kind: null,
    targetBranch: 'main',
    autoMerge: false,
    featureBranchName: BRANCH,
    worktreePath: WORKTREE,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    revision: 0,
  });
  harness.store.interactiveTickets.set(id, row);
  const now = new Date();
  harness.store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: row.activityType,
    agentId: null,
    // What the announce leaves behind: the step is parked on a person.
    status: 'waiting',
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
  installProjectedScenario(harness.store, CR_ID);
  setProjectedControlFixture(harness.store, CR_ID, {
    status: 'blocked',
    stepIndex: 5,
    activityType: row.activityType,
    park: { kind: 'verdict_wait', sourceRef: { kind: 'ticket', id }, recordIds: [RECORD_ID] },
  });
  return id;
}

describe('reconcileTicket', () => {
  let harness: TestHarness;
  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('absent result → still pending, nothing signalled', async () => {
    const id = seed(harness);
    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });
    expect(r).toEqual({ done: false, state: 'absent' });
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
    expect(harness.store.sentSignals).toHaveLength(0);
  });

  it('invalid result → still pending, reasons projected on the record', async () => {
    const id = seed(harness);
    await storeDelivery(RESULT_PATH, 'VERDICT: approved\n'); // a producer cannot "approve"

    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });

    expect(r.done).toBe(false);
    expect(r).toMatchObject({ state: 'invalid' });
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
    const deliverable = harness.store.activityRecords.get(RECORD_ID)?.outputData?.['deliverable'];
    expect(deliverable).toMatchObject({ state: 'invalid' });
    expect(harness.store.sentSignals).toHaveLength(0);
  });

  // vscode-producer-steps Phase 3 (gap #4) — a human producer works in their
  // OWN editor and never opens the web UI, so reasons that live only on the
  // activity record are reasons they cannot read. They go back into the step
  // folder, where the brief came from — in the store and the worktree, never a commit.
  it('invalid result → the reasons are written into the step folder, never committed', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: approved\n');

    await reconcileTicket(id);

    const path = stepFileRel(4, 'demo', STEP_KEY, REJECTION_MD);
    const notice = (await getProducedDocumentRepository().latest(CR_ID, path))?.content;
    expect(notice).toContain('Result refused');
    expect(notice).toContain('is not valid for this step');
    expect(await git.readFile(REPO_ID, CR_ID, path)).toBe(notice);
    expect(harness.store.worktrees.get(`${REPO_ID}/${CR_ID}`)?.commits).toHaveLength(0);
  });

  it('projects the judged receipt, so the next sweep is a no-op', async () => {
    const id = seed(harness);
    await storeDelivery(RESULT_PATH, 'VERDICT: approved\n');

    await reconcileTicket(id);
    // Writing the notice moved the branch head. Projecting the older, judged
    // sha would make every subsequent sweep re-evaluate the same unchanged,
    // still-invalid result forever.
    expect(await reconcileTicket(id)).toEqual({ done: false, state: 'unchanged' });
  });

  it('valid committed result → resolved, projected with the sha, workflow signalled', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n\nPhase plan written.\n');
    const sha = await git.headSha(REPO_ID, BRANCH);

    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });

    expect(r).toEqual({ done: true, sha, outcome: 'completed' });
    const ticket = harness.store.interactiveTickets.get(id);
    expect(ticket?.status).toBe('resolved');
    expect(ticket?.outcome).toBe('completed');
    expect(ticket?.comments).toBe('Phase plan written.');
    const record = harness.store.activityRecords.get(RECORD_ID);
    expect(record?.deliveredSha).toBe(sha);
    expect(record?.outputData).toMatchObject({ shape: 'human_verdict', outcome: 'completed' });
    // The delivered verdict is what ends `waiting` — a downstream step that
    // requires this one as a prior output reads `status: success`.
    expect(record?.status).toBe('success');
    const signal = projectedInputsOf(harness.store, 'verdict')[0];
    expect(signal?.workflowId).toBe(`cr-${CR_ID}`);
    expect(crStateInputSchema.parse(signal?.args[0])).toMatchObject({
      kind: 'verdict',
      outcome: 'completed',
      source: { kind: 'ticket', id },
    });
  });

  // CR-10, live: a real rejection followed by a real fix. The stale
  // `deliverable: {state: 'invalid', ...}` from the first cycle must not
  // survive the later acceptance — every UI surface reads that field first,
  // git-derived-doneness-authoritative, and a leftover `invalid` there reads
  // as still-rejected forever even once `deliveredSha` is set and the
  // workflow has moved on.
  it('a later valid commit clears the stale invalid deliverable from an earlier rejected cycle', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: approved\n'); // rejected: a producer cannot "approve"
    await reconcileTicket(id);
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData?.['deliverable']).toMatchObject(
      { state: 'invalid' },
    );

    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n\nFixed.\n');
    const sha = await git.headSha(REPO_ID, BRANCH);
    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });

    expect(r).toEqual({ done: true, sha, outcome: 'completed' });
    const record = harness.store.activityRecords.get(RECORD_ID);
    expect(record?.deliveredSha).toBe(sha);
    expect(record?.status).toBe('success');
    expect(record?.outputData?.['deliverable']).not.toMatchObject({ state: 'invalid' });
  });

  // A hosted session's submit is its delivery; a later draft in the worktree is not.
  it('retains the submitted input without overwriting a newer editor draft', async () => {
    const id = seed(harness, { kind: 'auto_session' });
    const git = getGitService();
    const accepted = 'VERDICT: completed\n\nCommitted input.\n';
    await storeDelivery(RESULT_PATH, accepted);
    await git.writeFile(WORKTREE, RESULT_PATH, 'newer uncommitted editor draft');
    expect(await reconcileTicket(id)).toMatchObject({ done: true, outcome: 'completed' });
    expect(await getProducedDocumentRepository().latest(CR_ID, RESULT_PATH)).toMatchObject({
      activityRecordId: RECORD_ID,
      content: accepted,
    });
    expect(await git.readFile(REPO_ID, CR_ID, RESULT_PATH)).toBe('newer uncommitted editor draft');
  });

  it('is idempotent: a second pass on a resolved ticket does nothing', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n');
    await reconcileTicket(id);
    await git.removeWorktree(REPO_ID, CR_ID, BRANCH);
    const head = vi.spyOn(git, 'headSha');
    const files = vi.spyOn(git, 'listCommittedFiles');
    const read = vi.spyOn(git, 'readCommittedFile');
    const again = await reconcileTicket(id, { sync: true });
    expect(again).toEqual({ done: false, state: 'not_pending' });
    expect(head).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
  });

  it('a failed signal leaves the ticket pending; the next pass resolves it exactly once', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n\nShip it.\n');
    const sha = await git.headSha(REPO_ID, BRANCH);
    harness.store.updateShouldFail = new Error('temporal unreachable');

    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);

    // Nothing changed: the ticket is still pending, no verdict projected.
    const ticket = harness.store.interactiveTickets.get(id);
    expect(ticket?.status).toBe('pending');
    expect(ticket?.outcome).toBeNull();
    expect(harness.store.activityRecords.get(RECORD_ID)?.deliveredSha).toBeNull();
    expect(harness.store.sentSignals).toHaveLength(0);

    // Its retained input survives even if the worktree disappears before update retry.
    await git.removeWorktree(REPO_ID, CR_ID, BRANCH);
    const head = vi.spyOn(git, 'headSha');
    const read = vi.spyOn(git, 'readCommittedFile');
    delete harness.store.updateShouldFail;
    expect(await reconcileTicket(id)).toEqual({ done: true, sha, outcome: 'completed' });
    expect(head).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('resolved');
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
    expect(await reconcileTicket(id)).toEqual({ done: false, state: 'not_pending' });
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
  });

  it('an abandoned marker resolves the ticket as abandoned', async () => {
    const id = seed(harness);
    await storeDelivery(
      stepFileRel(4, 'demo', STEP_KEY, 'abandoned.md'),
      renderMarker({ status: 'abandoned', at: 't', by: 'alice', reason: 'not needed' }),
    );

    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });

    expect(r).toMatchObject({ done: true, outcome: 'abandoned' });
    expect(harness.store.interactiveTickets.get(id)?.outcome).toBe('abandoned');
  });

  it('the scribe delivers into the store, commits nothing, and the actor resolves it', async () => {
    const id = seed(harness);
    const ticket = harness.store.interactiveTickets.get(id);
    if (!ticket) throw new Error('seed failed');
    const git = getGitService();
    await git.writeFile(WORKTREE, 'src/half-written.ts', 'export const x = 1;');

    const delivered = await deliverHumanVerdict(
      ticket,
      { outcome: 'completed', comments: 'LGTM' },
      'bob',
    );

    expect(delivered.paths).toEqual([RESULT_PATH]);
    expect(delivered.revisions).toHaveLength(1);
    const wt = harness.store.worktrees.get(`${REPO_ID}/${CR_ID}`);
    expect(wt?.commits).toHaveLength(0);
    expect(wt?.committedPaths.has('src/half-written.ts')).toBe(false);
    expect(
      (await getProducedDocumentRepository().byRecord(CR_ID, RECORD_ID)).map((d) => d.path),
    ).toEqual([RESULT_PATH]);
    expect(await git.readFile(REPO_ID, CR_ID, RESULT_PATH)).toBe('VERDICT: completed\n\nLGTM\n');

    const sha = await git.headSha(REPO_ID, BRANCH);
    const r = await reconcileTicket(id, { resolvedByUserId: 'bob' }).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });
    expect(r).toEqual({ done: true, sha, outcome: 'completed' });
    expect(harness.store.interactiveTickets.get(id)?.resolvedByUserId).toBe('bob');
  });

  it('the scribe refuses a verdict the spec rejects, before anything is delivered', async () => {
    const id = seed(harness);
    const ticket = harness.store.interactiveTickets.get(id);
    if (!ticket) throw new Error('seed failed');
    await expect(deliverHumanVerdict(ticket, { outcome: 'rejected' }, null)).rejects.toBeInstanceOf(
      InvalidDeliverableError,
    );
    expect(await getProducedDocumentRepository().byRecord(CR_ID, RECORD_ID)).toEqual([]);
    expect(harness.store.worktrees.get(`${REPO_ID}/${CR_ID}`)?.commits).toHaveLength(0);
  });

  // D6: a person on the box writes a `human` ticket's result in place in the CR's worktree, never
  // a commit; a hosted session's file there is not its delivery (its submit is).
  it('a human ticket’s result written in the CR worktree is imported; an auto_session’s is not', async () => {
    const id = seed(harness);
    await getGitService().writeFile(WORKTREE, RESULT_PATH, 'VERDICT: completed\n');
    expect(await reconcileTicket(id)).toMatchObject({ done: true, outcome: 'completed' });
    expect(harness.store.worktrees.get(`${REPO_ID}/${CR_ID}`)?.commits).toHaveLength(0);
  });

  it('an auto_session ticket’s file in the worktree is not read: its session submits', async () => {
    const id = seed(harness, { kind: 'auto_session' });
    await getGitService().writeFile(WORKTREE, RESULT_PATH, 'VERDICT: completed\n');
    expect(await reconcileTicket(id)).toEqual({ done: false, state: 'absent' });
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
  });

  // _plans/cr-lands-as-one-commit.md D6: a person in their own editor writes the result in the step
  // folder of their dev worktree, and Rogo reads it there — no commit, no push.
  it('a user_session result written in the dev worktree is imported, resolved and never committed', async () => {
    const id = seed(harness, { kind: 'user_session' });
    const git = getGitService();
    const dev = await git.createDevWorktree(REPO_ID, CR_ID, BRANCH, 'dana');
    await git.writeFile(dev.path, RESULT_PATH, 'VERDICT: completed\n\nFrom my editor.\n');

    const r = await reconcileTicket(id).catch((error: unknown) => {
      throw error instanceof WorkflowSignalError ? error.signalError : error;
    });

    expect(r).toMatchObject({ done: true, outcome: 'completed' });
    expect(harness.store.interactiveTickets.get(id)?.comments).toBe('From my editor.');
    expect((await getProducedDocumentRepository().byRecord(CR_ID, RECORD_ID))[0]?.content).toBe(
      'VERDICT: completed\n\nFrom my editor.\n',
    );
    expect(harness.store.worktrees.get(`${REPO_ID}/${CR_ID}`)?.commits).toHaveLength(0);
  });

  it('a user_session refusal is written into the dev worktree too', async () => {
    const id = seed(harness, { kind: 'user_session' });
    const git = getGitService();
    const dev = await git.createDevWorktree(REPO_ID, CR_ID, BRANCH, 'dana');
    await git.writeFile(dev.path, RESULT_PATH, 'VERDICT: approved\n');

    expect(await reconcileTicket(id)).toMatchObject({ done: false, state: 'invalid' });
    const path = stepFileRel(4, 'demo', STEP_KEY, REJECTION_MD);
    expect((git as FakeGitService).worktreeFile(dev.path, path)).toContain('Result refused');
  });

  it('repairs the read-model from retained input after its worktree is removed', async () => {
    const id = seed(harness);
    const git = getGitService();
    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n\nPhase plan written.\n');
    await reconcileTicket(id);
    const record = harness.store.activityRecords.get(RECORD_ID);
    if (!record) throw new Error('record missing');
    const before = {
      outputData: structuredClone(record.outputData),
      deliveredSha: record.deliveredSha,
    };
    expect(before.deliveredSha).not.toBeNull();

    // wipe every projected field
    record.outputData = { shape: 'human_task', summary: 'waiting', ticketId: id, waitingFor: 'x' };
    record.deliveredSha = null;

    await git.removeWorktree(REPO_ID, CR_ID, BRANCH);
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const head = vi.spyOn(git, 'headSha');
    const files = vi.spyOn(git, 'listCommittedFiles');
    const read = vi.spyOn(git, 'readCommittedFile');
    const rebuilt = await rebuildTicketProjection(id);

    expect(finalize).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
    expect(files).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(rebuilt).toMatchObject({ done: true, outcome: 'completed', sha: before.deliveredSha });
    const after = harness.store.activityRecords.get(RECORD_ID);
    expect(after?.deliveredSha).toBe(before.deliveredSha);
    expect(after?.outputData).toMatchObject({
      shape: 'human_verdict',
      outcome: 'completed',
      comments: 'Phase plan written.',
      ticketId: id,
    });
    // rebuilding never re-signals the workflow
    expect(projectedInputsOf(harness.store, 'verdict')).toHaveLength(1);
  });

  // CR-10, live: `reconcileTicket`'s normal accept path and
  // `rebuildTicketProjection`'s repair path used to diverge here —
  // `rebuildTicketProjection` calls `projectVerdict` directly for a valid
  // evaluation, bypassing `applyEvaluation`'s 'valid' case entirely, so a
  // fix placed only in the latter (the first attempt at this fix) never ran
  // on a rebuild. `projectVerdict` is the one function both paths actually
  // share — this pins the repair path specifically.
  it('rebuildTicketProjection also clears a stale invalid deliverable already sitting on a resolved record', async () => {
    const id = seed(harness);
    await storeDelivery(RESULT_PATH, 'VERDICT: completed\n\nFixed.\n');
    await reconcileTicket(id);

    // Simulate data from before this fix shipped: a resolved record that
    // still carries the earlier cycle's refusal.
    const record = harness.store.activityRecords.get(RECORD_ID);
    if (!record) throw new Error('record missing');
    record.outputData = {
      ...record.outputData,
      deliverable: { state: 'invalid', reasons: ['stale, from before the fix'], sha: 'old' },
    };

    const rebuilt = await rebuildTicketProjection(id);

    expect(rebuilt).toMatchObject({ done: true, outcome: 'completed' });
    const after = harness.store.activityRecords.get(RECORD_ID);
    expect(after?.outputData?.['deliverable']).not.toMatchObject({ state: 'invalid' });
  });
});

// obligation-list-review-and-scoped-revision 3.5 — a person's or a `user_session` `result.json`
// for a worktree-writing step reaches its record through the reconciler's finalize, not the
// headless executor; the record still carries the tree the delivery left in the CR worktree, the
// base a revise of it is diffed against. The merge gate stands in for the doer (its payload is
// small and its contract finalizes standalone), given the one capability the stamp keys on.
// The merge gate's contract as a worktree-writing step: the one capability the stamp keys on.
function writingTheWorktree(): void {
  const contracts = listStructuredContracts();
  resetStructuredContracts();
  for (const contract of contracts) {
    registerStructuredContract(
      contract.id === CR_REVIEW_CONTRACT_ID ? { ...contract, writesWorktree: true } : contract,
    );
  }
}

describe('reconcileTicket — a committed result.json and the delivered tree', () => {
  let harness: TestHarness;
  const JSON_PATH = stepFileRel(4, 'demo', STEP_KEY, RESULT_JSON);
  const PIN = `refs/rogo/delivered/${CR_ID}/${RECORD_ID}`;

  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
    const activity = harness.store.activities.get('cr_reviewer');
    if (activity) activity.structuredContract = CR_REVIEW_CONTRACT_ID;
    harness.store.changeRequests.set(CR_ID, {
      id: CR_ID,
      title: 'Demo',
      crNumber: 4,
      slug: 'demo',
      featureBranchName: BRANCH,
    } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  async function committedReview(): Promise<string> {
    const id = seed(harness, { activityType: 'cr_reviewer', kind: 'user_session' });
    await storeDelivery(JSON_PATH, JSON.stringify(nullCrReviewPayload('minimal')));
    return id;
  }

  it.each([
    false,
    true,
    'unavailable',
  ])('a committed incomplete report retains failed facts and one compact recovery input (recovered=%s)', async (mode) => {
    const recovered = mode === true;
    const id = seed(harness, { activityType: 'solution_architect', kind: 'user_session' });
    const record = harness.store.activityRecords.get(RECORD_ID);
    if (record === undefined) throw new Error('fixture record missing');
    record.inputData = {
      activityType: 'solution_architect',
      stepKey: STEP_KEY,
      upstream: [],
      completionGeneration: 0,
      completionPolicy: DOCUMENT_COMPLETION,
    };
    const payload = nullDesignPayload('minimal', ['R1', 'R2']);
    const architect = harness.store.activities.get('solution_architect');
    if (architect) {
      architect.structuredContract = 'solution_design@1';
      architect.contextRequirements = [
        { kind: 'prior_output', activity_type: 'design_triage' },
      ] as never;
    }
    harness.store.activityRecords.set('triage-for-completion', {
      ...record,
      id: 'triage-for-completion',
      activityType: 'design_triage',
      status: 'success',
      inputData: null,
      outputData: { depth: 'minimal', payload: { mustCover: [], requiredAnalyses: [], risks: [] } },
    });
    const owned = completionHandoffFor(RECORD_ID, payload);
    if (recovered)
      record.outputData = {
        shape: 'structured',
        contractId: 'solution_design@1',
        payload,
        completion: { assessments: [owned.assessment], handoff: owned },
      };
    const base = getStructuredContract('solution_design@1');
    const original = base.ioCompletionChecks;
    const restoreChecks = () => {
      if (original === undefined) delete base.ioCompletionChecks;
      else base.ioCompletionChecks = original;
    };
    base.ioCompletionChecks = [
      {
        id: 'fixture.recovery',
        check: async (_ctx, workspace) => {
          await workspace.verification(1000);
          if (recovered) return null;
          return { checkId: 'fixture.recovery', message: 'Recover environment', handoff: owned };
        },
      },
    ];
    let commands = 0;
    if (mode !== 'unavailable')
      registerCompletionWorkspaceFactory(
        new FakeCompletionWorkspaceFactory(() => ({
          verification: () => {
            commands++;
            return Promise.resolve({ packageManager: 'pnpm', checks: [] });
          },
        })),
      );
    try {
      await storeDelivery(JSON_PATH, JSON.stringify(payload));
      expect(await reconcileTicket(id)).toMatchObject({ done: true, outcome: 'completed' });
      const saved = harness.store.activityRecords.get(RECORD_ID);
      expect(saved?.status).toBe(recovered ? 'success' : 'blocked');
      expect(readDelivery(saved?.outputData).payload).toEqual(payload);
      if (mode === 'unavailable')
        expect(readDelivery(saved?.outputData).completion?.handoff).toBeDefined();
      else
        expect(readDelivery(saved?.outputData).completion?.handoff).toEqual(
          recovered ? undefined : owned,
        );
      const input = await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id });
      if (recovered)
        expect(readDelivery(saved?.outputData).completion?.assessments).toContainEqual(
          owned.assessment,
        );
      if (recovered) expect(input?.data).not.toHaveProperty('routing.completionPark');
      else
        expect(input?.data).toMatchObject({
          routing: {
            completionPark: {
              parkOutcome: {
                kind: 'failure',
                reason: 'environment',
              },
              assessmentDigest: expect.any(String),
            },
          },
        });
      expect(input?.data).not.toHaveProperty('routing.completion');
      expect(commands).toBe(mode === 'unavailable' ? 0 : 1);
      expect(await reconcileTicket(id)).toMatchObject({ done: false, state: 'not_pending' });
      expect(commands).toBe(mode === 'unavailable' ? 0 : 1);
    } finally {
      restoreChecks();
    }
  });

  function moveProjection(change: (state: CrProgressState) => void): void {
    const previous = harness.store.crProjections.get(CR_ID);
    if (previous === undefined) throw new Error('missing projection');
    const state = structuredClone(previous.state);
    change(state);
    state.seq += 1;
    harness.store.crProjections.set(CR_ID, {
      ...previous,
      state,
      generation: state.generation,
      seq: state.seq,
    });
  }

  it('defers an early committed review without finalizing or poisoning its source, then accepts its exact park', async () => {
    const id = await committedReview();
    const originalPark = structuredClone(harness.store.crProjections.get(CR_ID)?.state.park);
    if (originalPark == null) throw new Error('missing original park');
    moveProjection((state) => {
      state.park = null;
    });
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const create = vi.spyOn(getCrControlInputs(), 'create');

    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);

    expect(finalize).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id })).toBeNull();
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData?.['shape']).toBe('human_task');
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
    moveProjection((state) => {
      state.park = originalPark;
    });

    expect(await reconcileTicket(id)).toMatchObject({ done: true, outcome: 'approved' });
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    const source = await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id });
    expect(source?.input.parkId).toBe(originalPark.id);
    expect(source?.receipt?.accepted).toBe(true);
  });

  it('defers an early abandoned marker without projecting its sha, so the exact park can still consume it', async () => {
    const id = await committedReview();
    const git = getGitService();
    await storeDelivery(
      stepFileRel(4, 'demo', STEP_KEY, 'abandoned.md'),
      renderMarker({ status: 'abandoned', at: 't', by: 'alice', reason: 'not needed' }),
    );
    const sha = await git.headSha(REPO_ID, BRANCH);
    const originalPark = structuredClone(harness.store.crProjections.get(CR_ID)?.state.park);
    if (originalPark == null) throw new Error('missing original park');
    moveProjection((state) => {
      state.park = null;
    });
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const create = vi.spyOn(getCrControlInputs(), 'create');

    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);

    expect(finalize).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(harness.store.activityRecords.get(RECORD_ID)?.deliveredSha).toBeNull();
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData).not.toHaveProperty(
      'deliverable',
    );
    moveProjection((state) => {
      state.park = originalPark;
    });

    expect(await reconcileTicket(id)).toEqual({ done: true, sha, outcome: 'abandoned' });
    expect(finalize).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(harness.store.interactiveTickets.get(id)?.outcome).toBe('abandoned');
  });

  it.each([
    'update',
    'ticket acknowledgement',
  ] as const)('retries an admitted abandoned marker after a lost %s with the same retained source', async (lost) => {
    const id = await committedReview();
    const git = getGitService();
    await storeDelivery(
      stepFileRel(4, 'demo', STEP_KEY, 'abandoned.md'),
      renderMarker({ status: 'abandoned', at: 't', by: 'alice', reason: 'not needed' }),
    );
    const sha = await git.headSha(REPO_ID, BRANCH);
    const resolve = vi.spyOn(getInteractiveTicketService(), 'resolve');
    if (lost === 'update') harness.store.updateShouldFail = new Error('lost update');
    else resolve.mockRejectedValueOnce(new Error('lost ticket acknowledgement'));

    await expect(reconcileTicket(id)).rejects.toThrow();

    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
    expect(harness.store.activityRecords.get(RECORD_ID)?.deliveredSha).toBeNull();
    expect(harness.store.activityRecords.get(RECORD_ID)?.outputData).not.toHaveProperty(
      'deliverable',
    );
    const controls = getCrControlInputs();
    const source = await controls.findBySource(CR_ID, { kind: 'ticket', id });
    if (source === null) throw new Error('missing retained source');
    delete harness.store.updateShouldFail;
    resolve.mockRestore();
    if (lost === 'ticket acknowledgement') {
      if (source.receipt?.accepted !== true) throw new Error('missing accepted receipt');
      await controls.record(CR_ID, source.input.id, { ...source.receipt, applied: true });
      moveProjection((state) => {
        state.park = null;
        state.inputs = [];
      });
    }
    const create = vi.spyOn(controls, 'create');

    expect(await reconcileTicket(id)).toEqual({ done: true, sha, outcome: 'abandoned' });

    expect(create).not.toHaveBeenCalled();
    expect((await controls.findBySource(CR_ID, { kind: 'ticket', id }))?.input).toEqual(
      source.input,
    );
    expect(harness.store.interactiveTickets.get(id)?.outcome).toBe('abandoned');
    expect(harness.store.activityRecords.get(RECORD_ID)).toMatchObject({
      status: 'failed',
      deliveredSha: sha,
      outputData: { outcome: 'abandoned', deliverable: { state: 'ended', sha } },
    });
    const updates = harness.store.sentUpdates.length;
    expect(await reconcileTicket(id)).toEqual({ done: false, state: 'not_pending' });
    expect(harness.store.sentUpdates).toHaveLength(updates);
  });

  it.each([
    'foreign ticket',
    'foreign cycle',
  ] as const)('defers a committed review at a %s without finalizing or storing it', async (mismatch) => {
    const id = await committedReview();
    moveProjection((state) => {
      if (state.park === null) throw new Error('missing park');
      if (mismatch === 'foreign ticket')
        state.park.sourceRef = { kind: 'ticket', id: 'another-ticket' };
      else state.park.cycle += 1;
    });
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const create = vi.spyOn(getCrControlInputs(), 'create');

    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);

    expect(finalize).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
  });

  it.each([
    'generation',
    'park',
  ] as const)('retains the admitted owner when the %s changes during finalization and never rebinds a refused source', async (moved) => {
    const id = await committedReview();
    const admitted = structuredClone(harness.store.crProjections.get(CR_ID));
    if (admitted === undefined) throw new Error('missing projection');
    const originalFinalize = contractFinalize.finalizeContractOutput;
    vi.spyOn(contractFinalize, 'finalizeContractOutput').mockImplementationOnce(async (...args) => {
      const output = await originalFinalize(...args);
      moveProjection((state) => {
        if (moved === 'generation') state.generation += 1;
        if (state.park === null) throw new Error('missing park');
        state.park.id = 'a-later-park';
      });
      return output;
    });

    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);

    const source = await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id });
    expect(source?.input).toMatchObject({
      generation: admitted.generation,
      parkId: admitted.state.park?.id,
    });
    expect(source?.receipt).toMatchObject({
      accepted: false,
      reason: moved === 'generation' ? 'generation_mismatch' : 'park_mismatch',
    });
    const updates = harness.store.sentUpdates.length;
    await expect(reconcileTicket(id)).rejects.toBeInstanceOf(WorkflowSignalError);
    expect(harness.store.sentUpdates).toHaveLength(updates);
    expect(await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id })).toEqual(source);
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('pending');
  });

  // One inlet at a time per ticket: a second delivery that lands while the first is finalizing
  // waits for it, and then finds the ticket resolved.
  it('serializes a competing reconcile before it can finalize changed bytes', async () => {
    const id = await committedReview();
    const git = getGitService();
    const originalSha = await git.headSha(REPO_ID, BRANCH);
    let enteredResolve!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredResolve = resolve;
    });
    let releaseResolve!: () => void;
    const release = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    const realFinalize = contractFinalize.finalizeContractOutput;
    const finalize = vi
      .spyOn(contractFinalize, 'finalizeContractOutput')
      .mockImplementationOnce(async (...args) => {
        const output = await realFinalize(...args);
        enteredResolve();
        await release;
        return output;
      });
    const first = reconcileTicket(id);
    await entered;
    expect(await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id })).toBeNull();
    await storeDelivery(JSON_PATH, '{ a later competing invalid payload');
    const head = vi.spyOn(git, 'headSha');
    const second = reconcileTicket(id);
    try {
      await Promise.resolve();
      expect(head).not.toHaveBeenCalled();
      expect(finalize).toHaveBeenCalledTimes(1);
    } finally {
      releaseResolve();
    }
    expect(await first).toMatchObject({ done: true, sha: originalSha, outcome: 'approved' });
    expect(await second).toEqual({ done: false, state: 'not_pending' });
    expect(finalize).toHaveBeenCalledTimes(1);
    expect(head).not.toHaveBeenCalled();
    // The accepted input is the first delivery's, whatever arrived after it.
    const source = await getCrControlInputs().findBySource(CR_ID, { kind: 'ticket', id });
    expect(source?.receipt?.accepted).toBe(true);
  });

  it.each([
    'edited',
    'removed',
  ] as const)('recovers an accepted source after ticket acknowledgement is lost and its worktree is %s', async (worktree) => {
    const id = await committedReview();
    const resolve = vi
      .spyOn(getInteractiveTicketService(), 'resolve')
      .mockRejectedValueOnce(new Error('lost ticket acknowledgement'));
    await expect(reconcileTicket(id)).rejects.toThrow('lost ticket acknowledgement');
    resolve.mockRestore();
    const controls = getCrControlInputs();
    const source = await controls.findBySource(CR_ID, { kind: 'ticket', id });
    if (source?.receipt?.accepted !== true) throw new Error('missing accepted source');
    const documents = getProducedDocumentRepository();
    const kept = await documents.byRecord(CR_ID, RECORD_ID);
    const git = getGitService();
    await (worktree === 'edited'
      ? storeDelivery(JSON_PATH, '{ changed and invalid after acceptance')
      : git.removeWorktree(REPO_ID, CR_ID, BRANCH));
    moveProjection((state) => {
      state.park = null;
      state.inputs = [];
    });
    const create = vi.spyOn(controls, 'create');
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const gitCalls = [
      vi.spyOn(git, 'headSha'),
      vi.spyOn(git, 'readCommittedFile'),
      vi.spyOn(git, 'listCommittedFiles'),
      vi.spyOn(git, 'commitInfo'),
      vi.spyOn(git, 'syncFromOrigin'),
    ];
    const updates = harness.store.sentUpdates.length;

    const recovered = await reconcileTicket(id, { sync: true });
    expect(recovered).toMatchObject({ done: true, outcome: 'approved' });

    // An edit after acceptance is a later revision; the accepted one stays the input's.
    const after = await documents.byRecord(CR_ID, RECORD_ID);
    expect(after.slice(0, kept.length)).toEqual(kept);
    expect(finalize).not.toHaveBeenCalled();
    for (const call of gitCalls) expect(call).not.toHaveBeenCalled();

    expect(create).not.toHaveBeenCalled();
    expect(harness.store.sentUpdates).toHaveLength(updates);
    expect((await controls.findBySource(CR_ID, { kind: 'ticket', id }))?.input).toEqual(
      source.input,
    );
    expect(harness.store.interactiveTickets.get(id)?.status).toBe('resolved');
  });

  async function deliver(): Promise<FakeGitService> {
    const id = seed(harness, { activityType: 'cr_reviewer', kind: 'user_session' });
    const git = getGitService() as FakeGitService;
    // The person's work and their result, pushed to the CR branch together.
    await git.writeFile(WORKTREE, 'src/feature.ts', 'export const feature = true;\n');
    await storeDelivery(JSON_PATH, JSON.stringify(nullCrReviewPayload('minimal')));

    expect(await reconcileTicket(id)).toMatchObject({ done: true });
    return git;
  }

  it('stamps the tree a worktree-writing step delivered on its record', async () => {
    writingTheWorktree();
    const git = await deliver();

    const tree = git.deliveredTreeRefs.get(PIN);
    expect(tree).toBeDefined();
    const output = harness.store.activityRecords.get(RECORD_ID)?.outputData;
    expect(output?.['shape']).toBe('structured');
    expect(flatLegacyView(output ?? {})).toHaveProperty(DELIVERED_TREE_KEY, tree);
    const signal = projectedInputsOf(harness.store, 'verdict')[0];
    expect(JSON.stringify(signal?.args[0])).not.toContain(DELIVERED_TREE_KEY);
  });

  it('repairs a structured verdict without re-finalizing its contract after worktree removal', async () => {
    const git = await deliver();
    const record = harness.store.activityRecords.get(RECORD_ID);
    if (record === undefined) throw new Error('record missing');
    const before = structuredClone(record.outputData);
    await git.removeWorktree(REPO_ID, CR_ID, BRANCH);
    const finalize = vi.spyOn(contractFinalize, 'finalizeContractOutput');
    const head = vi.spyOn(git, 'headSha');
    const read = vi.spyOn(git, 'readCommittedFile');
    const ticket = [...harness.store.interactiveTickets.values()][0];
    if (ticket === undefined) throw new Error('ticket missing');
    expect(await rebuildTicketProjection(ticket.id)).toMatchObject({
      done: true,
      outcome: 'approved',
    });
    expect(record.outputData).toEqual(before);
    expect(finalize).not.toHaveBeenCalled();
    expect(head).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('stamps no tree for a step that does not write the worktree', async () => {
    const git = await deliver();

    expect(git.deliveredTreeRefs.size).toBe(0);
    const output = harness.store.activityRecords.get(RECORD_ID)?.outputData;
    expect(output?.['shape']).toBe('structured');
    expect(output).not.toHaveProperty(DELIVERED_TREE_KEY);
  });
});
