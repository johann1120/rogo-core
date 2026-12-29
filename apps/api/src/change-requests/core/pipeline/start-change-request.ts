// The one way a change request starts (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c): `POST /api/change-requests/:id/start` and
// `ChangeRequestGateway.start` both call this.
//
// A CR arrives with its intake result and starts at design. Its branch is cut
// here, from its base's head of now — a CR created today and started next
// week builds on what merged in between — and the branch gets the brief and
// the intake documents in one commit. Then the definition is frozen on the
// row (what it runs is on record whatever the code says tomorrow), so are its
// settings (`freeze-settings.ts`), and the workflow starts. A draft with no intake result is refused: intake runs
// outside the CR since chunk 4h, so nothing inside it could produce one.
//
// Start is claimed once (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7a): the draft's `started_by` is set by a conditional update before its
// branch is cut, so of two starts at once one cuts the branch and the other is
// refused ALREADY_STARTED, and never removes the winner's worktree. The claim
// is given back only when nothing started: once the workflow was asked for, it
// stays, whatever fails after — but a refusal of the readiness guard in front
// of Temporal (`SystemDownError`) asked nobody, so it gives the claim back too.
// The branch's base commit is recorded (7b), and what the start carries from
// what the CR comes after is kept on the row and written into
// `requirements.md` on every attempt (`carried-section.ts`).
//
// The claim is the start admission's (_plans/functional-areas/
// functional-area-hierarchy.md, 1.13 and 5.3; `StartAdmission.port.ts`): it
// decides, inside one lock per customer, whether the draft is held beside the
// customer's started work, and claims it when it is not — so two overlapping
// starts at once cannot both pass. Held, the start is refused
// `StartRefusedError` `OVERLAP_HELD` (the Dispatcher switched on) or
// `OVERLAP_WARNING` (switched off, and nobody said start it anyway:
// `acknowledged`). An `exempt` start (the dev start routes, cr:test) is
// claimed without a hold.
//
// The start opens the change request's run (_plans/activity-data-model.md 3.1) right before the
// workflow is asked, and hands its number to the workflow (`CrWorkflowInput.run`). `openRun` is
// idempotent by its cause: a first start's repeat finds the run still open, so a start that failed
// before or after Temporal was asked, and is tried again, runs in the same run — which is why a
// failure that gives the claim back leaves the run open. After a stranded reset ended the CR's run
// (`restart-stranded.ts`), the next start opens the next one.

import { randomUUID } from 'node:crypto';
import {
  type Admission,
  getStartAdmission,
} from '../../../dispatch/core/ports/StartAdmission.port.js';
import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { withRunContext } from '../../../run-context.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type RecordedActor } from '../../../shared/core/domain/actor.js';
import {
  AlreadyStartedError,
  ChangeRequestNotFoundError,
  CrNotStartableError,
  NoIntakeResultError,
  SystemDownError,
  WorkflowAlreadyStartedError,
} from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../../shared/core/ports/WorkflowEngine.port.js';
import type { Carried } from '../../../work-tracking/core/domain/carried.js';
import { StartRefusedError } from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { hashDefinitions } from '../domain/definition-snapshot.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getRecordPlacement } from '../ports/RecordPlacement.port.js';
import { getRequestFiles } from '../ports/RequestFiles.port.js';
import { getScopeContextResolver } from '../ports/ScopeContextResolver.port.js';
import { getWorkflowDefinitionService } from '../ports/WorkflowDefinitionService.port.js';
import { statusOf } from '../state/status.js';
import { validatedCrProjection } from '../state/validated-projection.js';
import { flowWiringFor } from './flow-wiring.js';
import { freezeGateValidatorRoles } from './freeze-gate-validator-roles.js';
import { freezeSettings } from './freeze-settings.js';
import { withGateSettings } from './gate-settings.js';
import { intakeRecordOf, materialise } from './intake-result-writer.js';
import { CrProjectionUnavailableError } from './read-cr-state-view.js';
import { writeRequirements } from './requirements-writer.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

