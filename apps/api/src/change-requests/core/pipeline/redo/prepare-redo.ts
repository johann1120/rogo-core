import { refreshParallelWork } from '../parallel-work-section.js';
// A redo, prepared once, by the workflow (_plans/initiatives-and-epics/detailed-design-stage4.md,
// decision 9 and 9a "Prepared once: `prepareRedo`"). `applyRedo` and the phase's own redo call it
// after the open tickets are cancelled and before the step index moves, so the replaced step has
// unwound and no redone step has started: no activity of the replaced step can take the request,
// and the parallel validators of an L2 gate never see it.
//
// It takes the change request's newest request that is not applied and matches the signal's
// step and phase, and:
//   1. finds the reset point (`reset-point.ts`);
//   2. keeps the old head under `refs/rogo/redo/cr-<n>/<number>` and in `headBefore`, each only
//      when absent, so a retry never keeps a head it already reset;
//   3. resets to the reset point, cleans, and force-pushes the CR's own branch with the kept head
//      as the lease;
//   4. when asked, updates from main with a merge commit; a conflict aborts it, leaves the branch
//      at the reset point and records `update_conflicted` with the files;
//   5. for a CR-level redo at or before the phases step, supersedes the phases;
//   6. marks the request applied.
// A redo from the definition's first step — a restart — starts the change request over instead of
// 1, 3 and 4 (_plans/conversation-windows-and-detail-level.md Phase 6, `startOver`): the worktree
// reset to `origin/<target>`'s head and cleaned, its brief and intake documents carried onto it,
// the base recorded, and nothing pushed until the run's first commit, which is forced over the
// head origin has (`pushLeaseRef`).
// Each part checks its own stamp, so a retry after a crash does the rest and nothing twice. It
// runs as a system activity (retried without limit), so what repeating cannot fix — the lease
// refused, no base on origin — is recorded on the request, and the executor refuses the next
// step with it, rather than thrown.
//
// A request whose update conflicted is completed later, once a person has merged its merge
// conflict (_plans/merge-conflict-with-main.md 4.3): `completeConflictedRedo` does what 4–6
// would have, through the same stamps (`supersedePhasesOnce`, `markApplied`).

