// Mirrors the real ActivityExecutor pipeline but writes records to the
// in-memory store instead of Postgres. Also records every call so Phase-5
// interpreter tests can assert dispatch.
//
// Keeps the same correlation propagation + try/catch behaviour as the
// real adapter so the default test suite exercises the same code path
// that ships to production.

import { errorMessage } from '@rogo/api-schemas/primitives';
import {
  agentForRun,
  checksMergeableBase,
  type PanelMemberRecord,
  panelMembersOf,
  panelRecordFields,
  panelRunContextOf,
  runStepId,
} from '../../../../agent-execution/core/assignments/panel-run.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
  RecordedExecution,
} from '../../../../agent-execution/core/domain/agent.js';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import { getAgentFactory } from '../../../../agent-execution/core/ports/AgentFactory.port.js';
import { recordAgentTrace } from '../../../../agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import {
  stepKey as buildStepKey,
  deliverStepFiles,
  getDeliverableSpec,
  resultFilesFor,
} from '../../../../change-requests/core/deliverables/index.js';
import { ActivityCancelledError } from '../../../../change-requests/core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../../change-requests/core/domain/inputs.js';
import {
  draftRejectionsOf,
  rejectionLine,
  submitEvidenceOf,
} from '../../../../change-requests/core/domain/submit-evidence.js';
import { assertBaseMergeable } from '../../../../change-requests/core/pipeline/base-conflict/index.js';
import { assertRedoPrepared } from '../../../../change-requests/core/pipeline/redo/applied.js';
import { headAtStartOf } from '../../../../change-requests/core/pipeline/redo/head-at-start.js';
import { getActivityCatalog } from '../../../../change-requests/core/ports/ActivityCatalog.port.js';
import type {
  ExecuteActivityOptions,
  ExecuteActivityResult,
  IActivityExecutor,
} from '../../../../change-requests/core/ports/ActivityExecutor.port.js';
import { getChangeRequestService } from '../../../../change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../../../change-requests/core/ports/ContextGatherer.port.js';
import { getCrChangeNotifier } from '../../../../change-requests/core/ports/CrChangeNotifier.port.js';
import { getRedoRequests } from '../../../../change-requests/core/ports/RedoRequests.port.js';
import { getStructuredContract } from '../../../../change-requests/core/structured-contract/index.js';
import { env } from '../../../../env.js';
import { correlationStore, getLogger } from '../../../../logger.js';
import { ChangeRequestNotFoundError, UnknownActivityError } from '../../domain/errors.js';
import { getGitService } from '../GitService.port.js';

import { type ActivityRecordRow, fakeUuid, type InMemoryStore } from './store.js';

export class FakeActivityExecutor implements IActivityExecutor {
  readonly calls: ExecuteActivityInput[] = [];

  constructor(private readonly store: InMemoryStore) {}

  execute(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions = {},
  ): Promise<ExecuteActivityResult> {
    this.calls.push(input);
    return correlationStore.run(
      { correlationId: input.correlationId, requestId: input.correlationId },
      () => this.executeInner(input, opts),
    );
  }