export interface StartOptions {
  // Who starts it: recorded as `started_by`.
  by: RecordedActor;
  // What it carries from what it comes after; nothing when it comes after nothing.
  carried?: Carried;
  // A person said start it anyway: with the Dispatcher switched off, an overlap lets it start.
  acknowledged?: boolean;
  // No hold applies (the dev start routes, cr:test); it is still claimed.
  exempt?: boolean;
}

// In the change request's frame (run-logging 0.3).
export function startChangeRequest(
  changeRequestId: string,
  options: StartOptions,
): Promise<{ workflowId: string; correlationId: string }> {
  return withRunContext({ changeRequestId }, () => start(changeRequestId, options));
}

async function start(
  changeRequestId: string,
  options: StartOptions,
): Promise<{ workflowId: string; correlationId: string }> {
  const crs = getChangeRequestService();
  const records = getActivityRecordRepository();
  const cr = await crs.findById(changeRequestId);
  if (!cr) throw new ChangeRequestNotFoundError(changeRequestId);
  const projection = await getCrStateReader().read(cr.id);
  if (projection === null) throw new CrProjectionUnavailableError(cr.id);
  const state = validatedCrProjection(cr.id, projection);
  if (state.lifecycle.kind !== 'draft') throw new CrNotStartableError(cr.id, statusOf(state));
  if ((cr.startedBy ?? null) !== null) throw new AlreadyStartedError(cr.id);

  if ((await intakeRecordOf(records, cr.id)) === null) throw new NoIntakeResultError(cr.id);

  const by = actorId(options.by);
  // Admitted, it is claimed for `by`; a claim another start took rejects ALREADY_STARTED.
  const admission = await getStartAdmission().admit(
    cr.id,
    {
      by,
      acknowledged: options.acknowledged === true,
      exempt: options.exempt === true,
    },
    ROGO,
  );
  if (!admission.admitted) {
    getLogger().info(
      { by, code: admission.code, reason: admission.reason, waitsFor: admission.waitsFor },
      'cr.start.refused',
    );
    throw new StartRefusedError(admission.code, refusalMessage(admission), undefined, {
      reason: admission.reason,
      waitsFor: admission.waitsFor,
    });
  }
  let workflowAsked = false;
  try {
    const prepared = await prepareBranch(cr, options.carried ?? [], options.by);
    const scopeContext = await getScopeContextResolver().resolve(prepared.id);
    // Phase 6 — the definition is code; freeze THIS CR's copy on its row before
    // the workflow starts. The hash travels in the input; redo compares.
    const definitions = getWorkflowDefinitionService();
    const settings = await freezeSettings(prepared.id, prepared.repositoryId);
    const tables = {
      cr: freezeGateValidatorRoles(await definitions.resolveDefault('cr')),
      phase: freezeGateValidatorRoles(await definitions.resolveDefault('phase')),
    };
    const flows = await flowWiringFor([tables.cr, tables.phase], {
      repositoryId: prepared.repositoryId,
      changeRequestId: prepared.id,
    });
    const snapshot = {
      cr: withGateSettings(tables.cr, settings, flows),
      phase: withGateSettings(tables.phase, settings, flows),
    };
    const definitionHash = hashDefinitions(snapshot);
    await crs.recordDefinition(prepared.id, { ...snapshot, hash: definitionHash });

    // Opened before Temporal is asked; a retry of this start finds it (see the header).
    const run = await getRecordPlacement().openRun({
      changeRequestId: prepared.id,
      cause: { kind: 'start' },
      startedBy: by,
    });

    const correlationId = randomUUID();
    workflowAsked = true;
    const { workflowId } = await getWorkflowEngine()
      .startCrWorkflow({
        changeRequestId: prepared.id,
        run: run.number,
        // A draft a stranded reset left continues past the generations its kept facts used
        // (activity-data-model Phase 6, `resetStrandedToDraft`); every other draft is at 0 and
        // starts as a first run always has, with no generation.
        ...(state.generation > 0 && { generation: state.generation }),
        correlationId,
        definition: snapshot.cr,
        phaseDefinition: snapshot.phase,
        definitionHash,
        scopeContext,
        settings,
        // The stop point the admission gave it (_plans/mvp-rework/10-cr-orchestration.md), claimed
        // on the row with the start.
        ...(admission.stopAfter !== undefined && { stopAfter: admission.stopAfter }),
        ...(admission.stopSource !== undefined && { stopSource: admission.stopSource }),
      })
      .catch((error: unknown) => {
        // Temporal runs it already: someone started it first.
        throw error instanceof WorkflowAlreadyStartedError
          ? new AlreadyStartedError(prepared.id)
          : error;
      });
    // The workflow's correlation id is its own: the start ran under the request's.
    getLogger().info(
      {
        workflowId,
        workflowCorrelationId: correlationId,
        definitionHash,
        run: run.number,
        by,
        ...(admission.stopAfter !== undefined && { stopAfter: admission.stopAfter }),
        ...(admission.stopSource !== undefined && { stopSource: admission.stopSource }),
      },
      'cr.start.workflow_started',
    );
    // The definition snapshot landed and the workflow exists: a draft page
    // watching this CR flips to the pipeline surface on its next refetch.
    await getCrChangeNotifier().bump(prepared.id, 'cr.started');
    return { workflowId, correlationId };
  } catch (error) {
    // Nothing started: the claim goes back, so a retry can take it. The readiness guard in front
    // of Temporal refuses before Temporal is asked, so its refusal started nothing either.
    const released = !workflowAsked || error instanceof SystemDownError;
    getLogger().warn({ err: error, workflowAsked, claimReleased: released }, 'cr.start.failed');
    if (released) await crs.releaseStart(cr.id, by);
    throw error;
  }
}

