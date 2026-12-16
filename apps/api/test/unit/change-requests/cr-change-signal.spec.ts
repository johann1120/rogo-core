// The `cr.changed` seams, end to end through the fakes: a write that changes
// nothing bumps nothing; a phase transition bumps once through its adapter;
// and the reconcile's bump lands AFTER the verdict is projected — a refetch
// it triggers must see `deliveredSha`, not race it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  crBranch,
  RESULT_MD,
  stepFileRel,
} from '../../../src/change-requests/core/deliverables/index.js';
import type {
  CrChangedData,
  CrChangeReason,
} from '../../../src/change-requests/core/domain/workflow.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../../src/change-requests/core/ports/CrChangeNotifier.port.js';
import { getCrStateProjection } from '../../../src/change-requests/core/ports/CrStateProjection.port.js';
import { getCrStore } from '../../../src/change-requests/core/ports/CrStore.port.js';
import { getPhaseService } from '../../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import { getProducedDocumentRepository } from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import { reconcilePendingTickets } from '../../../src/change-requests/core/reconcile/index.js';
import { makeCrProgressFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-progress.js';
import { makeTransitionPhaseStateFn } from '../../../src/change-requests/infrastructure/temporal/activities/transition-phase-state.js';
import type { ChangeRequest, Repository } from '../../../src/shared/core/domain/types.js';
import { getEventPublisher } from '../../../src/shared/core/ports/EventPublisher.port.js';
import { getGitService } from '../../../src/shared/core/ports/GitService.port.js';
import {
  installProjectedInputUpdates,
  setProjectedControlFixture,
} from '../../_helpers/cr-state-controls.js';
import { checkpointInput } from '../../_helpers/memory-progress.js';
import { buildTestApp, resetAllPorts, type TestHarness } from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-0000000000cc';
const REPO_ID = 'repo-1';
const BRANCH = crBranch(1, 'demo');
const STEP_KEY = 'step-review/cycle-1';
const RESULT_PATH = stepFileRel(1, 'demo', STEP_KEY, RESULT_MD);
const WORKTREE = `/fake/repos/${REPO_ID}/worktrees/cr-${CR_ID}`;
const RECORD_ID = 'rec-1';

function seedCr(harness: TestHarness, status: string): void {
  const now = new Date('2020-01-01');
  const cr: ChangeRequest = {
    id: CR_ID,
    repositoryId: REPO_ID,
    crNumber: 1,
    slug: 'demo',
    title: 'demo',
    description: null,
    status,
    kind: null,
    targetBranch: 'main',
    autoMerge: true,
    featureBranchName: BRANCH,
    worktreePath: WORKTREE,
    prUrl: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    revision: 0,
  };
  harness.store.changeRequests.set(CR_ID, cr);
  setProjectedControlFixture(harness.store, CR_ID, { status });
}

function seedRepo(harness: TestHarness): void {
  const repo: Repository = {
    id: REPO_ID,
    projectId: 'proj-1',
    name: 'rogo-mvp-test',
    description: null,
    repoUrl: 'https://github.com/johann1120/rogo-mvp-test.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date('2020-01-01'),
    updatedAt: new Date('2020-01-01'),
  };
  harness.store.repositories.set(REPO_ID, repo);
}

function seedTicket(harness: TestHarness): string {
  const id = '00000000-0000-4000-8000-0000000000a1';
  const row: InteractiveTicketRow = {
    id,
    changeRequestId: CR_ID,
    phaseId: null,
    activityType: 'phase_planner',
    activityRecordId: RECORD_ID,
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
  };
  harness.store.interactiveTickets.set(id, row);
  const now = new Date();
  harness.store.activityRecords.set(RECORD_ID, {
    id: RECORD_ID,
    changeRequestId: CR_ID,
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
  setProjectedControlFixture(harness.store, CR_ID, {
    status: 'blocked',
    stepIndex: 5,
    activityType: row.activityType,
    park: { kind: 'verdict_wait', sourceRef: { kind: 'ticket', id }, recordIds: [RECORD_ID] },
  });
  return id;
}

// Resolved per call: the harness registers fresh fakes before every test.
const statusPorts = () => ({
  crStore: getCrStore(),
  crProjection: getCrStateProjection(),
  events: getEventPublisher(),
  crChanges: getCrChangeNotifier(),
  changeRequests: getChangeRequestService(),
});

function changed(harness: TestHarness): { reason: CrChangeReason; phaseId: string | null }[] {
  return harness.store.publishedEvents
    .filter((e) => e.type === 'cr.changed' && e.changeRequestId === CR_ID)
    .map((e) => ({
      reason: (e.data as unknown as CrChangedData).reason,
      phaseId: e.phaseId ?? null,
    }));
}

describe('cr.changed seams', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('project-cr-state', () => {
    it('a stale checkpoint changes no durable state and bumps nothing', async () => {
      seedCr(harness, 'design');
      const prior = harness.store.crProjections.get(CR_ID);
      if (prior === undefined) throw new Error('missing projection fixture');
      const stale = { ...structuredClone(prior.state), seq: prior.seq - 1 };
      await expect(
        makeCrProgressFns(statusPorts()).applyCrChangesFn(
          checkpointInput(prior.state, stale, { correlationId: 'corr-1' }),
        ),
      ).rejects.toMatchObject({ type: 'CrProjectionStale', nonRetryable: true });
      expect(harness.store.crProjections.get(CR_ID)).toEqual(prior);
      expect(changed(harness)).toEqual([]);
      expect(harness.store.changeRequests.get(CR_ID)?.revision).toBe(0);
    });

    it('a new checkpoint bumps after its state event, with the durable state already readable', async () => {
      seedCr(harness, 'design');
      const prior = harness.store.crProjections.get(CR_ID);
      if (prior === undefined) throw new Error('missing projection fixture');
      const state = { ...structuredClone(prior.state), seq: prior.seq + 1 };
      const notifier = getCrChangeNotifier();
      const original = notifier.bump.bind(notifier);
      const seen: number[] = [];
      vi.spyOn(notifier, 'bump').mockImplementation((crId, reason, phaseId) => {
        seen.push(harness.store.crProjections.get(crId)?.seq ?? -1);
        return original(crId, reason, phaseId);
      });
      await makeCrProgressFns(statusPorts()).applyCrChangesFn(
        checkpointInput(prior.state, state, { correlationId: 'corr-1' }),
      );
      expect(seen).toEqual([state.seq]);
      expect(changed(harness)).toEqual([{ reason: 'cr.status', phaseId: null }]);
      const types = harness.store.publishedEvents.map((event) => event.type);
      expect(types.indexOf('cr.state.changed')).toBeLessThan(types.indexOf('cr.changed'));
      expect(harness.store.changeRequests.get(CR_ID)?.revision).toBe(1);
    });
  });

  describe('transition-phase-state', () => {
    it('a phase transition bumps once, through the phase adapter, naming the phase', async () => {
      seedCr(harness, 'implementation');
      const phase = await getPhaseService().create({
        changeRequestId: CR_ID,
        phaseNumber: 1,
        phaseName: 'one',
      });
      harness.store.publishedEvents.length = 0;

      await makeTransitionPhaseStateFn({
        phases: getPhaseService(),
        changeRequests: getChangeRequestService(),
        git: getGitService(),
        planFileStore: getPlanFileStore(),
      })({
        correlationId: 'corr-1',
        phaseId: phase.id,
        expectedFrom: 'pending',
        toStatus: 'in_progress',
      });
      expect(changed(harness)).toEqual([{ reason: 'phase.status', phaseId: phase.id }]);

      // The idempotent retry writes nothing, so it signals nothing.
      await makeTransitionPhaseStateFn({
        phases: getPhaseService(),
        changeRequests: getChangeRequestService(),
        git: getGitService(),
        planFileStore: getPlanFileStore(),
      })({
        correlationId: 'corr-1',
        phaseId: phase.id,
        expectedFrom: 'pending',
        toStatus: 'in_progress',
      });
      expect(changed(harness)).toHaveLength(1);
    });
  });

  describe('reconcile', () => {
    it('bumps once the verdict is projected — a refetch must see deliveredSha', async () => {
      seedRepo(harness);
      seedCr(harness, 'planning');
      seedTicket(harness);
      await getGitService().createWorktree(REPO_ID, CR_ID, BRANCH, 'main');
      // The session's answer as it delivers it: a revision of the attempt in Rogo's store, never a
      // commit on the branch (_plans/cr-lands-as-one-commit.md D3).
      await getProducedDocumentRepository().save(
        CR_ID,
        RECORD_ID,
        RESULT_PATH,
        'VERDICT: completed\n\nLGTM.',
      );

      // What the record looked like at the moment of each bump.
      const notifier = getCrChangeNotifier();
      const original = notifier.bump.bind(notifier);
      const seen: { reason: CrChangeReason; deliveredSha: string | null }[] = [];
      vi.spyOn(notifier, 'bump').mockImplementation((crId, reason, phaseId) => {
        seen.push({
          reason,
          deliveredSha: harness.store.activityRecords.get(RECORD_ID)?.deliveredSha ?? null,
        });
        return original(crId, reason, phaseId);
      });

      const result = await reconcilePendingTickets();
      expect(result).toMatchObject({ scanned: 1, done: 1 });
      expect(harness.store.activityRecords.get(RECORD_ID)?.deliveredSha).not.toBeNull();

      const projected = seen.filter((s) => s.reason === 'verdict.projected');
      expect(projected).toHaveLength(1);
      expect(projected[0]?.deliveredSha).not.toBeNull();
      // …and it is the last word: nothing bumps after it in this seam.
      expect(seen.at(-1)?.reason).toBe('verdict.projected');
    });
  });
});