  private async executeInner(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions,
  ): Promise<ExecuteActivityResult> {
    const log = getLogger();
    log.info(
      { activityType: input.activityType, changeRequestId: input.changeRequestId },
      'executor.start',
    );

    const activity = await getActivityCatalog().findByType(input.activityType);
    if (!activity) throw new UnknownActivityError(input.activityType);

    const cr = await getChangeRequestService().findById(input.changeRequestId);
    if (!cr) throw new ChangeRequestNotFoundError(input.changeRequestId);

    // Through the SAME helper as the real executor: the assignment in force,
    // or the agent a panel run names (review-panels 3.2).
    const agent = await agentForRun(input, cr.repositoryId);
    const agentConfig = agentConfigForAssignment(agent);

    const now = new Date();
    // Mirror the real executor's retry idempotency: a stable `recordId` reuses
    // the same row (bumping attemptNumber) instead of inserting a new one.
    const recordId = input.recordId ?? fakeUuid();
    const existing = this.store.activityRecords.get(recordId);
    // Same as the real executor (stage 4, 9a): the head this activity starts
    // from, read before anything runs, and kept across a retry.
    const headAtStart = await firstHeadAtStart(existing, cr.repositoryId, cr.id);
    // Through the SAME resolver as the real executor — not reimplemented here.
    // The fake used to build this inline and missed the phase-scoping fix
    // that went into `resolveStepId`: phase 2's review read phase 1's
    // approved verdict as its own, and every integration test against this
    // fake kept passing anyway because the fake's copy still didn't scope by
    // phase (CR-8, 2026-09-11). A panel member's key joins it (`runStepId`).
    const stepKey = buildStepKey(await runStepId(input, recordId), input.cycle ?? 1);
    const record: ActivityRecordRow = {
      id: recordId,
      changeRequestId: input.changeRequestId,
      phaseId: input.phaseId ?? null,
      activityType: input.activityType,
      agentId: agent.id,
      status: 'in_progress',
      attemptNumber: input.attempt ?? 1,
      maxAttempts: 3,
      // Must match what the REAL executor writes (activity-executor.ts). This
      // drifted: the fake omitted `stepKey` and `parameters`, so a test could
      // assert the record's whole `inputData` and pass while the field an
      // interactive session needed was never persisted at all. A fake that
      // records less than production turns a shape assertion into a assertion
      // about the fake.
      inputData: {
        activityType: input.activityType,
        changeRequestId: input.changeRequestId,
        phaseId: input.phaseId ?? null,
        stepKey,
        parameters: stepParametersOf(input),
        execution: executionOf(agent.id, agentConfig, agent.family),
        ...panelRecordFields(input),
      },
      outputData: null,
      errorMessage: null,
      correlationId: input.correlationId,
      deliveredSha: null,
      headAtStart,
      startedAt: now,
      completedAt: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.activityRecords.set(recordId, record);
    log.info({ activityRecordId: recordId, agentId: agent.id }, 'executor.record.created');
    // Same seams as the real executor: the row exists → bump.
    await getCrChangeNotifier().bump(input.changeRequestId, 'activity.started', input.phaseId);

    try {
      // Same as the real executor: a merge conflict with the target branch
      // refuses the activity (merge-conflict-with-main 1.6), and a redo that
      // could not be prepared refuses every activity of the CR (stage 4, 9a "A
      // conflict").
      await assertBaseMergeable({
        changeRequestId: input.changeRequestId,
        activityRecordId: recordId,
        activityType: input.activityType,
        check: checksMergeableBase(input),
      });
      await assertRedoPrepared(getRedoRequests(), input.changeRequestId);
      const context = await this.contextFor(input, opts, recordId, stepKey, agentConfig);
      log.info({ activityRecordId: recordId }, 'executor.context.gathered');

      const result = await getAgentFactory().createAgent(agentConfig).execute(context);
      // Mirror the real executor: a result that arrives after abort is never
      // recorded as a success.
      if (opts.signal?.aborted) throw new ActivityCancelledError();
      log.info(
        { activityRecordId: recordId, status: result.status, attempts: result.session?.attempt },
        'executor.agent.complete',
      );

      // Phase 11 — same two blocks as the real executor. CLOSE the record
      // with the agent's result first (the checkpoint), then the post-run
      // work; a post-run failure leaves the record as the agent left it and
      // returns `blocked` with `post-run: <reason>`.
      // 1d — the same three columns the real executor denormalises, from the
      // same helper, so the fake cannot drift from it.
      const submitTool =
        context.structuredContract === null
          ? null
          : getStructuredContract(context.structuredContract).submitTool;
      const evidence = submitEvidenceOf(result.session?.turns ?? [], submitTool);
      // The draft's refusals, read before the result replaces the draft.
      const submitRejections =
        submitTool === null
          ? null
          : draftRejectionsOf(this.store.activityRecords.get(recordId)?.outputData ?? null);
      this.store.activityRecords.set(recordId, {
        ...record,
        status: result.status,
        // Store rows hold plain JSON — widen the typed union like Prisma does.
        outputData: result.outputData as unknown as Record<string, unknown> | null,
        errorMessage: result.errorMessage ?? null,
        submitAttempts: submitTool === null ? null : evidence.attempts,
        lastRejection:
          evidence.lastRejection === undefined ? null : rejectionLine(evidence.lastRejection),
        submitRejections,
        sessionPath: result.session?.sessionPath ?? null,
        completedAt: new Date(),
        updatedAt: new Date(),
      });
      const delivered = await this.postRun(recordId, input, context, result);
      await getCrChangeNotifier().bump(input.changeRequestId, 'activity.completed', input.phaseId);
      return delivered;
    } catch (error) {
      const message = errorMessage(error);
      log.error({ activityRecordId: recordId, error: message }, 'executor.failed');
      this.store.activityRecords.set(recordId, {
        ...record,
        status: 'failed',
        errorMessage: message,
        completedAt: new Date(),
        updatedAt: new Date(),
      });
      await getCrChangeNotifier().bump(input.changeRequestId, 'activity.failed', input.phaseId);
      throw error;
    }
  }

  // Same as the real executor: the cancellation signal is a runtime handle
  // threaded onto the context, never through the gatherer's params; a panel
  // run is told its seat, and a consolidator is handed its members'
  // deliveries, read from their records (review-panels 3.2, 3.4).
  private async contextFor(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions,
    recordId: string,
    stepKey: string,
    agentConfig: AgentConfig,
  ): Promise<AgentContext> {
    const members =
      input.panel?.role === 'consolidator'
        ? await panelMembersOf(input.panel, this.memberRecords(input.panel.memberRecordIds))
        : null;
    return {
      ...(await getContextGatherer().gather({
        correlationId: input.correlationId,
        activityType: input.activityType,
        changeRequestId: input.changeRequestId,
        ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
        activityRecordId: recordId,
        stepKey,
        agentConfig,
        ...(input.workflowId !== undefined && { workflowId: input.workflowId }),
        parameters: stepParametersOf(input),
        ...(input.panel !== undefined && { panel: input.panel }),
      })),
      ...(opts.signal !== undefined && { signal: opts.signal }),
      ...(input.panel !== undefined && { panel: panelRunContextOf(input.panel, members) }),
    };
  }

  // The members' records a consolidator's run is handed, as the store holds
  // them (the real executor reads the same columns from Postgres).
  private memberRecords(ids: readonly string[]): PanelMemberRecord[] {
    return ids.flatMap((id) => {
      const row = this.store.activityRecords.get(id);
      return row === undefined
        ? []
        : [{ id, agentId: row.agentId, inputData: row.inputData, outputData: row.outputData }];
    });
  }

  // Everything after the agent's result is on the record: trace, step
  // files, commit, push. A failure here parks the step, never re-runs the
  // agent (Phase 11).
  private async postRun(
    recordId: string,
    input: ExecuteActivityInput,
    context: AgentContext,
    result: AgentResult,
  ): Promise<ExecuteActivityResult> {
    const log = getLogger();
    try {
      // Mirror the real executor's capture seam (DB-only; the fake suite
      // writes no on-disk trail) so integration tests exercise G1/G5/G7.
      await recordAgentTrace({
        agentSessionId: result.session?.sessionId,
        activityRecordId: recordId,
        changeRequestId: input.changeRequestId,
        correlationId: input.correlationId,
        turns: result.session?.turns ?? [],
        ...(result.session?.requests !== undefined && { requests: result.session.requests }),
        modelEntryId: context.agentConfig.modelEntryId,
        harness: result.session?.harness ?? context.agentConfig.harness,
        model: result.session?.model ?? context.agentConfig.model,
        captureContent: env.CAPTURE_AGENT_CONTENT,
        audit: {
          worktreePath: context.worktreePath,
          additionalDirectories: [context.crDocsDir],
        },
        ...(context.panel !== undefined && { panel: context.panel }),
      });
      // The same producer step the real executor runs: result files into the store and the step
      // folder, never a commit (_plans/cr-lands-as-one-commit.md 1.1); the branch head on the
      // record, nothing pushed.
      const files = resultFilesFor(getDeliverableSpec(input.activityType), result, new Date());
      if (files !== null) {
        await deliverStepFiles({
          changeRequestId: context.changeRequestId,
          activityRecordId: recordId,
          worktreePath: context.worktreePath,
          crNumber: context.changeRequestNumber,
          crSlug: context.changeRequestSlug,
          stepKey: context.stepKey,
          files,
          extraPaths: result.artifacts.map((a) => a.relativePath),
        });
        const deliveredSha = await getGitService().worktreeHead(
          context.repositoryId,
          context.changeRequestId,
        );
        const closed = this.store.activityRecords.get(recordId);
        if (closed) this.store.activityRecords.set(recordId, { ...closed, deliveredSha });
      }
      return { activityRecordId: recordId, result };
    } catch (error) {
      const reason = errorMessage(error);
      log.error({ activityRecordId: recordId, error: reason }, 'executor.post_run.failed');
      const parked = `post-run: ${reason}`;
      // Same write as the real executor: the reason on the closed record.
      const closed = this.store.activityRecords.get(recordId);
      if (closed) {
        this.store.activityRecords.set(recordId, {
          ...closed,
          deliveryError: parked,
          updatedAt: new Date(),
        });
      }
      return {
        activityRecordId: recordId,
        result: { ...result, status: 'blocked', errorMessage: parked },
      };
    }
  }
}

async function firstHeadAtStart(
  existing: ActivityRecordRow | undefined,
  repositoryId: string,
  changeRequestId: string,
): Promise<string | null> {
  if (existing !== undefined) return existing.headAtStart ?? null;
  return headAtStartOf(getGitService(), repositoryId, changeRequestId);
}

// The real executor's two record helpers (activity-executor.ts `stepParametersOf`, `executionOf`),
// which it does not export: the step's parameters with the gate's cycle, and what ran with its
// family and the main link. Copied whole, so a record here has production's shape.
function stepParametersOf(input: ExecuteActivityInput): Record<string, unknown> {
  return {
    ...input.parameters,
    ...(input.cycle !== undefined && { cycle: input.cycle }),
  };
}

function executionOf(
  agentId: string,
  config: AgentConfig,
  family: string | null,
): RecordedExecution {
  return {
    agentId,
    mode: config.mode,
    harness: config.harness,
    model: config.model,
    effort: config.effort,
    family,
    link: 0,
  };
}
