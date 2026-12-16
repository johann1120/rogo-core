// Fixtures for a redo's specs (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a): the
// default definitions frozen as a change request records them, activity records filed under the
// step keys the executor writes, and redo requests in each state.

import { crBranch } from '../../src/change-requests/core/deliverables/index.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import {
  hashDefinitions,
  type RecordedDefinition,
} from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { RedoRequest } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { type InMemoryStore, worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';

export function recordedDefinition(): RecordedDefinition {
  const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  return { ...snapshot, hash: hashDefinitions(snapshot) };
}

// The step keys the executor files each step's activities under (`activityStepId`, `stepKey`).
export const KEYS = {
  triage: 'default-cr-1--design_triage/cycle-1',
  design: 'default-cr-2--solution_architect/cycle-1',
  designReview: (cycle = 1) => `default-cr-3--design_review_l1/cycle-${String(cycle)}`,
  designRevise: (cycle: number) => `default-cr-3--solution_architect/cycle-${String(cycle)}`,
  // The detailed design and its gate (_plans/mvp-rework/07-design-split.md): every step after
  // them is two further on — and one back since the planning triage left the table, the planner
  // at 6 (_plans/mvp-rework/08-planner.md).
  detailedDesign: 'default-cr-4--detailed_design/cycle-1',
  detailedDesignReview: (cycle = 1) =>
    `default-cr-5--detailed_design_review_l1/cycle-${String(cycle)}`,
  plan: 'default-cr-6--release_planner/cycle-1',
  planReview: (cycle = 1) => `default-cr-7--plan_review_l1/cycle-${String(cycle)}`,
  phase: (n: number, step: number, type: string, cycle = 1) =>
    `phase-${String(n)}--default-phase-${String(step)}--${type}/cycle-${String(cycle)}`,
  finalReview: 'default-cr-9--cr_reviewer/cycle-1',
} as const;

const T0 = Date.parse('2026-09-29T09:00:00.000Z');
export const at = (minutes: number): Date => new Date(T0 + minutes * 60_000);

export function record(
  id: string,
  stepKey: string,
  minutes: number,
  over: Partial<ActivityRecordRow> = {},
): ActivityRecordRow {
  const activityType = /--([a-z0-9_]+)\/cycle-\d+$/.exec(stepKey)?.[1] ?? 'unknown';
  return {
    id,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType,
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { activityType, stepKey },
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    headAtStart: null,
    startedAt: at(minutes),
    completedAt: at(minutes),
    createdAt: at(minutes),
    updatedAt: at(minutes),
    ...over,
  };
}

export function redoRequest(over: Partial<RedoRequest> = {}): RedoRequest {
  return {
    id: 'redo-1',
    changeRequestId: 'cr-1',
    number: 1,
    stepIndex: 2,
    phaseId: null,
    stepKey: 'default-cr-2--',
    label: 'Solution design',
    instructions: null,
    updateBase: false,
    replaces: {},
    requestedBy: 'auth0|operator',
    requestedAt: at(0),
    headBefore: null,
    resetTo: null,
    baseAfter: null,
    conflict: null,
    phasesSupersededAt: null,
    appliedAt: null,
    outcome: null,
    reason: null,
    executionId: null,
    ...over,
  };
}

// The one redo (`CrRecovery.redoFrom`, _plans/one-redo-always-available.md) refuses a step whose
// steps before it did not finish. A fixture checkpoint leaves every step but the one it is on
// `pending`; this finishes the CR steps before that one, and inside a phase the phase's steps
// before the one it is on — skipped, which needs no delivery record — as a run that reached it
// leaves them.
export function finishStepsBefore(store: InMemoryStore, crId: string): void {
  const projection = store.crProjections.get(crId);
  if (projection === undefined) throw new Error(`no checkpoint for ${crId}`);
  const { crStepIndex, phaseId, phaseStepIndex } = projection.state.position;
  for (const [key, step] of Object.entries(projection.state.steps)) {
    const before = key.startsWith('cr/')
      ? step.stepIndex < crStepIndex
      : phaseId !== null && key.startsWith(`phase:${phaseId}/`) && step.stepIndex < phaseStepIndex;
    if (before) step.status = 'skipped';
  }
}

// The run the change request's workflow is on: what the redo preview names as `runId`, and what
// the CR page sends back as the redo's `expectedRunId`.
export function currentRunId(store: InMemoryStore, crId: string): string {
  const run = store.workflowRuns?.get(`cr-${crId}`);
  if (run === undefined) throw new Error(`no workflow run for ${crId}`);
  return run.runId;
}

// What a change request seeded straight into the store lacks for a redo (`redoFrom` and its
// preview refuse without it): a workflow run, a worktree with a commit on it, and the steps before
// the one it is on finished.
export async function makeRedoable(store: InMemoryStore, crId: string): Promise<void> {
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) throw new Error(`no change request ${crId}`);
  store.workflowRuns ??= new Map();
  if (!store.workflowRuns.has(`cr-${crId}`)) {
    store.workflowRuns.set(`cr-${crId}`, {
      runId: `run-${crId}`,
      status: 'running',
      generation: null,
      restartOf: null,
    });
  }
  const key = worktreeKey(cr.repositoryId, crId);
  if (!store.worktrees.has(key)) {
    await getGitService().createWorktree(
      cr.repositoryId,
      crId,
      crBranch(cr.crNumber, cr.slug),
      'main',
    );
  }
  const worktree = store.worktrees.get(key);
  if (worktree !== undefined) worktree.headSha ??= 'c'.repeat(40);
  finishStepsBefore(store, crId);
}