// Cuts the branch when it has none and records its base; then writes the brief with what it
// carries and the intake documents into Rogo's store and the worktree, on every attempt — never a
// commit (_plans/cr-lands-as-one-commit.md 1.1): a start retried after its branch was cut writes
// the same files again.
async function prepareBranch(
  draft: ChangeRequest,
  carried: Carried,
  by: RecordedActor,
): Promise<ChangeRequest> {
  const crs = getChangeRequestService();
  const git = getGitService();
  let cr = draft;
  const cutNow = cr.featureBranchName === null;
  if (cutNow) {
    cr = await crs.cutBranch(cr.id);
    // The commit it is built on: the branch just cut, read from the clone rather than from
    // `origin/<base>`, which a fetch may have moved since.
    const base =
      cr.featureBranchName === null
        ? null
        : await git.headSha(cr.repositoryId, cr.featureBranchName);
    if (base !== null) await crs.recordBaseSha(cr.id, base);
    getLogger().info(
      { branch: cr.featureBranchName, baseSha: base, worktreePath: cr.worktreePath },
      'cr.start.branch_cut',
    );
  }
  if (cr.worktreePath === null) {
    throw new Error(`CR ${cr.id} has no worktree after its branch was cut`);
  }
  await crs.recordCarried(cr.id, carried);
  await getRequestFiles().recordAtStart(cr.id, by);
  // A draft made before its brief lived on the row (stage 2, 4c) had its branch from the start
  // and its `requirements.md` written then: nothing to write.
  if (!cutNow && cr.requirements == null) return cr;
  await writeRequirements(cr, carried);
  // The intake documents beside the brief: the store and the worktree, never a commit.
  await materialise(
    {
      changeRequests: crs,
      repositories: getRepositoryService(),
      git,
      records: getActivityRecordRepository(),
      artifacts: getArtifactPersister(),
    },
    cr.id,
  );
  await getRequestFiles().place(cr);
  return cr;
}

// The words of a refusal by the admission: what it overlaps, and the way on.
function refusalMessage(refused: Exclude<Admission, { admitted: true }>): string {
  const refs = refused.waitsFor.map((w) => w.ref).join(', ');
  const overlaps =
    refs === '' ? '' : `It overlaps ${refs}, already started on the same functional areas. `;
  if (refused.reason === 'code_map_invalid') {
    const why = `Its repository's code map cannot be trusted, so what it overlaps is unknown. ${overlaps}`;
    return refused.code === 'OVERLAP_HELD'
      ? `${why}It waits until that work lands, or until a person lets them run together.`
      : `${why}Start it anyway, or fix the code map first.`;
  }
  return refused.code === 'OVERLAP_HELD'
    ? `${overlaps}It waits until that work lands, or until a person lets them run together.`
    : `${overlaps}Start it anyway, or wait until that work lands.`;
}
