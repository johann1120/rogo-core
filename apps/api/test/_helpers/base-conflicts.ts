import { setCrFixtureStatus } from './cr-fixture-status.js';
import { installStoredCrFixture } from './projected-cr-fixture.js';
// A stored merge conflict for a spec (_plans/merge-conflict-with-main.md): a CR with a commit,
// develop moved on origin with a change to the same line and a binary file, and the final review's
// check run on the harness's fakes — which stores the merge conflict and refuses — and the CR
// parked on it, as the gate parks it.

import { randomUUID } from 'node:crypto';

import {
  assertBaseMergeable,
  BaseConflictError,
} from '../../src/change-requests/core/pipeline/base-conflict/index.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import {
  getGitService,
  type MergeConflictFile,
} from '../../src/shared/core/ports/GitService.port.js';
import { seedChangeRequest, TEST_IDS, type TestHarness } from '../integration/_setup.js';
import { createCrWithBranch } from './change-requests.js';
import { recordedFinalReviewDefinition } from './final-review-gate.js';

export interface StoredMergeConflict {
  crId: string;
  id: string;
  head: string;
  tip: string;
}

// What a picker conflict and a binary file look like to the fake's merge, between `head` and
// `tip`: the conflicts every spec below decides.
export function pickerConflicts(head: string, tip: string): MergeConflictFile[] {
  const picker: MergeConflictFile = {
    path: 'src/picker.ts',
    kind: 'content',
    oursPath: null,
    theirsPath: null,
    base: 'export const picker = 1;\n',
    ours: 'export const picker = 3;\n',
    theirs: 'export const picker = 2;\n',
    marked:
      `// the picker\n<<<<<<< ${head}\nexport const picker = 3;\n||||||| 1234567\nexport const picker = 1;\n` +
      `=======\nexport const picker = 2;\n>>>>>>> ${tip}\nexport default picker;\n`,
  };
  return [
    picker,
    {
      ...picker,
      path: 'logo.png',
      kind: 'binary',
      base: null,
      ours: 'ours-png',
      theirs: 'theirs-png',
      marked: null,
    },
  ];
}

export interface ParkedMergeConflict {
  crId: string;
  // The merge conflict, the record it refused, the CR's head and the target's tip.
  id: string;
  recordId: string;
  head: string;
  tip: string;
  worktreePath: string;
  branch: string;
  // The conflicted redo, when the merge conflict came from one.
  redoId: string | null;
}

export interface ParkedMergeConflictOptions {
  // From a redo's update that conflicted, instead of the final review's check; `inPhase` puts the
  // refused step inside a phase (the workflow ran the phases step again before it refused).
  redo?: { inPhase?: string } | undefined;
}

// Where the refusal lands: the final review's gate, a redo of the design, or the first step of a
// phase the workflow ran again.
interface Refused {
  activityType: string;
  stepIndex: number;
  phaseId: string | null;
}

function refusedAt(options: ParkedMergeConflictOptions): Refused {
  if (options.redo === undefined)
    // The final review: step 9 since the detailed design and its gate (mvp-rework 07) and the
    // planning triage's retirement from the table (08).
    return { activityType: 'cr_reviewer', stepIndex: 9, phaseId: null };
  const inPhase = options.redo.inPhase;
  return inPhase === undefined
    ? { activityType: 'solution_architect', stepIndex: 2, phaseId: null }
    : { activityType: 'developer', stepIndex: 1, phaseId: inPhase };
}

// The record the check refused, filed as the executor files it.
function seedRefused(h: TestHarness, crId: string, where: Refused): string {
  const { activityType, phaseId } = where;
  const id = randomUUID();
  const at = new Date(Date.now() - 5000);
  const stepKey =
    phaseId === null
      ? `default-cr-${String(where.stepIndex)}--${activityType}/cycle-1`
      : `phase-1--default-phase-${String(where.stepIndex)}--${activityType}/cycle-1`;
  h.store.activityRecords.set(id, {
    id,
    changeRequestId: crId,
    phaseId,
    activityType,
    agentId: null,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { activityType, stepKey },
    outputData: null,
    errorMessage: 'Merge conflict with develop',
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
  });
  return id;
}

// The park the refusal ends in, as the gate (or the phase) writes it.
async function park(
  h: TestHarness,
  crId: string,
  reason: string,
  where: { stepIndex: number; phaseId: string | null; activityType: string | null },
): Promise<void> {
  await setCrFixtureStatus(
    h.store,
    crId,
    'blocked',
    `step ${String(where.stepIndex)} blocked: ${reason}`,
  );
  const occurredAt = new Date(Date.now() + 2000);
  h.store.eventLog.push({
    id: randomUUID(),
    eventType: 'cr.blocked',
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt,
    // A park inside a phase is the phase's event.
    entityType: where.phaseId === null ? 'change_request' : 'implementation_phase',
    entityId: where.phaseId ?? crId,
    eventData: {
      stepIndex: where.stepIndex,
      activityType: where.activityType,
      blockKind: 'error',
      reason,
      // A gate's park names its producer; a step's names the activity.
      ...(where.activityType === null && { gate: { phaseId: null, producer: 'cr_reviewer' } }),
    },
    createdAt: occurredAt,
  });
}

/**
 * A change request parked on a merge conflict, as the harness's real seam leaves it: its branch
 * with a commit, develop moved on origin with the same line changed the other way and a binary
 * file, the check run for a failed record (the final review's, or a redo's refused step), and
 * the park that names that record — so the snapshot binds the merge conflict to it.
 */