import { getLogger } from '../../../../logger.js';
import type { IRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import {
  type IGitService,
  LeaseRefusedError,
  pushLeaseRef,
} from '../../../../shared/core/ports/GitService.port.js';
import { crDocsDirRel } from '../../deliverables/index.js';
import type { ActivityRecordRow } from '../../domain/activity-record.js';
import type { RecordedDefinition } from '../../domain/definition-snapshot.js';
import { gitLimitsForCr } from '../../domain/git-limits.js';
import { currentRunRecordsOf } from '../../domain/run-history-scope.js';
import type { IActivityRecordRepository } from '../../ports/ActivityRecordRepository.port.js';
import type { IChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { getCrFolderExport, type ICrFolderExport } from '../../ports/CrFolderExport.port.js';
import type { IPhaseService, RedoPhaseEffects } from '../../ports/PhaseService.port.js';
import type {
  IRedoRequests,
  RedoOutcome,
  RedoRequest,
  RedoStamp,
} from '../../ports/RedoRequests.port.js';
import { getRequestFiles } from '../../ports/RequestFiles.port.js';
import type { IRunHistory } from '../../ports/RunHistory.port.js';
import { StaleRedoPhaseEffectsError } from './phase-effects.js';
import {
  findResetPoint,
  headRecordOf,
  intakeHeadOf,
  isAncestor,
  latestRun,
  resetCandidates,
  runBoundaries,
  stepKeyOf,
} from './reset-point.js';
import {
  crTarget,
  phaseNumbersOf,
  phaseTarget,
  type RedoTarget,
  replayedSteps,
  startsOver,
  supersedesPhases,
} from './target.js';

const REASON_MAX = 600;

export interface PrepareRedoInput {
  clearStepPrefixes?: string[];
  keepRunWhenApplied?: boolean;
  changeRequestId: string;
  stepIndex: number;
  phaseId: string | null;
  // v9's exact canonical clearing result, captured before any awaited cleanup.
  phaseEffects?: RedoPhaseEffects;
}

export interface PrepareRedoDeps {
  requests: IRedoRequests;
  git: IGitService;
  phases: Pick<IPhaseService, 'findById' | 'supersedeAll' | 'applyRedoEffects'>;
  changeRequests: Pick<IChangeRequestService, 'findById' | 'readDefinition' | 'recordBaseSha'>;
  repositories: Pick<IRepositoryService, 'findById'>;
  records: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  // Run history: the heads and phase numbers come from the current run's records only
  // (activity-data-model 5.1), so an earlier run never names a reset point. Absent keeps every
  // record (a caller without run history).
  runs?: Pick<IRunHistory, 'currentRun' | 'runs'>;
  crChanges: Pick<ICrChangeNotifier, 'bump'>;
  // Where the CR folder is written from the store after a reset (git no longer restores it,
  // _plans/cr-lands-as-one-commit.md D4). Absent: the wired exporter.
  folder?: Pick<ICrFolderExport, 'materialize'>;
}

export interface PrepareRedoResult {
  // 'none': no request matches (a redo sent without one, as before 9a); nothing is done.
  outcome: RedoOutcome | 'none';
  number: number | null;
}

// Where the old head is kept: one ref per request, under the CR's number, in the repository's
// clone every CR of it shares.
export function redoRef(crNumber: number, requestNumber: number): string {
  return `refs/rogo/redo/cr-${String(crNumber)}/${String(requestNumber)}`;
}

function pendingRequest(
  requests: readonly RedoRequest[],
  input: PrepareRedoInput,
): RedoRequest | null {
  const matching = requests.filter(
    (r) =>
      r.appliedAt === null &&
      r.outcome !== 'superseded' &&
      r.stepIndex === input.stepIndex &&
      r.phaseId === input.phaseId,
  );
  return matching.toSorted((a, b) => a.number - b.number).at(-1) ?? null;
}

// The activity the redo's target step runs (a gate cycle's producer), or null.
function targetActivityType(on: {
  definition: RecordedDefinition;
  target: RedoTarget;
}): string | null {
  const target = on.definition.cr.steps.find((step) => step.stepIndex === on.target.stepIndex);
  if (target?.kind === 'activity') return target.activityType;
  if (target?.kind === 'gate_cycle') return target.config.producerActivityType;
  return null;
}

// A CR-level redo of a design step: the parallel work it read is refreshed.
function redoesADesign(on: { definition: RecordedDefinition; target: RedoTarget }): boolean {
  if (on.target.phaseId !== null) return false;
  const type = targetActivityType(on);
  return type === 'solution_architect' || type === 'detailed_design' || type === 'design_triage';
}

function clearOf(input: PrepareRedoInput): {
  clear: NonNullable<RedoStamp['clear']>;
  clearApplied: RedoStamp['clear'];
} {
  const phaseIds = [...(input.phaseEffects?.supersededPhaseIds ?? [])];
  const clear = {
    prefixes: input.clearStepPrefixes ?? [],
    recordIds: [],
    ...(phaseIds.length > 0 && { phaseIds }),
  };
  return { clear, clearApplied: input.keepRunWhenApplied === true ? undefined : clear };
}

export async function prepareRedo(
  input: PrepareRedoInput,
  deps: PrepareRedoDeps,
): Promise<PrepareRedoResult> {
  const all = await deps.requests.list(input.changeRequestId);
  let request =
    input.phaseEffects === undefined
      ? pendingRequest(all, input)
      : (all.find((row) => row.id === input.phaseEffects?.owner.requestId) ?? null);
  if (input.phaseEffects !== undefined && request === null) throw new StaleRedoPhaseEffectsError();
  if (request === null) return { outcome: 'none', number: null };
  // Canonical suffix clearing already selected these identities. Apply it even when a
  // target-base conflict stops the git preparation; resynthesis must never reuse old rows.
  // The durable stamp also fences retries after the retained phases have progressed again.
  if (input.phaseEffects !== undefined)
    request = await deps.phases.applyRedoEffects(input.changeRequestId, input.phaseEffects);
  const done = { number: request.number };
  if (request.appliedAt !== null) return { outcome: request.outcome ?? 'applied', ...done };
  // Decided on an earlier attempt: a conflict, or a failure after the old head was kept.
  if (request.outcome === 'update_conflicted') return { outcome: 'update_conflicted', ...done };
  if (request.outcome === 'failed' && request.headBefore !== null) {
    return { outcome: 'failed', ...done };
  }

  const records = await currentRunRecordsOf(input.changeRequestId, {
    records: deps.records,
    history: deps.runs,
  });
  const { clear, clearApplied } = clearOf(input);
  const on = await branchOf(request, deps);
  if (on === null) {
    // No branch or no worktree: nothing on disk to reset. The step runs as before 9a.
    await deps.requests.stamp(request.id, {
      appliedAt: new Date(),
      outcome: 'applied',
      ...(clearApplied && { clear: clearApplied }),
      reason: 'no worktree: the branch was not reset',
    });
    return { outcome: 'applied', ...done };
  }

  // 2. The old head, kept before anything moves it.
  const headBefore = await deps.requests.keepHeadBefore(request.id, on.head);
  await deps.git.keepRef(on.cr.repositoryId, redoRef(on.cr.crNumber, request.number), headBefore);

  // 1, 3 and 4: the reset, then the update from main — or, from the first step, the start over on
  // the target branch's head. Either can stop the redo on the record.
  const stop = startsOver(on.definition, on.target)
    ? await startOver(request, all, on, headBefore, deps, records)
    : ((await resetBranch(request, all, on, headBefore, deps, records)) ??
      (await updateFromMain(request, on, deps)));
  if (stop !== null) {
    await deps.requests.stamp(request.id, {
      ...stop.stamp,
      ...(stop.outcome === 'update_conflicted' && { clear }),
    });
    await deps.crChanges.bump(on.cr.id, 'redo.prepared');
    getLogger().info(
      { redoNumber: request.number, headBefore, outcome: stop.outcome, reason: stop.stamp.reason },
      'redo.prepared',
    );
    return { outcome: stop.outcome, ...done };
  }

  // 5. The phases, once.
  await supersedePhasesOnce(request, on, deps);

  await getRequestFiles().place({
    ...on.cr,
    worktreePath: await deps.git.resolveWorktreePath(on.cr.repositoryId, on.cr.id),
  });
  if (redoesADesign(on)) await refreshParallelWork(on.cr);

  // 6. Applied.
  await markApplied(request, on.cr.id, deps, clearApplied);
  getLogger().info({ redoNumber: request.number, headBefore, outcome: 'applied' }, 'redo.prepared');
  return { outcome: 'applied', ...done };
}

// 5: a CR-level redo at or before the phases step supersedes the phases, once — the stamp says
// it was done.
export async function supersedePhasesOnce(
  request: RedoRequest,
  on: { cr: Pick<ChangeRequest, 'id'>; definition: RecordedDefinition; target: RedoTarget },
  deps: { phases: Pick<IPhaseService, 'supersedeAll'>; requests: IRedoRequests },
): Promise<void> {
  if (!supersedesPhases(on.definition, on.target) || request.phasesSupersededAt !== null) return;
  await deps.phases.supersedeAll(on.cr.id);
  await deps.requests.stamp(request.id, { phasesSupersededAt: new Date() });
}

// 6: the request applied — `blockingRedo` no longer refuses, and the redone step's first cycle
// gets its instructions (`redoInstructionsFor`).
export async function markApplied(
  request: RedoRequest,
  changeRequestId: string,
  deps: Pick<PrepareRedoDeps, 'requests' | 'crChanges'>,
  clear?: RedoStamp['clear'],
): Promise<void> {
  await deps.requests.stamp(request.id, {
    appliedAt: new Date(),
    outcome: 'applied',
    ...(clear && { clear }),
  });
  await deps.crChanges.bump(changeRequestId, 'redo.prepared');
}

export interface ConflictedRedoMerge {
  // The target branch's sha the merge took in: the request's `baseAfter`.
  baseAfter: string;
  // The workflow already ran the phases step again after the redo (its first refused step was
  // inside a phase): the phases it synthesized are the redo's own, and step 5 is left out.
  phasesRerun: boolean;
}

// A redo whose update from main conflicted, once a person merged its merge conflict
// (merge-conflict-with-main 4.3): what steps 4–6 would have done — the base stamped, the phases
// superseded when the redo supersedes them and the workflow has not already done so, the
// request applied. Each part checks its own stamp, so a repeat does the rest and nothing twice.
export async function completeConflictedRedo(
  request: RedoRequest,
  merged: ConflictedRedoMerge,
  deps: Pick<PrepareRedoDeps, 'requests' | 'changeRequests' | 'crChanges'> & {
    phases: Pick<IPhaseService, 'findById' | 'supersedeAll'>;
  },
): Promise<void> {
  if (request.appliedAt !== null) return;
  if (request.baseAfter === null) {
    await deps.requests.stamp(request.id, { baseAfter: merged.baseAfter });
  }
  if (!merged.phasesRerun) {
    const definition = await deps.changeRequests.readDefinition(request.changeRequestId);
    if (!definition) {
      throw new Error(`change request ${request.changeRequestId} has no recorded definition`);
    }
    const target = await targetOf(request, definition, deps);
    await supersedePhasesOnce(
      request,
      { cr: { id: request.changeRequestId }, definition, target },
      deps,
    );
  }
  await markApplied(request, request.changeRequestId, deps);
}

// What the redo works on: the change request, its frozen definition, the step it lands on, its
// branch and the worktree's head. Null when there is no branch or no worktree to reset.
interface OnBranch {
  cr: ChangeRequest;
  definition: RecordedDefinition;
  target: RedoTarget;
  repoUrl: string;
  branch: string;
  head: string;
}

// Where the redo stops, and what the request records for it.
interface Stop {
  outcome: 'failed' | 'update_conflicted';
  stamp: RedoStamp;
}

function failed(reason: string): Stop {
  return { outcome: 'failed', stamp: { outcome: 'failed', reason: reason.slice(0, REASON_MAX) } };
}

async function branchOf(request: RedoRequest, deps: PrepareRedoDeps): Promise<OnBranch | null> {
  const cr = await deps.changeRequests.findById(request.changeRequestId);
  if (!cr) throw new Error(`change request ${request.changeRequestId} not found`);
  const definition = await deps.changeRequests.readDefinition(cr.id);
  if (!definition) throw new Error(`change request ${cr.id} has no recorded definition`);
  const repo = await deps.repositories.findById(cr.repositoryId);
  if (!repo) throw new Error(`repository ${cr.repositoryId} not found`);
  const head = await deps.git.worktreeHead(cr.repositoryId, cr.id);
  if (cr.featureBranchName === null || head === null) return null;
  const target = await targetOf(request, definition, deps);
  return { cr, definition, target, repoUrl: repo.repoUrl, branch: cr.featureBranchName, head };
}

// The records of the current run, the steps the redo runs again, and where each one's latest run
// started. The intake sits outside runs and is always among them (a restart carries its head).
function replayOf(all: readonly RedoRequest[], on: OnBranch, records: ActivityRecordRow[]) {
  const steps = replayedSteps(
    on.definition,
    on.target,
    phaseNumbersOf(records.map((r) => stepKeyOf(r))),
  );
  const candidates = resetCandidates(
    steps,
    records.map((r) => headRecordOf(r)),
    runBoundaries(all),
  );
  return { steps, candidates };
}

// 1 and 3: the reset point, the forced push of it over the head origin really has, then the
// reset and clean (_plans/push-failure-and-redo-recovery.md, Phase 2). Done once: a retry finds
// `resetTo` stamped. No reset point, nothing to reset.
//
// The lease is read from origin, never assumed from the worktree: a step whose push dropped left
// origin behind the local head (CR-15, prod 2026-11-04), and a lease of the local head was refused
// for what was only the change request's own commit. Origin at any head the change request had
// is forced over; anything else is someone else's commit, and the redo stops naming it. The point
// is pushed before the worktree moves, so a refused push leaves the branch where it was and a
// retry starts from where things really are.
async function resetBranch(
  request: RedoRequest,
  all: readonly RedoRequest[],
  on: OnBranch,
  headBefore: string,
  deps: PrepareRedoDeps,
  records: ActivityRecordRow[],
): Promise<Stop | null> {
  if (request.resetTo !== null) return null;
  const { candidates } = replayOf(all, on, records);
  const point = await findResetPoint(deps.git, on.cr.repositoryId, candidates, on.head);
  const log = getLogger();
  if (point === null) {
    log.info({ redoNumber: request.number, head: on.head }, 'redo.reset.no_point');
    return null;
  }
  // What origin has now. After a restart whose run has not pushed yet, that is the head the
  // restart left (its push lease), not the kept one.
  await deps.git.ensureBareClone(on.cr.repositoryId, on.repoUrl);
  const lease = await pushLeaseOf(on, headBefore, deps, earlierHeads(all, request));
  if ('outcome' in lease) {
    log.warn({ redoNumber: request.number, branch: on.branch }, 'redo.push_refused');
    return failedReset(lease.stamp.reason ?? '');
  }
  try {
    const gitLimits = await gitLimitsForCr(on.cr.id);
    await deps.git.pushBranch(on.cr.repositoryId, on.repoUrl, on.branch, {
      sha: point.head,
      ...(lease.sha !== null && { forceWithLease: lease.sha }),
      retry: gitLimits.push,
    });
    log.info(
      {
        redoNumber: request.number,
        branch: on.branch,
        before: headBefore,
        onOrigin: lease.sha,
        after: point.head,
      },
      'redo.force_pushed',
    );
  } catch (error) {
    if (!(error instanceof LeaseRefusedError)) throw error;
    log.warn(
      { err: error, redoNumber: request.number, branch: on.branch, lease: lease.sha },
      'redo.push_refused',
    );
    return failedReset(error.message);
  }
  await deps.git.resetWorktree(on.cr.repositoryId, on.cr.id, point.head, { clean: true });
  // The CR folder as the store held it when the redone run began: git keeps none of it.
  const folder = await materializeFolder(on, runStart(records, point.prefix, all), deps);
  log.info(
    {
      redoNumber: request.number,
      branch: on.branch,
      before: on.head,
      after: point.head,
      folder: folder.length,
    },
    'redo.reset',
  );
  await deps.requests.stamp(request.id, { resetTo: point.head });
  return null;
}

// When the latest run of the step under `prefix` began: its first record's moment.
function runStart(
  records: readonly ActivityRecordRow[],
  prefix: string,
  all: readonly RedoRequest[],
): Date | undefined {
  return latestRun(
    records.map((r) => headRecordOf(r)),
    prefix,
    runBoundaries(all),
  )[0]?.createdAt;
}

// The worktree's CR folder written again from the store, as it stood before `asOf`.
async function materializeFolder(
  on: OnBranch,
  asOf: Date | undefined,
  deps: Pick<PrepareRedoDeps, 'git' | 'folder'>,
): Promise<readonly string[]> {
  const { cr } = on;
  return (deps.folder ?? getCrFolderExport()).materialize({
    changeRequestId: cr.id,
    worktreePath: await deps.git.resolveWorktreePath(cr.repositoryId, cr.id),
    crDocsDir: crDocsDirRel(cr.crNumber, cr.slug),
    ...(asOf !== undefined && { asOf }),
  });
}

function failedReset(reason: string): Stop {
  return failed(`the reset could not be pushed: ${reason}`);
}

// The heads earlier redos of the change request kept (`headBefore`): heads it had, so origin at
// one of them, or behind one, holds nothing but its own commits — a redo that failed after
// rewinding the worktree (before Phase 2 of push-failure-and-redo-recovery) left origin ahead of
// the worktree, at a head only the failed request still names.
function earlierHeads(all: readonly RedoRequest[], request: RedoRequest): string[] {
  return all.flatMap((r) => (r.id !== request.id && r.headBefore !== null ? [r.headBefore] : []));
}

// 1, 3 and 4 from the definition's first step (_plans/conversation-windows-and-detail-level.md
// 6.1, 6.2): the change request starts over on its target branch as origin has it now, its intake
// kept. In order: the push lease kept, the worktree reset to `origin/<target>`'s head and cleaned,
// the brief and the intake documents carried onto it (the CR folder as the store held it when the
// first step's latest run began — never a commit, _plans/cr-lands-as-one-commit.md D4), the base
// recorded. Nothing is
// pushed: pushed now, the open pull request would get a head already in its base, which GitHub
// can mark merged. The run's first push is forced over the lease instead (`pushBranch`). There is
// nothing to update from main. Done once: a retry finds `resetTo` stamped. Nothing to carry the
// intake from (`intakeHeadOf`), nothing is reset, as for steps that ran before `head_at_start`.
async function startOver(
  request: RedoRequest,
  all: readonly RedoRequest[],
  on: OnBranch,
  headBefore: string,
  deps: PrepareRedoDeps,
  records: ActivityRecordRow[],
): Promise<Stop | null> {
  if (request.resetTo !== null) return null;
  const { cr } = on;
  await deps.git.ensureBareClone(cr.repositoryId, on.repoUrl);
  const base = await deps.git.headSha(cr.repositoryId, `origin/${cr.targetBranch}`);
  if (base === null) return failed(`origin has no ${cr.targetBranch} to start over on`);
  const { steps, candidates } = replayOf(all, on, records);
  const source = intakeHeadOf(records, candidates, steps[0]);
  const log = getLogger();
  if (source === null) {
    log.info({ redoNumber: request.number, head: on.head }, 'redo.reset.no_point');
    return null;
  }
  const lease = await pushLeaseOf(on, headBefore, deps);
  if ('outcome' in lease) {
    return failed(`the branch could not start over: ${lease.stamp.reason ?? ''}`);
  }
  const from = steps[0] === undefined ? undefined : runStart(records, steps[0].prefix, all);
  if (lease.sha !== null) {
    const kept = await deps.git.keepRef(cr.repositoryId, pushLeaseRef(on.branch), lease.sha);
    log.info({ redoNumber: request.number, branch: on.branch, lease: kept }, 'redo.push_deferred');
  }
  await deps.git.resetWorktree(cr.repositoryId, cr.id, base, { clean: true });
  log.info(
    {
      redoNumber: request.number,
      branch: on.branch,
      before: on.head,
      after: base,
      startsOver: true,
    },
    'redo.reset',
  );
  const carried = await materializeFolder(on, from, deps);
  if (carried.length === 0) {
    return failed(
      `the store holds nothing under ${crDocsDirRel(cr.crNumber, cr.slug)} from before the first step: the brief cannot be carried onto the new base`,
    );
  }
  log.info(
    { redoNumber: request.number, from: source, asOf: from, files: carried.length },
    'redo.intake_carried',
  );
  await deps.changeRequests.recordBaseSha(cr.id, base);
  await deps.requests.stamp(request.id, { resetTo: base, baseAfter: base });
  return null;
}

// The head a forced push is forced over: a lease an earlier restart kept and no push has taken,
// else the head origin has (as the clone last fetched it) — the kept head, or one of its ancestors
// when the worktree made commits it never pushed, or one of the heads earlier redos kept (`known`)
// or their ancestors. Null: origin has no such branch, and the push makes it. Origin holding
// anything else (someone pushed to the branch) stops the redo, naming the commit.
async function pushLeaseOf(
  on: OnBranch,
  headBefore: string,
  deps: Pick<PrepareRedoDeps, 'git'>,
  known: readonly string[] = [],
): Promise<{ sha: string | null } | Stop> {
  const repo = on.cr.repositoryId;
  const onOrigin = await deps.git.headSha(repo, `origin/${on.branch}`);
  if (onOrigin === null) return { sha: null };
  const kept = await deps.git.headSha(repo, pushLeaseRef(on.branch));
  const expected = kept ?? headBefore;
  if (onOrigin === expected) return { sha: onOrigin };
  if (kept === null) {
    for (const own of [headBefore, ...known]) {
      if (await isAncestor(deps.git, repo, onOrigin, own)) return { sha: onOrigin };
    }
  }
  return failed(
    `origin's ${on.branch} is at ${onOrigin.slice(0, 12)}, a commit the change request never had — someone else pushed to it`,
  );
}

// 4: when asked, main merged in with a merge commit, pushed, and the base recorded. Done once: a
// retry finds `baseAfter` stamped. A conflict aborts the merge and leaves the reset point.
async function updateFromMain(
  request: RedoRequest,
  on: OnBranch,
  deps: PrepareRedoDeps,
): Promise<Stop | null> {
  if (!request.updateBase || request.baseAfter !== null) return null;
  const { cr } = on;
  await deps.git.ensureBareClone(cr.repositoryId, on.repoUrl);
  const baseRef = `origin/${cr.targetBranch}`;
  const baseSha = await deps.git.headSha(cr.repositoryId, baseRef);
  if (baseSha === null) return failed(`origin has no ${cr.targetBranch} to update from`);
  const log = getLogger();
  const merged = await deps.git.mergeIntoWorktree(
    cr.repositoryId,
    cr.id,
    baseRef,
    `rogo: update CR-${String(cr.crNumber)} from ${cr.targetBranch} before redo ${String(request.number)}`,
  );
  if (!merged.merged) {
    log.info(
      { redoNumber: request.number, from: baseRef, baseSha, conflicts: merged.conflicts },
      'redo.merge.conflicted',
    );
    return {
      outcome: 'update_conflicted',
      stamp: {
        outcome: 'update_conflicted',
        conflict: merged.conflicts,
        reason: `Update from main conflicted in ${merged.conflicts.join(', ')}`.slice(
          0,
          REASON_MAX,
        ),
      },
    };
  }
  const gitLimits = await gitLimitsForCr(cr.id);
  await deps.git.pushBranch(cr.repositoryId, on.repoUrl, on.branch, {
    retry: gitLimits.push,
  });
  log.info(
    { redoNumber: request.number, branch: on.branch, from: baseRef, baseSha, after: merged.sha },
    'redo.merged_from_base',
  );
  await deps.changeRequests.recordBaseSha(cr.id, baseSha);
  await deps.requests.stamp(request.id, { baseAfter: baseSha });
  return null;
}

async function targetOf(
  request: RedoRequest,
  definition: RecordedDefinition,
  deps: { phases: Pick<IPhaseService, 'findById'> },
): Promise<RedoTarget> {
  if (request.phaseId === null) return crTarget(definition, request.stepIndex);
  const phase = await deps.phases.findById(request.phaseId);
  if (!phase) throw new Error(`phase ${request.phaseId} not found`);
  return phaseTarget(definition, request.stepIndex, phase);
}