export async function parkedMergeConflict(
  h: TestHarness,
  options: ParkedMergeConflictOptions = {},
): Promise<ParkedMergeConflict> {
  const git = getGitService() as FakeGitService;
  const crs = getChangeRequestService();
  const seeded = await seedChangeRequest(h, {
    title: 'Rename the picker',
    requirements: '# Rename the picker\n',
  });
  await crs.recordDefinition(seeded.id, recordedFinalReviewDefinition());
  const cr = await crs.cutBranch(seeded.id);
  if (cr.worktreePath === null || cr.featureBranchName === null) throw new Error('no worktree');
  await git.writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 3;\n');
  const { sha: head } = await git.commitAll(cr.worktreePath, 'the CR’s picker');
  if (head === null) throw new Error('nothing committed');
  await setCrFixtureStatus(
    h.store,
    cr.id,
    options.redo === undefined ? 'final_review' : 'implementation',
  );
  const tip = git.landOnOrigin(
    TEST_IDS.repositoryId,
    'develop',
    'fix(web): the picker the other way',
  );
  git.conflicted = pickerConflicts(head, tip);

  let redoId: string | null = null;
  const where = refusedAt(options);
  if (options.redo !== undefined) {
    const design = options.redo.inPhase === undefined;
    const redo = await getRedoRequests().create({
      changeRequestId: cr.id,
      stepIndex: design ? 2 : 8,
      phaseId: null,
      stepKey: design ? 'default-cr-2--' : 'default-cr-8--',
      label: design ? 'Solution design' : 'The implementation',
      instructions: 'Take develop’s picker in.',
      updateBase: true,
      replaces: {},
      requestedBy: 'auth0|ada',
    });
    await getRedoRequests().stamp(redo.id, {
      resetTo: head,
      outcome: 'update_conflicted',
      conflict: ['src/picker.ts', 'logo.png'],
      reason: 'Update from main conflicted in src/picker.ts, logo.png',
    });
    redoId = redo.id;
  }
  const recordId = seedRefused(h, cr.id, where);
  const refused = await assertBaseMergeable({
    changeRequestId: cr.id,
    activityRecordId: recordId,
    activityType: where.activityType,
    check: options.redo === undefined,
  }).then(
    () => null,
    (error: unknown) => error,
  );
  if (!(refused instanceof BaseConflictError)) throw new Error('the check did not refuse');
  const gate = options.redo === undefined;
  await park(
    h,
    cr.id,
    gate ? `cr_reviewer produced no verdict: ${refused.message}` : refused.message,
    {
      stepIndex: where.stepIndex,
      phaseId: where.phaseId,
      // A gate's park names no activity: its record is found by the gate's types.
      activityType: gate ? null : where.activityType,
    },
  );
  installStoredCrFixture(h.store, cr.id);
  return {
    crId: cr.id,
    id: refused.baseConflictId,
    recordId,
    head,
    tip,
    worktreePath: cr.worktreePath,
    branch: cr.featureBranchName,
    redoId,
  };
}

export async function storedMergeConflict(h: TestHarness): Promise<StoredMergeConflict> {
  const git = getGitService() as FakeGitService;
  const repo = TEST_IDS.repositoryId;
  const cr = await createCrWithBranch(
    { repositoryId: repo, title: 'Rename the picker', requirements: '# Rename the picker\n' },
    'tester',
  );
  const definition = recordedFinalReviewDefinition();
  // The gate cr_reviewer reviews under (its producer is `developer` since
  // final-review-sends-fixes-to-developer 3.1).
  const review = definition.cr.steps.find(
    (step) =>
      step.kind === 'gate_cycle' && step.config.validatorActivityTypes.includes('cr_reviewer'),
  );
  if (review === undefined) throw new Error('fixture has no final-review gate');
  await getChangeRequestService().recordDefinition(cr.id, definition);
  if (cr.worktreePath === null) throw new Error('no worktree');
  await git.writeFile(cr.worktreePath, 'src/picker.ts', 'export const picker = 3;\n');
  const { sha: head } = await git.commitAll(cr.worktreePath, 'the CR’s picker');
  if (head === null) throw new Error('nothing committed');
  const tip = git.landOnOrigin(repo, 'develop', 'fix(web): the picker the other way');
  const picker: MergeConflictFile = {
    path: 'src/picker.ts',
    kind: 'content',
    oursPath: null,
    theirsPath: null,
    base: 'export const picker = 1;\n',
    ours: 'export const picker = 3;\n',
    theirs: 'export const picker = 2;\n',
    marked:
      `<<<<<<< ${head}\nexport const picker = 3;\n||||||| 1234567\nexport const picker = 1;\n` +
      `=======\nexport const picker = 2;\n>>>>>>> ${tip}\n`,
  };
  git.conflicted = [
    picker,
    {
      ...picker,
      path: 'logo.png',
      kind: 'binary',
      base: null,
      ours: null,
      theirs: null,
      marked: null,
    },
  ];
  const recordId = seedRefused(h, cr.id, {
    activityType: 'cr_reviewer',
    stepIndex: review.stepIndex,
    phaseId: null,
  });
  const refused = await assertBaseMergeable({
    changeRequestId: cr.id,
    activityRecordId: recordId,
    activityType: 'cr_reviewer',
    check: true,
  }).then(
    () => null,
    (error: unknown) => error,
  );
  if (!(refused instanceof BaseConflictError)) throw new Error('the check did not refuse');
  await park(h, cr.id, `cr_reviewer produced no verdict: ${refused.message}`, {
    stepIndex: review.stepIndex,
    phaseId: null,
    activityType: null,
  });
  installStoredCrFixture(h.store, cr.id);
  return { crId: cr.id, id: refused.baseConflictId, head, tip };
}
