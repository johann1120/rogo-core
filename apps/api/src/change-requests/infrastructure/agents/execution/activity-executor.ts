import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import { commentsOfAttempt } from '../../../core/cr-store-facts/step-comments.js';
import {
  assertTurnEvidence,
  reviewNoteOwners,
} from '../../../core/doer-flows/doer-review-and-do/evidence.js';
import { recordFixChanges } from '../../../core/doer-flows/doer-review-and-do/fix-changes.js';
import { firstReviewDelivery } from '../../../core/doer-flows/doer-review-and-do/observations.js';
import { completionExecutionFieldsOf } from '../../../core/domain/completion-input.js';
import { findCompletionWorkspaceFactory } from '../../../core/ports/CompletionWorkspaceFactory.port.js';
import { getCrStore } from '../../../core/ports/CrStore.port.js';
import { budgetContinuationOwnerSchema } from '../../../core/structured-contract/budget-continuation-state.js';
import { completeAcceptedSubmission } from '../../../core/structured-contract/completion/revalidate-submission.js';
import { createFinalizeHost } from '../../../core/structured-contract/index.js';
import { readReviewRevision } from '../../../core/structured-contract/review-revision.js';
import { publishManagedCompletionReceipt } from '../../../core/verification/publish-completion-receipt.js';
import {
  resolveBudgetContinuationHandoff,
  resolveBudgetContinuations,
} from './budget-continuations.js';
import { continuationBaselineFactory } from './continuation-baseline.js';
import { checkpointContinuationOutput } from './continuation-checkpoint.js';
import { runContractActivity } from './contract-run.js';
import { reviewCopy } from './review-copy.js';
import { type EvidenceAssignment, reviewExperiment } from './review-experiment.js';
// Orchestrator for one activity execution. Wraps the whole pipeline inside
// a correlationStore.run frame so every downstream log line carries the
// caller's correlationId (P4-D12). Inserts the ActivityRecord row before
// calling the agent so its FK is available to AgentSession (P4-D5), and
// updates it to `'failed'` if anything throws (P4-D14).
//
// Phase 6 — publishes `cr.activity.started` + `cr.activity.completed`
// events at the row insert/update boundary so the live UI lights up
// per-node (P6-D1). Publish failures are logged and swallowed; losing
// an event must never fail the activity.
//
// No transaction across the call — agent runs may take minutes once LLMs
// land in Phase 7. Crash recovery between insert and update is Phase 5's
// Temporal concern (P4-D16).

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { SubscriptionLink } from '@rogo/api-schemas';
import { subscriptionLinkFamilies } from '../../../../agent-execution/core/assignments/family-rule.js';
import {
  agentForRun,
  checksMergeableBase,
  type LoadedPanelMember,
  panelEventFields,
  panelMembersOf,
  panelRecordFields,
  panelRunContextOf,
  panelTagOf,
  runStepId,
} from '../../../../agent-execution/core/assignments/panel-run.js';
import { resolveAssignmentForChangeRequest } from '../../../../agent-execution/core/assignments/resolve-for-change-request.js';
import type {
  AgentConfig,
  AgentContext,
  AgentResult,
  HeadlessRunCaps,
  RecordedExecution,
} from '../../../../agent-execution/core/domain/agent.js';
import { errorDetailOf } from '../../../../agent-execution/core/domain/error-detail.js';
import { harnessCapabilities } from '../../../../agent-execution/core/domain/execution-profile.js';
import { agentConfigForAssignment } from '../../../../agent-execution/core/domain/mapAgentToConfig.js';
import {
  executionProfile,
  isKnownProfile,
} from '../../../../agent-execution/core/domain/profile-catalog.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
} from '../../../../agent-execution/core/domain/run-caps.js';
import { fastRan } from '../../../../agent-execution/core/domain/run-effort.js';
import {
  type RoundSessions,
  type SessionSeat,
  seatOf,
} from '../../../../agent-execution/core/domain/session-anchor.js';
import { getAgentFactory } from '../../../../agent-execution/core/ports/AgentFactory.port.js';
import { getAgentService } from '../../../../agent-execution/core/ports/AgentService.port.js';
import { takeSessionSaveFailure } from '../../../../agent-execution/core/ports/session-save-failures.js';
import type { RecordAgentTraceSummary } from '../../../../agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { recordAgentTrace } from '../../../../agent-execution/infrastructure/agents/trace/recordAgentTrace.js';
import { env } from '../../../../env.js';
import {
  type DocumentsDelivered,
  documentsDeliveredOf,
} from '../../../../governance/core/document-driven-governance/resolve.js';
import { getLogger } from '../../../../logger.js';
import { budgetSpendOf } from '../../../../models/core/domain/request-cost.js';
import type { LookOnlyCopyAccess } from '../../../../models/core/domain/subscriptions/look-only-copy.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { frozenValue } from '../../../../platform/core/domain/settings/frozen.js';
import {
  defaultHeadlessRunCaps,
  headlessRunCapsOf as resolveHeadlessRunCaps,
} from '../../../../platform/core/domain/settings/headless-limits.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { runWithCustomer } from '../../../../platform/infrastructure/otel/customerContext.js';
import { withRunContext } from '../../../../run-context.js';
import type { CaptureStart } from '../../../../run-insights/core/activity-replay/attempt-start.js';
import {
  ChangeRequestNotFoundError,
  IndependenceViolationError,
  UnknownActivityError,
} from '../../../../shared/core/domain/errors.js';
import type { IEventPublisher } from '../../../../shared/core/ports/EventPublisher.port.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import {
  stepKey as buildStepKey,
  deliverStepFiles,
  getDeliverableSpec,
  resultFilesFor,
  serialisedByWorktree,
} from '../../../core/deliverables/index.js';
import { commitKeptRecords } from '../../../core/deliverables/kept-records.js';
import { amendDelivery, inDeliveryLayout } from '../../../core/doer-reviewer/delivery.js';
import { panelIndependence } from '../../../core/domain/activity-panel.js';
import { toldAssuranceLevel } from '../../../core/domain/assurance-level.js';
import { ActivityCancelledError } from '../../../core/domain/cancellation.js';
import { gitLimitsForCr } from '../../../core/domain/git-limits.js';
import type {
  AgentIdentity,
  IndependenceRequirement,
  IndependenceVerdict,
} from '../../../core/domain/independence.js';
import {
  checkIndependence,
  describeIndependenceFailure,
  isCannedNull,
  requirementAt,
} from '../../../core/domain/independence.js';
import { independencePolicyFromFrozen } from '../../../core/domain/independence-policy.js';
import type { ExecuteActivityInput } from '../../../core/domain/inputs.js';
import { producerPanelSeats } from '../../../core/domain/producer-panel.js';
import {
  draftRejectionsOf,
  rejectionLine,
  submitEvidenceOf,
} from '../../../core/domain/submit-evidence.js';
import type {
  CrActivityCompletedData,
  CrActivityStartedData,
  ScopeContext,
  WorkflowEvent,
} from '../../../core/domain/workflow.js';
import { assertBaseMergeable } from '../../../core/pipeline/base-conflict/index.js';
import { pushOrDefer, pushPendingHead } from '../../../core/pipeline/push-pending.js';
import { assertRedoPrepared } from '../../../core/pipeline/redo/applied.js';
import { headAtStartOf } from '../../../core/pipeline/redo/head-at-start.js';
import { getActivityCatalog } from '../../../core/ports/ActivityCatalog.port.js';
import { recordActivityCost } from '../../../core/ports/ActivityCostSlate.port.js';
import type {
  ExecuteActivityOptions,
  ExecuteActivityResult,
  IActivityExecutor,
} from '../../../core/ports/ActivityExecutor.port.js';
import { observeActivity } from '../../../core/ports/ActivityMetrics.port.js';
import { getArtifactPersister } from '../../../core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../../core/ports/ContextGatherer.port.js';
import { getCrChangeNotifier } from '../../../core/ports/CrChangeNotifier.port.js';
import { getRedoRequests } from '../../../core/ports/RedoRequests.port.js';
import {
  findRunInterventions,
  type RunInterventionWatch,
} from '../../../core/ports/RunInterventions.port.js';
import { getScopeContextResolver } from '../../../core/ports/ScopeContextResolver.port.js';
import { findTranscriptCopy } from '../../../core/ports/TranscriptCopy.port.js';
import { pinDeliveredTree } from '../../../core/review-protocol/delivered-tree.js';
import { DELIVERED_TREE_KEY } from '../../../core/review-protocol/revise-base.js';
import { getStructuredContract } from '../../../core/structured-contract/index.js';
import { type AttemptTrigger, emitGitDelivered, emitStepAttemptStarted } from './attempt-facts.js';
import {
  failureClassJson,
  postRunFailureClass,
  ResultShapeError,
  resultFailureClass,
  thrownFailureClass,
} from './failure-facts.js';
import {
  commitFinalFix,
  discardDesignChangeFix,
  type FinalFixCommit,
  isFinalFixDelivery,
  withDesignChangeBlocked,
} from './final-fix-commit.js';
import { FixedTree } from './fixed-tree.js';
import {
  latestProducerAttempt,
  latestProducerRecord,
  producerRecords,
} from './latest-producer-record.js';
import { withDisagreedClaimVerdicts } from './panel-claim-verification.js';
import { beginPersonAskAttempt } from './person-ask-attempt.js';
import { placeRecord, type RecordPlace } from './place-record.js';
import { keptCopyIdOf, roundSessionsFor } from './round-sessions.js';
import { openRunThread, type RunThread } from './run-thread.js';
import { beginStepInAttempt } from './step-in-attempt.js';

// The three columns `closeRecord` denormalises onto the record (1d).
interface SubmitFacts {
  submitAttempts: number | null;
  lastRejection: string | null;
  sessionPath: string | null;
}

type ChainedAgent = AgentIdentity & { subscriptionFallbacks?: readonly SubscriptionLink[] };

// A run that goes ahead although the L3 family rule is not met (review-panels
// Decisions, R1): the rule is a configuration check, never a run gate, so the
// verdict is kept on the record (`inputData.independence`) instead.
interface IndependenceWarning {
  requirement: 'family';
  verdict: 'same_family';
  producer: { agentId: string; family: string | null };
}

interface IndependenceOutcome {
  // The families the validator must not run on (subscription-fallback D9).
  excludeFamilies: readonly string[];
  warning: IndependenceWarning | null;
}

const INDEPENDENT: IndependenceOutcome = { excludeFamilies: [], warning: null };

// What this run is held to: the change request's frozen policy
// (`review-and-ship.independence.*`) at the level the gate stated — a
// consolidator's bound level, else `stepParameters.assuranceLevel`, else the L2 floor. `none`
// for a run the gate made no demand of (a producer, the inert merge producer).
async function requirementOf(input: ExecuteActivityInput): Promise<IndependenceRequirement> {
  if (input.independence === undefined) return 'none';
  const bound = input.panel?.role === 'consolidator' ? input.panel.level : null;
  const level = bound ?? toldAssuranceLevel(input.parameters ?? {}) ?? 2;
  const frozen = await getFrozenSettings().read(input.changeRequestId);
  const policy = await independencePolicyFromFrozen(frozen);
  return requirementAt(policy, level, input.panel?.role ?? 'single');
}

// Resolves the producer the step must be independent of, then applies the pure
// rule under the run's requirement (`requirementOf`). A producer we cannot
// resolve is a violation, never a pass — see `checkIndependence`. Returns the
// families the validator must not run on: an agent with a subscription chain
// passes on a link of another family, and its run keeps away from the
// producer's (subscription-fallback D9).
//
// A panel member is held to `agent` at most (`requirementAt`), so no family is
// ever excluded from it; the consolidator's run judges the whole panel
// (`panelIndependence`). A `same_family` verdict — a single reviewer, or a
// panel with no member of another family — is a warning the run goes ahead
// under (R1); `same_agent` and `unknown_family` fail the run.
async function assertIndependence(
  input: ExecuteActivityInput,
  repositoryId: string,
  validator: ChainedAgent,
  members: readonly LoadedPanelMember[] | null,
): Promise<IndependenceOutcome> {
  const demand = input.independence;
  const requirement = await requirementOf(input);
  if (demand === undefined || requirement === 'none') return INDEPENDENT;
  const producer =
    (await producerFromRecord(input, demand.producerActivityType)) ??
    (await producerFromAssignment(input, repositoryId, demand.producerActivityType));
  if (input.panel?.role === 'consolidator') {
    const panelMembers = (members ?? []).map(({ agent }) => agent);
    const verdict = panelIndependence(
      requirement,
      producer,
      panelMembers.map((agent) => ({
        agent,
        linkFamilies: subscriptionLinkFamilies(agent.subscriptionFallbacks ?? []),
      })),
      validator,
    );
    if (verdict.ok) return INDEPENDENT;
    if (verdict.reason === 'same_family' && producer !== null) {
      return { excludeFamilies: [], warning: familyWarning(producer) };
    }
    const culprit = panelCulprit(verdict, producer, panelMembers, validator);
    // `same_agent` is the per-seat `agent` rule; anything else is named by the
    // level's own word, which the panel-wide family rule answers to.
    throw new IndependenceViolationError(
      input.activityType,
      verdict.reason === 'same_agent' ? 'agent' : requirement,
      `panel: ${describeIndependenceFailure(verdict, culprit, producer)}`,
    );
  }
  await assertNotOnProducerPanel(input, demand.producerActivityType, validator);
  const verdict = checkIndependence(
    requirement,
    validator,
    producer,
    subscriptionLinkFamilies(validator.subscriptionFallbacks ?? []),
  );
  if (verdict.ok) return { excludeFamilies: verdict.excludeFamilies ?? [], warning: null };
  if (verdict.reason === 'same_family' && producer !== null) {
    return { excludeFamilies: [], warning: familyWarning(producer) };
  }
  throw new IndependenceViolationError(
    input.activityType,
    requirement,
    describeIndependenceFailure(verdict, validator, producer),
  );
}

// A single reviewer held to `agent` or `family` must not be any agent that sat on its
// producer's panel (_plans/mvp-rework/09-design-panel.md, "Independence", D4): the `agent` rule
// against every seat since the step's latest redo — the cycle-1 members a revise does not name
// included. `same_agent` fails the run, naming the seat. The family rule at L3 still judges the
// producer that ran last (`producerFromRecord`), as before.
async function assertNotOnProducerPanel(
  input: ExecuteActivityInput,
  producerActivityType: string,
  validator: AgentIdentity,
): Promise<void> {
  const seats = producerPanelSeats(
    await producerRecords(getCrStore().attempts, {
      changeRequestId: input.changeRequestId,
      phaseId: input.phaseId ?? null,
      activityType: producerActivityType,
    }),
  );
  for (const seat of seats) {
    if (seat.agentId !== validator.id) continue;
    const row = await getAgentService().findById(seat.agentId);
    if (row === null) continue;
    const verdict = checkIndependence('agent', validator, { ...row });
    if (verdict.ok) continue;
    throw new IndependenceViolationError(
      input.activityType,
      'agent',
      `${validator.name} sat on the ${producerActivityType} panel as ${seat.seat}`,
    );
  }
}

function familyWarning(producer: AgentIdentity): IndependenceWarning {
  return {
    requirement: 'family',
    verdict: 'same_family',
    producer: { agentId: producer.id, family: producer.family },
  };
}

// The seat a failed panel verdict is about, for its message: the member or
// consolidator that IS the producer (`same_agent`), else the first member with
// no declared family, else the consolidator.
function panelCulprit(
  verdict: Extract<IndependenceVerdict, { ok: false }>,
  producer: AgentIdentity | null,
  members: readonly AgentIdentity[],
  consolidator: AgentIdentity,
): AgentIdentity {
  const seats = [...members, consolidator];
  if (verdict.reason === 'same_agent') {
    return seats.find((seat) => seat.id === producer?.id) ?? consolidator;
  }
  return members.find((member) => member.family === null) ?? consolidator;
}

// The producer that RAN (subscription-fallback D9): the agent row and mode of
// the latest successful recorded execution of the producing activity in this
// change request and phase. Its family is the ROW's, not the link's
// (four-subscription-pairs.md): independence is judged between the assigned
// agents, so a producer that fell back to the reviewer's vendor does not fail
// the review. The record keeps the link and family that ran. Null for a
// record written before executions named their family; the assignment is
// read then, as it always was. A panel member's record is skipped: a panel
// producer is its consolidator (review-panels 3.6, `latestProducerRecord`).
async function producerFromRecord(
  input: ExecuteActivityInput,
  producerActivityType: string,
): Promise<AgentIdentity | null> {
  const inputData = await latestProducerRecord(getCrStore().attempts, {
    changeRequestId: input.changeRequestId,
    phaseId: input.phaseId ?? null,
    activityType: producerActivityType,
  });
  const execution = (inputData as { execution?: Partial<RecordedExecution> } | null)?.execution;
  if (execution?.agentId === undefined || execution.family === undefined) return null;
  const row = await getAgentService().findById(execution.agentId);
  if (row === null) return null;
  return { ...row, mode: execution.mode ?? row.mode };
}

// The producer the assignment resolves to, the same way the validator's was.
// The producer's MODE comes from the assignment it actually resolved to — a
// `user_session` producer is a person's work (see `isModelBacked`).
async function producerFromAssignment(
  input: ExecuteActivityInput,
  repositoryId: string,
  producerActivityType: string,
): Promise<AgentIdentity | null> {
  const resolvedProducer = await resolveAssignmentForChangeRequest({
    activityType: producerActivityType,
    repositoryId,
    changeRequestId: input.changeRequestId,
  });
  const producerAgentId = resolvedProducer?.assignment.agentId ?? null;
  const producerRow =
    producerAgentId === null ? null : await getAgentService().findById(producerAgentId);
  return producerRow === null || resolvedProducer === null ? null : { ...producerRow };
}

// Whether the attempt got past its setup into the run's own try, which logs its failure itself.
interface AttemptProgress {
  running: boolean;
}

export class ActivityExecutor implements IActivityExecutor {
  constructor(
    private readonly eventPublisher: IEventPublisher,
    private readonly captureStart?: CaptureStart,
    private readonly evidenceAssignment?: EvidenceAssignment,
  ) {}

  private async preserveStart(facts: Parameters<CaptureStart>[0]): Promise<void> {
    try {
      await this.captureStart?.(facts);
    } catch {
      getLogger().warn(
        { activityRecordId: facts.record, attempt: facts.input.attempt ?? 1 },
        'executor.replay.capture_gap',
      );
    }
  }

  execute(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions = {},
  ): Promise<ExecuteActivityResult> {
    // Copied from the activity's frame, with the step's change request, type and attempt laid
    // over it (run-logging 0.3) — and its record id when the workflow fixed it, so a setup
    // failure names the record too; the record's own ids are entered once it exists (5.1).
    return withRunContext(
      {
        correlationId: input.correlationId,
        changeRequestId: input.changeRequestId,
        stepActivityType: input.activityType,
        stepAttempt: input.attempt ?? 1,
        ...(input.recordId !== undefined && { activityRecordId: input.recordId }),
      },
      () => this.executeInner(input, opts),
    );
  }

  // I3 (soft multi-tenant) — run the agent inside the customer's OTel baggage so
  // the agent/DB/Redis spans it produces are tagged with customer.id (→
  // per-customer span-metrics). Scope is resolved activity-side; best-effort —
  // a CR that won't resolve just runs untagged.
  private async runAgentWithCustomer(
    scope: ScopeContext | null,
    agentConfig: AgentConfig,
    context: AgentContext,
  ): Promise<AgentResult> {
    const run = (): Promise<AgentResult> =>
      getAgentFactory().createAgent(agentConfig).execute(context);
    return scope ? runWithCustomer(scope.customerId, scope.clientId, run) : run();
  }

  // What the agent is handed: the gathered context, the run's runtime handles
  // (cancel, deadline — never through the gatherer's serialisable params) and
  // the subscription chain's (D6, D9): the families to keep away from, the
  // worktree's restore for a writing run, and a copy of the worktree for a
  // look-only run a `checked` link may take (codex-look-only-steps.md). A
  // panel run is also told its seat (review-panels 3.2, 3.4) and, for a
  // member, where its checks run (3.8). And the headless run caps the change
  // request froze at its start (step-execution-limits 3.1), read here because
  // `model-agent` builds the host and the soft deadline before `contract-run`
  // runs, and the prose path never reaches `contract-run` at all. And the
  // agent's model family, which the obligation judge must differ from
  // (in-session-doer-validation 5.3).
  private async agentContextFor(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions,
    run: {
      recordId: string;
      stepId: string;
      stepKey: string;
      agentConfig: AgentConfig;
      family: string | null;
      cr: { id: string; repositoryId: string };
      excludeFamilies: readonly string[];
      members: readonly LoadedPanelMember[] | null;
      seat: SessionSeat | null;
      fixedTree: FixedTree | null;
    },
  ): Promise<AgentContext> {
    const gathered = await this.gatherContext(input, run.recordId, run.stepKey, run.agentConfig);
    const suppliedOwner =
      input.budgetContinuationOwner === undefined
        ? undefined
        : budgetContinuationOwnerSchema.parse(input.budgetContinuationOwner);
    if (
      suppliedOwner !== undefined &&
      (suppliedOwner.changeRequestId !== run.cr.id ||
        suppliedOwner.activityRecordId !== run.recordId ||
        suppliedOwner.activityType !== input.activityType)
    )
      throw new Error('Continuation owner does not match the scheduled execution');
    const budgetContinuations =
      suppliedOwner === undefined
        ? undefined
        : {
            owner: suppliedOwner,
            delegate: resolveBudgetContinuations(suppliedOwner),
          };
    const { fixedTree, seat } = run;
    const restoreWorkspace =
      budgetContinuations === undefined
        ? await workspaceRestore(gathered, run.agentConfig, run.cr, fixedTree)
        : undefined;
    const caps = await headlessRunCapsOf(run.cr.id);
    const { rounds, lookOnlyCopy } = await roundsAndCopyFor(
      reviewSeat(input, seat),
      gathered,
      run,
      fixedTree !== null,
    );
    const context: AgentContext = {
      ...gathered,
      ...(await reviewProfile(input, fixedTree !== null)),
      ...(budgetContinuations === undefined
        ? {}
        : {
            budgetContinuations,
            loadContinuationHandoff: (sourceRecordId, ref) =>
              resolveBudgetContinuationHandoff(budgetContinuations.owner, sourceRecordId, ref),
            captureContinuationBaseline: continuationBaselineFactory({
              context: budgetContinuations,
              persister: getArtifactPersister(),
              git: getGitService(),
              repositoryId: run.cr.repositoryId,
            }),
          }),
      ...(seat !== null && { seat }),
      ...(rounds !== undefined && { rounds }),
      ...(opts.signal !== undefined && { signal: opts.signal }),
      ...(opts.deadlineAt !== undefined && { deadlineAt: opts.deadlineAt }),
      caps,
      modelFamily: run.family,
      ...(run.excludeFamilies.length > 0 && { excludeFamilies: run.excludeFamilies }),
      ...(restoreWorkspace !== undefined && { restoreWorkspace }),
      ...(lookOnlyCopy !== undefined && { lookOnlyCopy }),
      ...(input.panel !== undefined && { panel: panelRunContextOf(input.panel, run.members) }),
    };
    // A consolidator's members' disagreed claims, verified before it writes (verified-review-
    // cycle 9.2): the verdicts go into its brief.
    return await withDisagreedClaimVerdicts(context);
  }

  // The attempt under one logged try (failure-logging-and-diagnosis 2.6): a throw while the
  // attempt is set up — its activity, CR, agent, step id, head, record — is logged like a run's.
  // The run's own catch logs `executor.failed` and closes the record; this line is for everything
  // before it, where there is no record to close.
  private async executeInner(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions,
  ): Promise<ExecuteActivityResult> {
    const progress: AttemptProgress = { running: false };
    try {
      const ran =
        (await acceptedPublication(input)) ?? (await this.executeAttempt(input, opts, progress));
      await keepFixChanges(input, ran.result);
      return ran;
    } catch (error) {
      if (!progress.running) getLogger().error({ err: error }, 'executor.setup.failed');
      throw error;
    }
  }

  private async executeAttempt(
    input: ExecuteActivityInput,
    opts: ExecuteActivityOptions,
    progress: AttemptProgress,
  ): Promise<ExecuteActivityResult> {
    getLogger().info(
      {
        stepId: input.stepId ?? null,
        cycle: input.cycle ?? 1,
        panelRole: input.panel?.role ?? null,
      },
      'executor.start',
    );

    const activity = await getActivityCatalog().findByType(input.activityType);
    if (!activity) throw new UnknownActivityError(input.activityType);

    const cr = await getChangeRequestService().findById(input.changeRequestId);
    if (!cr) throw new ChangeRequestNotFoundError(input.changeRequestId);

    // The assignment in force, through the one CR-aware resolver — or, for a
    // panel member or consolidator, the agent the workflow names, never
    // resolved again (review-panels 3.1, 3.2; `agentForRun`).
    const agent = await agentForRun(input, cr.repositoryId);
    const agentConfig = agentConfigForAssignment(agent);

    // The record id is fixed BEFORE the insert so the step folder key can be
    // derived from it when the caller supplied no workflow step id.
    const recordId = input.recordId ?? randomUUID();
    // Step trail: `steps/<stepId>--<activityType>/cycle-<n>/` — stable folder
    // per ACTIVITY, one subfolder per gate round so re-runs never overwrite
    // history. The activity type is in the key because a gate step is one id
    // running several activities: at L2 four design reviewers deliver in the
    // same cycle, and keyed by the gate alone they would overwrite each
    // other's `result.json` (review-levels Phase 5). A phase step's id is the
    // template's, shared by every phase, so the phase number joins it too —
    // without it phase 2's review read phase 1's verdict as its own
    // (`resolveStepId`). A panel member adds its key (`…~m1`, review-panels
    // 3.2): its own folder, ticket slot and attempt count (`runStepId`).
    const stepId = await runStepId(input, recordId);
    const stepKey = buildStepKey(stepId, input.cycle ?? 1);
    // `parameters` is persisted, not just passed through. These are the facts
    // the WORKFLOW tells an activity and that the activity may never infer —
    // planning triage's `designWasSkipped`, design's `revision`, review's
    // `revisionId`. They arrived as an argument to this call and lived only in
    // memory for its duration, so anything that later re-derives this
    // activity's context could not see them.
    //
    // That is exactly what the interactive session does: opening a session for
    // a parked ticket rebuilds the gate context from the record, and with the
    // parameters unrecorded it had no choice but to pass `{}`. On
    // planning_triage the contract refuses that outright and the owner gets
    // "Session failed to start". On solution_design and design_review the
    // missing `revision` / `revisionId` just reads as null and the step runs
    // against the wrong revision — the same hole, failing quietly.
    //
    // Written on the record because the record is what outlives the call.
    //
    // `execution` (admin-ui-execution-and-defaults Phase 6) is what actually
    // ran — the CR Execution tab's locked rows read it to say "on what",
    // since the assignment that resolved it may change before anyone looks.
    const execution = executionOf(agent.id, agentConfig, agent.family);
    const inputData: Prisma.InputJsonValue = {
      ...flowForAttempt(input),
      activityType: input.activityType,
      changeRequestId: input.changeRequestId,
      phaseId: input.phaseId ?? null,
      stepKey,
      ...continuationInputData(input),
      parameters: stepParametersOf(input) as Prisma.InputJsonObject,
      execution: execution as unknown as Prisma.InputJsonObject,
      // A panel run's seat (review-panels 3.2); a single run has no key.
      ...(panelRecordFields(input) as { panel?: Prisma.InputJsonObject }),
      // A revise turn's failed list (obligation-list-review-and-scoped-revision 2.2): the CR page
      // reads the round's whole list from the doer's revise record.
      ...(input.failedList !== undefined &&
        input.failedList.length > 0 && {
          failedList: input.failedList as unknown as Prisma.InputJsonArray,
        }),
    };

    // The head this activity starts from, read before anything runs or is
    // provisioned (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a):
    // a redo returns the branch to the first one of the step's latest run.
    // Written once — a retry of the same record keeps the first attempt's.
    const headAtStart = await headAtStartOf(getGitService(), cr.repositoryId, cr.id);

    // Idempotent across Temporal retries (P9b-Task4): a stable `recordId`
    // (from workflowId+activityId) means a retry UPSERTs the same row — bumping
    // attemptNumber — instead of inserting a duplicate. `maxAttempts` left to
    // the schema default (3); it tracks workflow-level retries (Phase 5).
    const attemptNumber = input.attempt ?? 1;
    const isRetry = attemptNumber > 1;
    const baseData = {
      changeRequestId: input.changeRequestId,
      phaseId: input.phaseId ?? null,
      activityType: input.activityType,
      agentId: agent.id,
      status: 'in_progress',
      attemptNumber,
      inputData,
      correlationId: input.correlationId,
      headAtStart,
      // The build and queue that ran it (run-analysis-service 2.1).
      deploySha: env.DEPLOY_SHA,
      taskQueue: env.TEMPORAL_TASK_QUEUE,
      startedAt: new Date(),
    };
    if (this.captureStart)
      await this.preserveStart({
        worktree: cr.worktreePath,
        record: recordId,
        repository: cr.repositoryId,
        head: headAtStart,
        input,
        execution,
      });
    // Its place in the run history (activity-data-model 3.2): the run, the innermost round and the
    // seat, written in the insert. A retry keeps the place its record already has.
    const placed = await placeRecord(input, { activityRecordId: recordId, stepKey }, isRetry);
    // Opened through the CR store, the one writer of the attempt and its place (one-cr-store 5.2).
    const record = await getCrStore().attempts.start({
      id: recordId,
      ...baseData,
      inputData: inputData,
      placement: placed?.columns ?? null,
      retry: input.recordId !== undefined,
      placeOnRetry: placed?.onUpdate === true,
    });

    // Every line from here on is the record's (run-logging 5.1): its id, its attempt, its step
    // folder and phase are entered once, never written onto a line by hand.
    return withRunContext(
      {
        activityRecordId: record.id,
        stepAttempt: record.attemptNumber,
        stepKey,
        ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
      },
      () =>
        this.runRecordedAttempt({
          input,
          opts,
          progress,
          cr,
          agent,
          agentConfig,
          record,
          stepId,
          stepKey,
          inputData,
          headAtStart,
          attemptNumber,
          isRetry,
          placed,
        }),
    );
  }

  // The attempt once its record exists, inside the record's frame (5.1).
  private async runRecordedAttempt(attempt: {
    input: ExecuteActivityInput;
    opts: ExecuteActivityOptions;
    progress: AttemptProgress;
    cr: {
      id: string;
      repositoryId: string;
      crNumber: number;
      slug: string;
      featureBranchName: string | null;
      worktreePath: string | null;
    };
    agent: Awaited<ReturnType<typeof agentForRun>>;
    agentConfig: AgentConfig;
    record: { id: string; attemptNumber: number; inputData?: unknown };
    stepId: string;
    stepKey: string;
    inputData: Prisma.InputJsonValue;
    headAtStart: string | null;
    attemptNumber: number;
    isRetry: boolean;
    placed: RecordPlace | null;
  }): Promise<ExecuteActivityResult> {
    const { input, opts, progress, cr, agent, agentConfig, record, stepId, stepKey } = attempt;
    const { inputData, headAtStart, attemptNumber, isRetry, placed } = attempt;
    const log = getLogger();
    log.info({ agentId: agent.id, isRetry }, 'executor.record.created');

    const startedAtMs = Date.now();
    // Once per activity: the OTel baggage below and the wide `activity.completed`
    // line both read it, and resolving it before the run means a failure is
    // attributed to its client rather than logged as four nulls. Best-effort —
    // a CR whose chain will not resolve still runs, and still logs.
    const scope = await getScopeContextResolver()
      .resolve(input.changeRequestId)
      .catch((error: unknown) => {
        log.warn({ err: error }, 'executor.scope.unresolved');
        return null;
      });
    // A retry reuses the same record + UI node — don't re-announce `started`.
    if (!isRetry) {
      const startedData: CrActivityStartedData = {
        activityRecordId: record.id,
        activityType: input.activityType,
        phaseId: input.phaseId ?? null,
        agentId: agent.id,
        agentName: agent.name,
        attemptNumber: record.attemptNumber,
        stepKey,
        cycle: input.cycle ?? 1,
        ...panelEventFields(input),
      };
      await this.tryPublish({
        type: 'cr.activity.started',
        correlationId: input.correlationId,
        changeRequestId: input.changeRequestId,
        ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
        occurredAt: new Date().toISOString(),
        data: startedData as unknown as Record<string, unknown>,
      });
    }
    // The executor is the only writer of activity records: the bump lives
    // here, after the row exists, whatever the retry state.
    await getCrChangeNotifier().bump(input.changeRequestId, 'activity.started', input.phaseId);

    // What the record keeps of the attempt as it goes (run-analysis-service
    // 2.1), so the failure path writes whatever was reached.
    const kept: KeptAttempt = { trigger: null };
    // The run's thread a person watches, and the watch on its slot a person steps in through
    // (04-join-any-session), once the context names its seat.
    let hooks: StepInHooks = NO_STEP_IN_HOOKS;
    progress.running = true;
    try {
      // A merge conflict with the CR's target branch (merge-conflict-with-main
      // 1.6, 1.8): an activity that needs a mergeable base (the final review)
      // trial-merges the target first, and a redo whose update from the target
      // conflicted is raised as the same merge conflict for every activity —
      // stored, and refused with the target and files named, so the CR parks
      // as a merge conflict on the failed-record path below. A panel member
      // never trial-merges: the panel's one check runs on its consolidator's
      // run (review-panels 3.7); a redo's conflict still stops a member.
      await assertBaseMergeable({
        changeRequestId: input.changeRequestId,
        activityRecordId: record.id,
        activityType: input.activityType,
        check: checksMergeableBase(input),
      });
      // A redo whose update from main conflicted, or whose reset could not be
      // pushed, refuses every activity of the CR until a new redo replaces it
      // (stage 4, 9a "A conflict"): the step fails with the files named and
      // the CR parks, rather than running on a branch that is not what the
      // person asked for.
      await assertRedoPrepared(getRedoRequests(), input.changeRequestId);
      // A head an earlier step committed and could not push goes to origin before this step
      // starts (push-failure-and-redo-recovery 3.2); still failing, it waits for the next push.
      await this.pushPendingBeforeStep(cr);

      // Reviewer independence (review-levels Phase 4). Enforced HERE because
      // this is the only place that knows which agent row a step actually
      // resolved to — the gate picks the activity type, the resolver picks the
      // agent. Loud on failure: an L3 that quietly ran as an L2 would stamp the
      // change with a review it never got.
      //
      // Inside the try, AFTER the record exists, so a violation is a `failed`
      // activity record carrying the reason. Thrown before the insert it left
      // no row at all: the gate counted a missing verdict and sent the producer
      // round again, while the UI showed only the validators that did run and
      // no trace of the one that could not. A step that cannot run is a step
      // that ran and failed, not a step that never existed.
      //
      // A consolidator reads its members' records first: the panel's
      // independence is judged on their agents, and the agent is handed their
      // deliveries (review-panels 3.3, 3.4).
      const revision = await verifyTurn(input, agent.id, isCannedNull(agent));
      const members = await this.consolidatorMembers(input);
      const independence = await assertIndependence(input, cr.repositoryId, { ...agent }, members);
      await this.recordIndependenceWarning(record, inputData, independence.warning, agent);

      // The cancellation signal is a runtime handle, threaded onto the context
      // here (never through the gatherer's serialisable params).
      // Where the time goes (cr-retro 1.6): context, the agent's own loop, delivery.
      const contextStartedMs = Date.now();
      // Where the run's session sits (_plans/mvp-rework/01-session-resume.md, Decision 2): a later
      // attempt of the same seat resumes the session an interruption left. None without a workflow
      // step id — the run's step id is then its own record's, which no later attempt shares.
      const seat = seatOf({
        changeRequestId: cr.id,
        workflowStepId: input.stepId,
        runStepId: stepId,
        phaseId: input.phaseId ?? null,
        cycle: input.cycle ?? null,
        activityType: input.activityType,
        member: input.panel?.role === 'member' ? input.panel.key : null,
        run: input.run,
      });
      const fixedTree = await FixedTree.open({
        input,
        cr,
        agentConfig,
        stepId,
        recordId: record.id,
        seat,
      });
      const context = await this.agentContextFor(input, opts, {
        recordId: record.id,
        stepId,
        stepKey,
        agentConfig,
        family: agent.family,
        cr,
        excludeFamilies: independence.excludeFamilies,
        members,
        seat,
        fixedTree,
      });
      context.attempt = attemptNumber;
      const deliveryId = firstReviewDelivery(input);
      if (this.evidenceAssignment && deliveryId && evidenceAsked(input)) {
        context.reviewExperiment = await reviewExperiment(
          context,
          deliveryId,
          this.evidenceAssignment,
        );
      }
      log.info('executor.context.gathered');
      // A run that may ask the person, and a re-run carrying their answers (05-asking-the-person).
      await beginPersonAskAttempt({ input, context, stepId, stepKey });
      hooks = await withStepInHooks(context, input, {
        agentConfig,
        activityRecordId: record.id,
        stepId,
        customerId: scope?.customerId ?? null,
      });
      const contextMs = Date.now() - contextStartedMs;
      kept.contextMs = contextMs;
      kept.caps = context.caps;
      // Why this attempt runs (cr-retro 1.3): first, a send-back, a resume or a redo — for a placed
      // record, from its round (activity-data-model 3.5).
      kept.trigger = await emitStepAttemptStarted(getCrStore().attempts, {
        changeRequestId: input.changeRequestId,
        activityRecordId: record.id,
        activityType: input.activityType,
        phaseId: input.phaseId ?? null,
        stepId,
        stepKey,
        cycle: input.cycle ?? 1,
        temporalAttempt: attemptNumber,
        priorCommentCount: input.priorComments?.length ?? 0,
        ...(context.panel !== undefined && { panel: context.panel }),
        carriedOn: hooks.carriedOn,
        answerTo: input.answerTo,
        ...(placed !== null && {
          round: { roundId: placed.columns.roundId, seat: placed.seat, told: placed.told },
        }),
      });

      // What runs, before it runs (run-logging 5.2): a run that dies in its setup still says so.
      logAgentResolved(agent, agentConfig, context);
      const loopStartedMs = Date.now();
      const run = (): Promise<AgentResult> =>
        input.flowTurn?.role === 'publish'
          ? publishRevision(context, agent.id, revision)
          : this.runAgentWithCustomer(scope, agentConfig, context);
      const ran = await (fixedTree === null ? run() : fixedTree.around(opts.signal, run));
      // A run whose submit was accepted delivers even when its session could not be saved after
      // it (cr-diagnosis-finds-the-cause 1b.3); the driver noted the failure for this record.
      const saveFailure = takeSessionSaveFailure(record.id);
      await hooks.returned(ran);
      const agentLoopMs = Date.now() - loopStartedMs;
      kept.agentLoopMs = agentLoopMs;
      // An agent that raced the abort and still returned is NOT a success: the
      // record goes down the `failed` path below with the cancellation message
      // and the activity reports cancelled. Nothing after this line may persist
      // a result the operator asked to stop. A worker shutdown's abort keeps its own error
      // (`WorkerInterruptedError`), so the record says the run was interrupted.
      if (opts.signal?.aborted) {
        const reason: unknown = opts.signal.reason;
        throw reason instanceof ActivityCancelledError ? reason : new ActivityCancelledError();
      }
      log.info(
        { status: ran.status, attempts: ran.session?.attempt, agentLoopMs },
        'executor.agent.complete',
      );

      assertResultShape(ran);
      // What a worktree-writing doer delivered, as a tree — stamped before the record closes,
      // while its changes are still uncommitted (obligation-list-review-and-scoped-revision 3.5).
      // A final review's fix that asks for a design change closes `blocked`, so the gate parks it
      // for a person (final-review-sends-fixes-to-developer 2.3); its tree is stamped all the same.
      const result = withDesignChangeBlocked(
        await withDeliveredTree(ran, context, log, record.id),
        context,
      );

      // Phase 11 — two blocks, in this order. CLOSE the record first: the
      // agent's own result (status + outputData) is checkpointed the moment
      // it exists. Then DELIVER: artifacts, step output, comments, trace,
      // the store delivery and any code commit + push. A delivery failure leaves the record closed
      // as the agent left it and PARKS the step with `post-run: <reason>` —
      // the agent is never re-run to recover from a git hiccup.
      const deliverStartedMs = Date.now();
      await this.closeRecord(
        record.id,
        result,
        this.submitFacts(context, result),
        keptAtClose(agentConfig, result, kept.trigger, context),
        context.budgetContinuations?.owner,
      );
      await publishManagedCompletionReceipt(getCrStore(), context);
      await this.recordSaveFailure(record.id, saveFailure, log);
      const { result: delivered, trace } = await this.postRun(
        record.id,
        stepKey,
        agent.id,
        input,
        context,
        result,
        headAtStart,
      );
      const timing = { contextMs, agentLoopMs, deliverMs: Date.now() - deliverStartedMs };
      // The run's transcript files into the CR store before the attempt is ready to record, so
      // the recorder reads the copy (one-cr-store 7.3).
      await copyTranscripts(input.changeRequestId, record.id, log);
      await this.markAttemptWritten(record.id, timing, captureReady(delivered));

      const completedData: CrActivityCompletedData = {
        activityRecordId: record.id,
        activityType: input.activityType,
        phaseId: input.phaseId ?? null,
        agentId: agent.id,
        status: delivered.status,
        durationMs: Date.now() - startedAtMs,
        errorMessage: delivered.errorMessage ?? null,
        // The event payload is plain JSON; the typed union widens to a Record.
        outputData: (result.outputData ?? null) as unknown as Record<string, unknown> | null,
        ...panelEventFields(input),
        ...steppedInEventField(result),
      };
      await this.tryPublish({
        type: 'cr.activity.completed',
        correlationId: input.correlationId,
        changeRequestId: input.changeRequestId,
        ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
        occurredAt: new Date().toISOString(),
        data: completedData as unknown as Record<string, unknown>,
      });
      // After `postRun`: the step's delivery, comments and artifacts have landed.
      await getCrChangeNotifier().bump(input.changeRequestId, 'activity.completed', input.phaseId);

      this.logActivityCompleted({
        record,
        input,
        agentId: agent.id,
        agentName: agent.name,
        agentConfig,
        context,
        result: delivered,
        scope,
        trace,
        status: delivered.status,
        errorMessage: delivered.errorMessage ?? null,
        durationMs: Date.now() - startedAtMs,
        startedAtMs,
        timing,
      });

      return { activityRecordId: record.id, result: delivered };
    } catch (error) {
      // A save failure noted for a run that then failed anyway: the thrown error is the record's.
      takeSessionSaveFailure(record.id);
      await hooks.threw(error, opts.signal);
      const message = errorMessage(error);
      log.error({ err: error }, 'executor.failed');
      // Classified here, where the error and its cause chain are still in hand
      // (_plans/change-request-agent-interface.md 3.2): past this catch the workflow sees only
      // the message.
      const failureClass = thrownFailureClass(error, opts.signal?.aborted === true);
      await getCrStore().attempts.update(record.id, {
        status: 'failed',
        errorMessage: message,
        failureClass: failureClassJson(failureClass),
        // The thrown error's cause chain, innermost last, bounded and secret-scrubbed
        // (cr-diagnosis-finds-the-cause 1.4): the message alone is often a wrapper's.
        errorDetail: errorDetailOf(error),
        completedAt: new Date(),
        ...failedAttemptRows(agentConfig, kept),
      });
      await copyTranscripts(input.changeRequestId, record.id, log);

      const completedData: CrActivityCompletedData = {
        activityRecordId: record.id,
        activityType: input.activityType,
        phaseId: input.phaseId ?? null,
        agentId: agent.id,
        status: 'failed',
        durationMs: Date.now() - startedAtMs,
        errorMessage: message,
        outputData: null,
        ...panelEventFields(input),
      };
      await this.tryPublish({
        type: 'cr.activity.completed',
        correlationId: input.correlationId,
        changeRequestId: input.changeRequestId,
        ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
        occurredAt: new Date().toISOString(),
        data: completedData as unknown as Record<string, unknown>,
      });
      await getCrChangeNotifier().bump(input.changeRequestId, 'activity.failed', input.phaseId);

      this.logActivityCompleted({
        record,
        input,
        agentId: agent.id,
        agentName: agent.name,
        agentConfig,
        context: null,
        result: null,
        scope,
        trace: null,
        status: 'failed',
        errorMessage: message,
        durationMs: Date.now() - startedAtMs,
        startedAtMs,
      });

      throw error;
    }
  }

  // A delivered run's session save that failed after it (cr-diagnosis-finds-the-cause 1b.3): the
  // step goes on as delivered, and the failure is kept on its record — `error_detail`, the same
  // cause chain a failed record carries — and logged under the record. Nothing when none was noted.
  private async recordSaveFailure(
    activityRecordId: string,
    failure: unknown,
    log: Pick<ReturnType<typeof getLogger>, 'warn'>,
  ): Promise<void> {
    if (failure === undefined) return;
    log.warn({ err: failure }, 'executor.session_save_failed');
    await getCrStore().attempts.update(activityRecordId, {
      errorDetail: errorDetailOf(failure),
    });
  }

  // A consolidator's members, read from their records (review-panels 3.4);
  // null for any other run.
  private async consolidatorMembers(
    input: ExecuteActivityInput,
  ): Promise<LoadedPanelMember[] | null> {
    if (input.panel?.role !== 'consolidator') return null;
    const records = await getCrStore().attempts.find({ ids: [...input.panel.memberRecordIds] });
    return panelMembersOf(input.panel, records);
  }

  // A run that goes ahead although the L3 family rule is not met (R1): the
  // verdict on its record, `inputData.independence`, and a warning line. The
  // record's own `inputData` is the base — a retry's keeps its first attempt's.
  // Nothing to write when there is no warning.
  private async recordIndependenceWarning(
    record: { id: string; inputData?: unknown },
    written: Prisma.InputJsonValue,
    warning: IndependenceWarning | null,
    validator: AgentIdentity,
  ): Promise<void> {
    if (warning === null) return;
    const base =
      typeof record.inputData === 'object' && record.inputData !== null
        ? (record.inputData as Prisma.InputJsonObject)
        : (written as Prisma.InputJsonObject);
    await getCrStore().attempts.update(record.id, {
      inputData: { ...base, independence: warning as unknown as Prisma.InputJsonObject },
    });
    getLogger().warn(
      {
        activityRecordId: record.id,
        requirement: warning.requirement,
        verdict: warning.verdict,
        validator: { agentId: validator.id, name: validator.name, family: validator.family },
        producer: warning.producer,
      },
      'executor.independence.same_family',
    );
  }

  // ── The wide event ────────────────────────────────────────────────────────
  //
  // ONE structured line per activity, carrying every dimension and every
  // measure the run produced. Not a cost line: cost is one measure among
  // several, and the same fact answers latency, failure rate, rework, cache
  // efficiency and spend-per-client. A report is a `GROUP BY` over these
  // lines; an alert is a threshold on one of them.
  //
  // Emitted HERE because this is the only frame that holds all of it at once —
  // the agent config that resolved, the context that was gathered, the result,
  // the trace summary and the wall clock. The old `agent.run.cost` sat three
  // frames deeper and could see none of the first, third or last.
  //
  // Every id is joined by its NAME. Loki cannot reach the database, so a panel
  // grouped by `repositoryId` plots UUIDs and the lookup that would fix it is
  // exactly what a log store cannot do. Names also survive `db:seed`, which
  // remints every id and blanks any dashboard keyed on one.
  //
  // LINE CONTENT, never Loki labels: a CR id, a title, a client name are
  // high-cardinality, and a label per value is what wrecks Loki's index.
  // Alloy lifts `level` + `correlationId` and nothing else; queries reach
  // the rest through `| json`.
  //
  // Fired on the failure path too, with whatever exists at that point — a run
  // that died before its context was gathered is precisely the run an alert
  // wants to see, and a missing dimension is a null, not a dropped line.
  private logActivityCompleted(args: {
    record: { id: string; attemptNumber: number };
    input: ExecuteActivityInput;
    agentId: string;
    agentName: string;
    agentConfig: AgentConfig;
    context: AgentContext | null;
    result: AgentResult | null;
    scope: ScopeContext | null;
    trace: RecordAgentTraceSummary | null;
    status: string;
    errorMessage: string | null;
    durationMs: number;
    startedAtMs: number;
    // Set on a run that got as far as delivering (cr-retro 1.6).
    timing?: { contextMs: number; agentLoopMs: number; deliverMs: number };
  }): void {
    const { record, input, agentConfig, context, result, scope, trace } = args;
    const session = result?.session;
    const usage = session?.tokenUsage;
    const model = session?.model ?? agentConfig.model ?? null;
    // The ROUTE is the billable fact for a harness pointed at a provider: the
    // same Qwen is free on ml01 and metered through OpenRouter. The harness
    // that knows the route reports it on the run (`RunResult.provider`); one
    // that owns its model access reports none, and so does a step that ran no
    // model.
    const provider = session?.provider ?? null;
    // The same numbers, left for the audit interceptor's `activity.finished`.
    // It cannot read them off the activity's return value — that is an opaque
    // `unknown` to it, and it brackets activities with no model at all — so
    // the executor, which holds the run result, hands them over here. Written
    // before the interceptor's `finally` runs, by construction.
    recordActivityCost(record.id, {
      ...(usage !== undefined && {
        tokensInput: usage.inputTokens,
        tokensCachedInput: usage.cachedInputTokens ?? 0,
        tokensOutput: usage.outputTokens,
      }),
      // Same three-state rule as the log line below: no session at all means
      // no model ran, which is free; a session's `null` means unpriced.
      costUsd: session === undefined ? 0 : (session.estimatedCost ?? null),
      ...(model !== null && { model }),
      ...(session?.answeredModel !== undefined && { answeredModel: session.answeredModel }),
      ...(provider !== null && { provider }),
      ...(args.timing !== undefined && { timing: args.timing }),
    });
    // The same facts as a RATE, for "what are we burning per hour" and the
    // alert on it. Scraped from the WORKER — activities run there, so an
    // api-side endpoint would report zero forever. Counters only; the
    // per-CR question stays with `agent_sessions`, which this cannot answer
    // without unbounded label cardinality.
    observeActivity({
      activityType: input.activityType,
      harness: agentConfig.harness,
      provider: provider ?? 'none',
      model: model ?? 'none',
      status: args.status,
      durationMs: args.durationMs,
      ...(usage !== undefined && {
        tokensInput: usage.inputTokens,
        tokensCachedInput: usage.cachedInputTokens ?? 0,
        tokensOutput: usage.outputTokens,
      }),
      costUsd: session === undefined ? 0 : (session.estimatedCost ?? null),
    });
    getLogger().info(
      {
        // ── join keys ──
        activityRecordId: record.id,
        changeRequestId: input.changeRequestId,
        workflowId: input.workflowId ?? null,
        // Which code produced this run. The task queue carries the workflow
        // version (`rogo-v<N>`) and the sha the container was built from — the
        // two things a "costs jumped on Tuesday" question needs to diff
        // across. Read from env because the onion forbids an agents-layer
        // import of the temporal layer, and env owns both already.
        taskQueue: env.TEMPORAL_TASK_QUEUE,
        deploySha: env.DEPLOY_SHA,
        promptHash: session?.promptHash ?? null,
        configHash: session?.configHash ?? null,
        templateSha: session?.templateSha ?? null,
        // ── what ran ──
        activityType: input.activityType,
        activityRole: context?.activityRole ?? null,
        activityOutputShape: context?.activityOutputShape ?? null,
        structuredContract: context?.structuredContract ?? null,
        stepId: input.stepId ?? null,
        phaseId: input.phaseId ?? null,
        phaseNumber: context?.phase?.phaseNumber ?? null,
        totalPhases: context?.phase?.totalPhases ?? null,
        // Rework and retries are different failures wearing the same shape: a
        // cycle is the REVIEWER sending work back, an attempt is Temporal
        // re-running a step that threw. Alerting on the sum of them would fire
        // on the wrong thing half the time.
        cycle: input.cycle ?? 1,
        attemptNumber: record.attemptNumber,
        // The producer this run sits apart from, absent on a producer.
        independence: input.independence ?? null,
        // A panel run's seat (review-panels 3.7): member and key, or
        // consolidator; null for a single agent's run.
        panel: input.panel === undefined ? null : panelTagOf(input.panel),
        // ── who ran it ──
        agentId: args.agentId,
        agentName: args.agentName,
        agentType: agentConfig.type,
        harness: agentConfig.harness,
        mode: agentConfig.mode,
        model,
        provider,
        effort: agentConfig.effort,
        ...fastRan(agentConfig, agentConfig.harness),
        authMode: agentConfig.authMode,
        // The ceilings, so "was this run cut short by its own cap" is a query
        // rather than a guess — the first question when a step returns thin.
        ...turnCapOf(agentConfig, context?.caps),
        maxBudgetUsd: agentConfig.maxBudgetUsd,
        taskBudgetTokens: agentConfig.taskBudgetTokens,
        // ── how it went ──
        status: args.status,
        errorMessage: args.errorMessage,
        waitingOnSlot: result?.waiting?.slot ?? null,
        waitingOnTicketId: result?.waiting?.ticketId ?? null,
        turns: trace?.recorded ?? 0,
        flaggedTurns: trace?.flagged ?? 0,
        // ── what it cost ──
        durationMs: args.durationMs,
        startedAt: new Date(args.startedAtMs).toISOString(),
        tokensInput: usage?.inputTokens ?? 0,
        tokensCachedInput: usage?.cachedInputTokens ?? 0,
        tokensOutput: usage?.outputTokens ?? 0,
        totalTokens: usage?.totalTokens ?? 0,
        // What the provider billed. `null` = NOT PRICED (billed, amount not
        // reported); `0` = free — a local unauthenticated endpoint, or no
        // model at all (a system/null agent returns no session). Do not
        // `?? 0` a session's null — the two are different facts and the log
        // line is read as an audit record. Same rule as `BaseAgent.execute`.
        costUsd: session === undefined ? 0 : (session.estimatedCost ?? null),
        // Spend against the agent's caps, counted as a budget should count it:
        // uncached input + output, never cache reads, and dollars
        // (pipeline-efficiency #15c). REPORT ONLY — nothing stops a run on it
        // until real runs have calibrated the caps (`budgetSpendOf`).
        budget: budgetSpendOf(
          usage,
          session === undefined ? 0 : (session.estimatedCost ?? null),
          agentConfig,
        ),
        // What OUR prompt decisions put in front of the model, by the context
        // requirement that contributed it — the spend lever we control.
        promptBytes: session?.promptBytes ?? null,
        // ── who it was for: the org chain, id and name ──
        changeRequestNumber: context?.changeRequestNumber ?? null,
        changeRequestTitle: context?.changeRequestTitle ?? null,
        repositoryId: scope?.repositoryId ?? context?.repositoryId ?? null,
        repositoryName: scope?.repositoryName ?? context?.repositoryName ?? null,
        projectId: scope?.projectId ?? null,
        projectName: scope?.projectName ?? null,
        productId: scope?.productId ?? null,
        productName: scope?.productName ?? null,
        customerId: scope?.customerId ?? null,
        customerName: scope?.customerName ?? null,
        clientId: scope?.clientId ?? null,
        clientName: scope?.clientName ?? null,
      },
      'activity.completed',
    );
  }

  // The checkpoint: the agent's result on the record, before anything that
  // can fail for reasons the agent had nothing to do with.
  // Every row of the attempt is written — the session rows during the run,
  // the trace, comments and commit in `postRun` — so the Run Recorder may
  // capture it. A step left waiting on a person is stamped by the verdict
  // projection instead (run-analysis-service 2.5).
  private async markAttemptWritten(
    activityRecordId: string,
    timing: AttemptTiming,
    ready: boolean,
  ): Promise<void> {
    await getCrStore().attempts.update(activityRecordId, {
      timing: { ...timing },
      ...(ready && { captureReadyAt: new Date() }),
    });
  }

  private async closeRecord(
    activityRecordId: string,
    result: AgentResult,
    submits: SubmitFacts,
    kept: {
      caps: AttemptCaps;
      trigger?: AttemptTrigger;
      documentsDelivered?: DocumentsDelivered;
    },
    continuationOwner?: NonNullable<AgentContext['budgetContinuations']>['owner'],
  ): Promise<void> {
    // ActivityOutput is a plain-JSON union; widen through unknown for Prisma.
    const retainedOutput = await checkpointContinuationOutput(
      activityRecordId,
      result,
      getArtifactPersister(),
      continuationOwner,
    );
    const outputData = retainedOutput as Prisma.InputJsonValue | undefined;
    // The draft's refusals, read before the result replaces the draft they
    // live in. A step with no submit tool has none to keep.
    const submitRejections =
      submits.submitAttempts === null ? null : await this.draftRejections(activityRecordId);
    // A failed or blocked result's class (3.2), in the same update as the status it explains.
    const failureClass = resultFailureClass(result);
    await getCrStore().attempts.update(activityRecordId, {
      // A run a person stepped into (04-join-any-session) is no failure: `stepped_in`. A run that
      // asked the person (05) ended its attempt on the ask: `asked`.
      status: recordStatusOf(result),
      ...(outputData !== undefined && { outputData }),
      errorMessage: result.errorMessage ?? null,
      ...(failureClass !== null && { failureClass: failureClassJson(failureClass) }),
      ...submits,
      ...(submitRejections !== null && { submitRejections }),
      caps: kept.caps,
      ...(kept.trigger !== undefined && { trigger: kept.trigger }),
      ...(kept.documentsDelivered !== undefined && {
        documentsDelivered: kept.documentsDelivered,
      }),
      completedAt: new Date(),
    });
  }

  private async draftRejections(activityRecordId: string) {
    const row = await getCrStore().attempts.get(activityRecordId);
    return draftRejectionsOf(row?.outputData ?? null);
  }

  // Why this step ended the way it did, written in the SAME update as the
  // status so the two can never disagree (1d). Derived from the RAW captured
  // turns — before redaction, and before anything else reads them.
  private submitFacts(context: AgentContext, result: AgentResult): SubmitFacts {
    const evidence = submitEvidenceOf(result.session?.turns ?? [], this.submitToolOf(context));
    return {
      // null, not 0, for a step that has no submit tool at all: "made no
      // submits" and "could not make one" are different facts.
      submitAttempts: this.submitToolOf(context) === null ? null : evidence.attempts,
      lastRejection:
        evidence.lastRejection === undefined ? null : rejectionLine(evidence.lastRejection),
      // The HARNESS says where it wrote its record; nothing here branches on
      // which harness that was (`LaunchProfile.sessionLogPath`).
      sessionPath: result.session?.sessionPath ?? null,
    };
  }

  private submitToolOf(context: AgentContext): string | null {
    if (context.structuredContract === null) return null;
    try {
      return getStructuredContract(context.structuredContract).submitTool;
    } catch (error: unknown) {
      // An unregistered contract id is a wiring bug the engine reports loudly
      // on its own; it must not also cost the record its status write.
      getLogger().debug(
        { err: error, contract: context.structuredContract },
        'executor.contract.unregistered',
      );
      return null;
    }
  }

  // Everything after the agent: documents + FileArtifact rows, the step
  // output, a reviewer's StepComment (P6-D8), accepted decisions, the trace,
  // and the step's store delivery (its receipt — never a commit), then any code
  // commit + push. All through the shared persister and git
  // service. A failure here is returned as a `blocked` result with
  // `post-run: <reason>` — the record keeps the agent's status and output, and
  // the reason as its `deliveryError`.
  private async postRun(
    activityRecordId: string,
    stepKey: string,
    agentId: string,
    input: ExecuteActivityInput,
    context: AgentContext,
    result: AgentResult,
    headAtStart: string | null,
  ): Promise<{ result: AgentResult; trace: RecordAgentTraceSummary | null }> {
    // A run a person stepped into delivered nothing (04-join-any-session), nor did a run that asked
    // the person (05): its trace is kept, and nothing else — no artifacts, no step output, no
    // commit. The worktree stays as it left it.
    if (result.steppedIn !== undefined || result.waiting?.ask !== undefined) {
      const trace = await this.persistAgentTrace(
        activityRecordId,
        input.correlationId,
        context,
        result,
      );
      return { result, trace };
    }
    try {
      const persister = getArtifactPersister();
      // A structured result's documents were written by the engine as part of
      // the run (one path for every host); only prose artifacts land here.
      if (result.outputData?.shape !== 'structured') {
        await persister.persistArtifacts(activityRecordId, stepKey, agentId, context, result);
      }
      await persister.persistStepOutput(
        activityRecordId,
        stepKey,
        input.activityType,
        context,
        result,
      );
      const trace = await this.persistAgentTrace(
        activityRecordId,
        input.correlationId,
        context,
        result,
      );
      const stamp = await this.deliver(
        activityRecordId,
        input.activityType,
        context,
        result,
        headAtStart,
      );
      return { result: withOutputStamp(result, stamp), trace };
    } catch (error) {
      const reason = errorMessage(error);
      getLogger().error({ err: error }, 'executor.post_run.failed');
      const parked = `post-run: ${reason}`;
      // On the record the page reads (failures-always-visible 1.1): `status`
      // stays the agent's, so gates and Resume read it as before; this says
      // why the step parked. Resume runs the step on a new record, so it is
      // never cleared.
      await getCrStore().attempts.update(activityRecordId, {
        deliveryError: parked,
        // Why it parked, typed (3.2): a dropped push is infrastructure, anything else delivery.
        failureClass: failureClassJson(postRunFailureClass(reason)),
      });
      return { result: { ...result, status: 'blocked', errorMessage: parked }, trace: null };
    }
  }

  private async pushPendingBeforeStep(cr: {
    id: string;
    repositoryId: string;
    featureBranchName: string | null;
    worktreePath: string | null;
  }): Promise<void> {
    if (cr.featureBranchName === null) return;
    const branch = cr.featureBranchName;
    const repo = await getRepositoryService().findById(cr.repositoryId);
    if (!repo) return;
    const gitLimits = await gitLimitsForCr(cr.id);
    const pushPending = () =>
      pushPendingHead(getGitService(), {
        repositoryId: repo.id,
        repoUrl: repo.repoUrl,
        branch,
        retry: gitLimits.push,
      });
    // Inside the worktree's delivery chain, like every push (early-lint-and-lint-limits 4.10): a
    // step can start while another runs beside it (the base run beside the design steps).
    await (cr.worktreePath === null
      ? pushPending()
      : serialisedByWorktree(cr.worktreePath, pushPending));
  }

  private async deliver(
    activityRecordId: string,
    activityType: string,
    context: AgentContext,
    result: AgentResult,
    headAtStart: string | null,
    // What the record's output gains from the delivery — the final review's fix's commit and its
    // functional area check (final-review-sends-fixes-to-developer 2.4); null for any other.
  ): Promise<Record<string, unknown> | null> {
    // The step's files into Rogo's store and its worktree folder — never a commit
    // (_plans/cr-lands-as-one-commit.md 1.1): the store revision is the step's receipt.
    const files = resultFilesFor(getDeliverableSpec(activityType), result, new Date());
    if (files === null) return null;
    const delivered = await deliverStepFiles({
      changeRequestId: context.changeRequestId,
      activityRecordId,
      worktreePath: context.worktreePath,
      crNumber: context.changeRequestNumber,
      crSlug: context.changeRequestSlug,
      stepKey: context.stepKey,
      files,
      extraPaths: result.artifacts.map((a) => a.relativePath),
    });
    // The code the step delivered on: the branch head now (D2) — what a redo, a seed and the run
    // record read code state from.
    const sha = await getGitService().worktreeHead(context.repositoryId, context.changeRequestId);
    getLogger().info(
      { sha, revisions: delivered.revisions, files: files.map((f) => f.file) },
      'executor.delivered',
    );
    await getCrStore().attempts.update(activityRecordId, { deliveredSha: sha });
    // What the step's code changed since it started (cr-retro 1.8a).
    if (sha !== null) {
      await emitGitDelivered({
        changeRequestId: context.changeRequestId,
        activityRecordId,
        activityType,
        phaseId: context.phase?.phaseId ?? null,
        repositoryId: context.repositoryId,
        headAtStart,
        deliveredSha: sha,
        ...(context.panel !== undefined && { panel: context.panel }),
      });
    }
    // What the delivery promoted for the target repository to keep — a decision or policy file an
    // approval made real, the known facts handed to it — is a code commit of its own, so it lands
    // with the change (cr-lands-as-one-commit 2.4); the CR folder's documents are not among them.
    const kept = await commitKeptRecords(getGitService(), {
      worktreePath: context.worktreePath,
      repositoryId: context.repositoryId,
      crNumber: context.changeRequestNumber,
      branch: context.changeRequestBranch,
      paths: result.artifacts.map((a) => a.relativePath),
    });
    if (kept.committed) getLogger().info({ sha: kept.sha }, 'executor.kept_records_committed');
    // A final fix that asked for a design change applies nothing of its code: the tree goes back
    // to the head it delivered on (final-review-sends-fixes-to-developer 2.3).
    await discardDesignChangeFix(context, result, getGitService());
    // The final review's fix commits the rest of the tree: no `phase_committer` follows a
    // change-request-scope revise (2.4). Stamped on the record now, so the next round reads it
    // even when the push below fails.
    const fix: FinalFixCommit | null = isFinalFixDelivery(context, result)
      ? await commitFinalFix(context, getGitService())
      : null;
    if (fix !== null) {
      await getArtifactPersister().mergeOutputData(
        activityRecordId,
        fixStampOf(result.outputData, fix.stamp),
      );
    }
    // Origin gets the branch when it has a new code commit (Phase 3): a step's record is no commit,
    // so a delivery alone pushes nothing. A repository without a pushable remote fails loud here
    // (the fixture bare is one).
    if (fix?.committed !== true && !kept.committed) return finalFixOutcome(fix);
    const repo = await getRepositoryService().findById(context.repositoryId);
    if (!repo) throw new Error(`repository ${context.repositoryId} not found`);
    const gitLimits = await gitLimitsForCr(context.changeRequestId);
    const push = () =>
      getGitService().pushBranch(repo.id, repo.repoUrl, context.changeRequestBranch, {
        retry: gitLimits.push,
      });
    // Every push runs inside the worktree's delivery chain, so no other commit or push overlaps it
    // and it always sends the branch's newest head: a panel's runs deliver into one worktree at
    // once (review-panels 3.7), and the base run delivers beside the design steps
    // (early-lint-and-lint-limits 4.10).
    const pushStartedMs = Date.now();
    // A push that dropped its connection after its retries keeps the step done: its commit is
    // made, and the next push sends it (push-failure-and-redo-recovery Phase 3).
    const pushed = await pushOrDefer(
      getGitService(),
      {
        repositoryId: repo.id,
        branch: context.changeRequestBranch,
        head: () => getGitService().worktreeHead(repo.id, context.changeRequestId),
      },
      () => serialisedByWorktree(context.worktreePath, push),
    );
    if (!pushed.deferred) {
      getLogger().info(
        { sha, branch: context.changeRequestBranch, durationMs: Date.now() - pushStartedMs },
        'executor.pushed',
      );
    }
    return finalFixOutcome(fix);
  }

  private gatherContext(
    input: ExecuteActivityInput,
    activityRecordId: string,
    stepKey: string,
    agentConfig: AgentConfig,
  ): Promise<AgentContext> {
    return getContextGatherer().gather({
      correlationId: input.correlationId,
      activityType: input.activityType,
      changeRequestId: input.changeRequestId,
      ...(input.phaseId !== undefined && { phaseId: input.phaseId }),
      activityRecordId,
      stepKey,
      agentConfig,
      ...(input.priorComments !== undefined && { priorComments: input.priorComments }),
      ...(input.failedList !== undefined && { failedList: input.failedList }),
      ...(input.designCorrection === undefined ? {} : { designCorrection: input.designCorrection }),
      ...(input.reviewedDeliveries === undefined
        ? {}
        : { reviewedDeliveries: input.reviewedDeliveries }),
      ...(input.upstream === undefined ? {} : { upstream: input.upstream }),
      ...(input.reviewed === undefined ? {} : { reviewed: input.reviewed }),
      ...(input.stepSources === undefined ? {} : { stepSources: input.stepSources }),
      ...completionExecutionFieldsOf(input),
      // The creating Temporal workflow's id, verbatim — interactive tickets
      // store it as their signal target (request-intake §2.2).
      ...(input.workflowId !== undefined && { workflowId: input.workflowId }),
      parameters: stepParametersOf(input),
      // Tags what the gatherer emits with the run's seat (review-panels 5.3).
      ...(input.panel !== undefined && { panel: input.panel }),
    });
  }

  // G1/G5/G7 — capture the per-turn agent trace (redacted + audited) to
  // agent_turns, appended to the attempt (one-cr-store 9.4: no trace.ndjson in
  // the CR folder), and the run's model requests to model_requests.
  // Best-effort inside.
  private async persistAgentTrace(
    activityRecordId: string,
    correlationId: string,
    context: AgentContext,
    result: AgentResult,
  ): Promise<RecordAgentTraceSummary> {
    const summary = await recordAgentTrace({
      agentSessionId: result.session?.sessionId,
      activityRecordId,
      changeRequestId: context.changeRequestId,
      correlationId,
      turns: result.session?.turns ?? [],
      ...(result.session?.requests !== undefined && { requests: result.session.requests }),
      // The entry the agent runs, as its session row names it (BaseAgent).
      modelEntryId: context.agentConfig.modelEntryId,
      // Who ran it, as the session row names them (BaseAgent `endedWith`).
      harness: result.session?.harness ?? context.agentConfig.harness,
      model: result.session?.model ?? context.agentConfig.model,
      captureContent: env.CAPTURE_AGENT_CONTENT,
      audit: {
        worktreePath: context.worktreePath,
        additionalDirectories: [context.crDocsDir],
      },
      ...(context.panel !== undefined && { panel: context.panel }),
    });

    return summary;
  }

  // Swallow publish errors — a Redis blip mustn't fail the activity. The
  // snapshot endpoint reads durable DB state on reconnect, so a lost event
  // doesn't desync the UI for long.
  private async tryPublish(event: WorkflowEvent): Promise<void> {
    try {
      await this.eventPublisher.publish(event);
    } catch (error) {
      getLogger().warn({ type: event.type, err: error }, 'executor.publish.failed');
    }
  }
}

// A run a person stepped into says so on its `cr.activity.completed` (04-join-any-session).
function steppedInEventField(result: AgentResult): Pick<CrActivityCompletedData, 'steppedIn'> {
  return result.steppedIn === undefined ? {} : { steppedIn: result.steppedIn };
}

// What a headless run is watched and stepped into through (04-join-any-session), and their end.
interface StepInHooks {
  // The attempt claimed a carried-on step-in and carries its session on (trigger `carry_on`).
  readonly carriedOn: boolean;
  // The run returned, or threw: the step-in's row follows (`step-in-attempt.ts`), the watch
  // stops, the thread's queued events are written. Once, whichever comes first.
  returned(result: AgentResult): Promise<void>;
  threw(error: unknown, signal: AbortSignal | undefined): Promise<void>;
}

const NO_STEP_IN_HOOKS: StepInHooks = {
  carriedOn: false,
  returned: () => Promise.resolve(),
  threw: () => Promise.resolve(),
};

// The step-in around the attempt — a carried-on step-in claimed first, which sets the seat the
// run's session (and so its thread) is keyed by — the run's thread, its events handed to the agent
// through the context, and, for every headless run but a panel member's (a blocked member stops its
// panel and no member record stands for the step), the watch on its slot, handed on as the run's
// intervention.
async function withStepInHooks(
  context: AgentContext,
  input: ExecuteActivityInput,
  run: {
    agentConfig: AgentConfig;
    activityRecordId: string;
    stepId: string;
    customerId: string | null;
  },
): Promise<StepInHooks> {
  const said: { thread?: RunThread } = {};
  const attempt = await beginStepInAttempt({
    input,
    context,
    recordId: run.activityRecordId,
    stepId: run.stepId,
    agentConfig: run.agentConfig,
    note: (text) => {
      said.thread?.onEvent({ kind: 'system.note', actor: 'system', level: 'info', text });
    },
  });
  const thread = await openRunThread({
    seat: context.seat,
    agentConfig: run.agentConfig,
    activityRecordId: run.activityRecordId,
    activityType: context.activityType,
    changeRequestId: context.changeRequestId,
    customerId: run.customerId,
  });
  if (thread !== undefined) {
    context.onEvent = thread.onEvent;
    said.thread = thread;
  }
  const interventions = findRunInterventions();
  const watched =
    interventions !== undefined &&
    run.agentConfig.mode === 'headless' &&
    input.panel?.role !== 'member';
  const watch = watched ? interventions.watch(context.changeRequestId, context.stepKey) : undefined;
  if (watch !== undefined) context.intervention = withNotesInThread(watch, thread);
  let ended = false;
  const end = async (settle: () => Promise<void>): Promise<void> => {
    if (ended) return;
    ended = true;
    watch?.stop();
    await settle().catch((error: unknown) => {
      getLogger().warn({ err: error }, 'executor.step_in.settle_failed');
    });
    await thread?.flush();
  };
  return {
    carriedOn: attempt.carriedOn !== null,
    returned: (result) => end(() => attempt.returned(result)),
    threw: (error, signal) => end(() => attempt.threw(error, signal)),
  };
}

// The attempt's ended sessions' transcript files copied into the CR store (one-cr-store 7.3). A
// copy that fails is logged and never the step's: the sweep copies it on its next pass.
async function copyTranscripts(
  changeRequestId: string,
  activityRecordId: string,
  log: Pick<ReturnType<typeof getLogger>, 'warn'>,
): Promise<void> {
  try {
    await findTranscriptCopy()?.copyAttempt(changeRequestId, activityRecordId);
  } catch (error) {
    log.warn({ err: error }, 'executor.transcript_copy_failed');
  }
}

// A note the runner takes (a person looking at a copy of the run sent it) is logged in the run's
// thread as the person's text, `via: 'note'`, as it lands with the model.
function withNotesInThread(
  watch: RunInterventionWatch,
  thread: RunThread | undefined,
): RunInterventionWatch {
  if (thread === undefined) return watch;
  return {
    ...watch,
    takeNote: () => {
      const text = watch.takeNote();
      if (text !== null) thread.onEvent({ kind: 'owner.text', actor: 'owner', text, via: 'note' });
      return text;
    },
  };
}

// The facts the WORKFLOW tells an activity and that it may never infer
// (planning triage's `designWasSkipped`, …) plus the gate's cycle, which
// design and review read as the revision under review (Phase 12). Persisted
// on the record AND handed to the gathered context, so a later re-derivation
// (an interactive session, the finalizer) sees exactly what the run saw.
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
    ...fastRan(config, config.harness),
    // The lineage that runs (subscription-fallback D9), and the main link: a
    // chained run that moves on rewrites both after it ran.
    family,
    link: 0,
  };
}

// What runs a step, written once before it runs (run-logging 5.2): the agent row that is its
// execution profile, the harness, model and effort it runs, the caps it is held to and its seat
// on a panel. The ids are the frame's.
function logAgentResolved(
  agent: { id: string; name: string; family: string | null },
  config: AgentConfig,
  context: AgentContext,
): void {
  getLogger().info(
    {
      agentId: agent.id,
      profile: agent.name,
      mode: config.mode,
      harness: config.harness,
      model: config.model,
      effort: config.effort,
      ...fastRan(config, config.harness),
      family: agent.family,
      caps: context.caps ?? null,
      maxBudgetUsd: config.maxBudgetUsd,
      panelRole: context.panel?.role ?? null,
      panelKey: context.panel?.role === 'member' ? context.panel.key : null,
    },
    'executor.agent.resolved',
  );
}

// The worktree's restore for a run that writes it on an agent with a
// subscription chain (D6, Q10): the content as this attempt found it,
// snapshotted now — before the agent starts — and put back if the run fails
// over to the next link. Absent for a read-only run, which never changes the
// worktree, and for an agent with no chain, which never fails over.
async function workspaceRestore(
  context: Omit<AgentContext, 'signal' | 'deadlineAt'>,
  config: AgentConfig,
  cr: { id: string; repositoryId: string },
  fixedTree: FixedTree | null,
): Promise<(() => Promise<void>) | undefined> {
  if (fixedTree !== null) return () => fixedTree.restore();
  if ((config.subscriptionFallbacks ?? []).length === 0) return undefined;
  const contract = context.structuredContract;
  if (contract === null || getStructuredContract(contract).writesWorktree !== true) {
    return undefined;
  }
  const git = getGitService();
  const snapshot = await git.snapshotWorktree(cr.repositoryId, cr.id);
  return () => git.restoreWorktree(cr.repositoryId, cr.id, snapshot);
}

// A successful structured delivery of a contract that writes the worktree, with the working
// tree it delivered as a tree id (`deliveredTree`, obligation-list-review-and-scoped-revision
// 3.5): the base a revise of it is diffed against — through every retry, since it lives on the
// record, pinned by a ref so no `gc` prunes it while the CR lives. Taken here, inside the activity:
// the changes stay uncommitted through the gate and `phase_committer` commits them after, so only
// the tree object holds them now. Taken with the delivery-only exclusion set and marked with it
// (`treeExclusion`, plan-review-on-the-shared-doer-reviewer-base 4.3): the tree its reviewer is
// dispatched on is taken the same way and compared with it. A snapshot that
// fails is logged and left off — the scope rule then reads the self-reported files only. A
// delivery that reaches its record through finalize instead — a person's or a `user_session`
// `result.json`, a hosted session's submit — is stamped there (`contract-finalize.ts`).
async function withDeliveredTree(
  result: AgentResult,
  context: Omit<AgentContext, 'signal' | 'deadlineAt'>,
  log: Pick<ReturnType<typeof getLogger>, 'warn'>,
  recordId: string,
): Promise<AgentResult> {
  const output = result.outputData;
  const contract = context.structuredContract;
  if (
    result.status !== 'success' ||
    output?.shape !== 'structured' ||
    contract === null ||
    getStructuredContract(contract).writesWorktree !== true
  ) {
    return result;
  }
  try {
    const pinned = await pinDeliveredTree(
      {
        changeRequestId: context.changeRequestId,
        worktreePath: context.worktreePath,
        crDocsDir: context.crDocsDir,
        repositoryId: context.repositoryId,
      },
      recordId,
    );
    // A level's record takes it under `delivered` with its marker, through its writer; any other
    // at the top, unmarked, as before (no reviewer compares it).
    return {
      ...result,
      outputData: inDeliveryLayout(output)
        ? (amendDelivery(output as unknown as Record<string, unknown>, {
            delivered: pinned,
          }) as unknown as typeof output)
        : { ...output, [DELIVERED_TREE_KEY]: pinned.deliveredTree },
    };
  } catch (error) {
    log.warn({ err: error }, 'executor.delivered_tree.failed');
    return result;
  }
}

// The final review's fix's stamp, once it is pushed — or its refusal, raised as a delivery failure
// (the step parks `post-run: …`): a functional area check that could not be computed never passes.
function finalFixOutcome(fix: FinalFixCommit | null): Record<string, unknown> | null {
  if (fix === null) return null;
  if (fix.refusal !== null) throw new Error(fix.refusal);
  return { ...fix.stamp };
}

// The delivered result with what its delivery stamped on the record's output, so the workflow
// reads the same output the record holds.
function withOutputStamp(result: AgentResult, stamp: Record<string, unknown> | null): AgentResult {
  if (stamp === null || result.outputData === null) return result;
  return {
    ...result,
    outputData: { ...result.outputData, ...fixStampOf(result.outputData, stamp) },
  };
}

// What a final fix's commit stamps on its record: on a level's record the developer's extension
// parts (`committed`, `sha`, `branch`, `functionalAreaCheck` — top-level keys of their own),
// validated through the record's writer; on any other the same keys as they are.
function fixStampOf(output: unknown, stamp: object): Record<string, unknown> {
  if (inDeliveryLayout(output)) {
    amendDelivery(output as Record<string, unknown>, { extensions: { ...stamp } });
  }
  return { ...stamp };
}

// The change request's headless run caps (step-execution-limits 3.1), from its
// frozen settings. A change request with no snapshot, or one whose snapshot
// predates these settings (CR-5), reads each setting's default — the values
// the harnesses used before the caps were settings.
async function headlessRunCapsOf(changeRequestId: string): Promise<HeadlessRunCaps> {
  const frozen = await getFrozenSettings().read(changeRequestId);
  return resolveHeadlessRunCaps((setting) => frozenValue(frozen, setting));
}

async function roundsAndCopyFor(
  seat: SessionSeat | null,
  context: Omit<AgentContext, 'signal' | 'deadlineAt'>,
  run: { agentConfig: AgentConfig; cr: { id: string; repositoryId: string } },
  fixes = false,
): Promise<{ rounds: RoundSessions | undefined; lookOnlyCopy: LookOnlyCopyAccess | undefined }> {
  const rounds = seat === null ? undefined : await roundSessionsFor(seat);
  const keptId = rounds === undefined || seat === null ? undefined : keptCopyIdOf(seat);
  return {
    rounds,
    lookOnlyCopy: fixes ? undefined : lookOnlyCopyFor(context, run.agentConfig, run.cr, keptId),
  };
}

// A copy of the CR worktree for a look-only run whose agent's main or any
// fallback link runs on a harness that cannot hold one (`readOnly: 'checked'`,
// codex-look-only-steps.md). The subscription gate opens one per such link
// that runs, and reads and removes it before anything else. Absent for a
// writing run, and for an agent with no `checked` link: without it the gate
// skips a `checked` link on a look-only run (`not_read_only`).
function lookOnlyCopyFor(
  context: Omit<AgentContext, 'signal' | 'deadlineAt'>,
  config: AgentConfig,
  cr: { id: string; repositoryId: string },
  keptId?: string,
): LookOnlyCopyAccess | undefined {
  const contract = context.structuredContract;
  if (contract === null || getStructuredContract(contract).writesWorktree === true) {
    return undefined;
  }
  const harnesses = [
    config.harness,
    ...(config.subscriptionFallbacks ?? [])
      .filter((link) => isKnownProfile(link.profile))
      .map((link) => executionProfile(link.profile).harness),
  ];
  if (!harnesses.some((harness) => harnessCapabilities(harness).readOnly === 'checked')) {
    return undefined;
  }
  return reviewCopy(cr.repositoryId, cr.id, keptId);
}

// The status the record closes with: the agent's, or `stepped_in` for a run a person stepped into
// (04), or `asked` for a run that asked the person (05) — no failure and no delivery.
function recordStatusOf(result: AgentResult): string {
  if (result.steppedIn !== undefined) return 'stepped_in';
  if (result.waiting?.ask !== undefined) return 'asked';
  return result.status;
}

// Every row of the attempt is written: a step left waiting on a person is stamped by the verdict
// projection instead (run-analysis-service 2.5) — but an attempt that asked the person is over,
// and captured now (05).
function captureReady(result: AgentResult): boolean {
  return result.status !== 'waiting' || result.waiting?.ask !== undefined;
}

// Every status the record write can receive, spelled out (Phase 10): a new
// member of `AgentStatus` fails typecheck here instead of flowing into the
// record as an unknown string. `waiting` must say what it waits on.
function assertResultShape(result: AgentResult): void {
  switch (result.status) {
    case 'success':
    case 'failed':
    case 'blocked': {
      return;
    }
    case 'waiting': {
      if (result.waiting === undefined) {
        throw new ResultShapeError(
          'a waiting result must name its ticket and slot (AgentResult.waiting)',
        );
      }
      return;
    }
    default: {
      result.status satisfies never;
    }
  }
}

// The caps an attempt ran under and what it spent against them, as the wide
// `activity.completed` line reports them — kept on the record
// (`activity_records.caps`, run-analysis-service 2.1). The agent's own caps:
// a chained run's link ran with its own (`SubscriptionRunLink`), named on its
// session row.
interface AttemptCaps {
  maxTurns: number | null;
  // The setting `maxTurns` came from (_plans/agent-run-caps-as-settings.md 2.5); null for a
  // profile's fixed cap. Absent on a record written before it existed.
  maxTurnsSetting: string | null;
  maxBudgetUsd: number | null;
  taskBudgetTokens: number | null;
  budget: ReturnType<typeof budgetSpendOf> | null;
}

interface AttemptTiming {
  contextMs?: number;
  agentLoopMs?: number;
  deliverMs?: number;
}

// What the executor keeps of the attempt as it goes, so the failure path
// writes whatever was reached.
interface KeptAttempt {
  contextMs?: number;
  agentLoopMs?: number;
  trigger: AttemptTrigger | null;
  // The change request's frozen run caps, once the context has them.
  caps?: HeadlessRunCaps | undefined;
}

// The turn cap the run was held to: a headless run's is the frozen setting in its harness's unit
// or its profile's fixed cap (`effectiveMaxTurns`); any other mode records the agent's own.
function turnCapOf(
  agentConfig: AgentConfig,
  caps: HeadlessRunCaps | undefined,
): Pick<AttemptCaps, 'maxTurns' | 'maxTurnsSetting'> {
  if (agentConfig.mode !== 'headless') {
    return { maxTurns: agentConfig.maxTurns, maxTurnsSetting: null };
  }
  return {
    maxTurns: effectiveMaxTurns(agentConfig, caps ?? defaultHeadlessRunCaps()),
    maxTurnsSetting: maxTurnsSettingOf(agentConfig),
  };
}

function capsOf(
  agentConfig: AgentConfig,
  caps: HeadlessRunCaps | undefined,
  result: AgentResult | null,
): AttemptCaps {
  return {
    ...turnCapOf(agentConfig, caps),
    maxBudgetUsd: agentConfig.maxBudgetUsd,
    taskBudgetTokens: agentConfig.taskBudgetTokens,
    budget: result === null ? null : budgetOf(agentConfig, result),
  };
}

function budgetOf(agentConfig: AgentConfig, result: AgentResult): ReturnType<typeof budgetSpendOf> {
  const session = result.session;
  // No session means no model ran: free. A session's null means unpriced.
  const cost = session === undefined ? 0 : (session.estimatedCost ?? null);
  return budgetSpendOf(session?.tokenUsage, cost, agentConfig);
}

// The attempt's own columns written with its result.
function keptAtClose(
  agentConfig: AgentConfig,
  result: AgentResult,
  trigger: AttemptTrigger | null,
  context: AgentContext,
): { caps: AttemptCaps; trigger?: AttemptTrigger; documentsDelivered?: DocumentsDelivered } {
  return {
    caps: capsOf(agentConfig, context.caps, result),
    ...(trigger !== null && { trigger }),
    ...(context.documents !== null && {
      documentsDelivered: documentsDeliveredOf(context.documents),
    }),
  };
}

// The attempt's own columns on the failure path: whatever it reached (the
// failed session rows were filed before the error got here), and ready to
// capture.
function failedAttemptRows(agentConfig: AgentConfig, kept: KeptAttempt) {
  const timing: AttemptTiming = {
    ...(kept.contextMs !== undefined && { contextMs: kept.contextMs }),
    ...(kept.agentLoopMs !== undefined && { agentLoopMs: kept.agentLoopMs }),
  };
  return {
    timing: { ...timing },
    caps: capsOf(agentConfig, kept.caps, null) as unknown as Prisma.InputJsonObject,
    ...(kept.trigger !== null && { trigger: kept.trigger as Prisma.InputJsonObject }),
    captureReadyAt: new Date(),
  };
}

function continuationInputData(input: ExecuteActivityInput): Prisma.InputJsonObject {
  return {
    ...(input.flowTurn && { flowTurn: input.flowTurn as unknown as Prisma.InputJsonObject }),
    ...(completionExecutionFieldsOf(input) as unknown as Prisma.InputJsonObject),
    ...(input.designCorrection === undefined
      ? {}
      : { designCorrection: input.designCorrection as unknown as Prisma.InputJsonObject }),
    ...(input.reviewedDeliveries === undefined
      ? {}
      : { reviewedDeliveries: input.reviewedDeliveries as unknown as Prisma.InputJsonArray }),
    // The run's upstream by id (plan-review-on-the-shared-doer-reviewer-base 3.2), persisted as
    // given: the hosted session and the finalizer read it back off the record, and the correction
    // evidence holds a round's reviewers to the ids they were handed.
    ...(input.upstream === undefined ? {} : { upstream: input.upstream }),
    ...(input.reviewed === undefined ? {} : { reviewed: input.reviewed }),
    ...(input.stepSources === undefined ? {} : { stepSources: input.stepSources }),

    ...(input.answerTo === undefined ? {} : { answerTo: input.answerTo }),
    ...(input.budgetContinuationOwner === undefined
      ? {}
      : {
          budgetContinuationOwner: budgetContinuationOwnerSchema.parse(
            input.budgetContinuationOwner,
          ),
        }),
  };
}

async function acceptedPublication(
  input: ExecuteActivityInput,
): Promise<ExecuteActivityResult | null> {
  const turn = input.flowTurn;
  if (turn?.role !== 'publish' || input.recordId !== undefined) return null;
  const published = await latestProducerAttempt(getCrStore().attempts, {
    changeRequestId: input.changeRequestId,
    phaseId: input.phaseId ?? null,
    activityType: turn.producer,
  });
  const seat = published?.inputData?.['flowTurn'];
  if (
    !published ||
    !isRecord(seat) ||
    seat['role'] !== 'publish' ||
    seat['revisionId'] !== turn.revisionId
  )
    return null;
  getLogger().info(
    { activityRecordId: published.id, revisionId: turn.revisionId },
    'executor.publication.already_accepted',
  );
  return {
    activityRecordId: published.id,
    result: {
      status: 'success',
      outputData: (published.outputData ?? null) as AgentResult['outputData'],
      artifacts: [],
    },
  };
}

async function keepFixChanges(input: ExecuteActivityInput, result: AgentResult): Promise<void> {
  const turn = input.flowTurn;
  if (turn?.role !== 'publish' || result.status !== 'success') return;
  try {
    const { changeRequestId } = input;
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null) throw new ChangeRequestNotFoundError(changeRequestId);
    await recordFixChanges({
      changeRequestId,
      repositoryId: cr.repositoryId,
      reviewId: turn.revisionId,
    });
  } catch (error) {
    getLogger().warn(
      { err: error, revisionId: turn.revisionId },
      'executor.fix_changes.capture_failed',
    );
  }
}

async function verifyTurn(
  input: ExecuteActivityInput,
  actorId: string,
  canned: boolean,
): Promise<unknown> {
  const turn = input.flowTurn;
  if (!turn) return;
  const attempts = getCrStore().attempts;
  const scope = { changeRequestId: input.changeRequestId, phaseId: input.phaseId ?? null };
  const base = await latestProducerAttempt(attempts, { ...scope, activityType: turn.producer });
  const verdict =
    turn.role === 'publish'
      ? await latestProducerAttempt(attempts, { ...scope, activityType: turn.reviewer })
      : null;
  assertTurnEvidence(input, actorId, base, verdict, canned);
  return readReviewRevision(verdict?.outputData);
}

async function publishRevision(
  context: AgentContext,
  agentId: string,
  revision: unknown,
): Promise<AgentResult> {
  const host = createFinalizeHost(revision, (input, accepted) =>
    completeAcceptedSubmission(input, accepted, findCompletionWorkspaceFactory()?.forRun(context), {
      fresh: true,
      persistValidation: (recordId, patch) =>
        getArtifactPersister().mergeOutputData(recordId, patch),
    }),
  );
  const result = await runContractActivity(context, host, agentId);
  return result.delivered
    ? { status: 'success', outputData: result.output, artifacts: result.artifacts }
    : { status: 'failed', outputData: null, artifacts: [], errorMessage: result.message };
}

function reviewSeat(input: ExecuteActivityInput, seat: SessionSeat | null) {
  return input.flowTurn ? null : seat;
}
async function reviewProfile(input: ExecuteActivityInput, fixes: boolean) {
  if (input.flowTurn?.role !== 'review') return {};
  const store = getCrStore();
  const owners = reviewNoteOwners(
    await store.attempts.list(input.changeRequestId),
    input.reviewed?.recordId,
  );
  const record = owners.length > 0 ? await store.read(input.changeRequestId) : undefined;
  const comments = record?.view.comments;
  const reviewHandoff = owners.flatMap((id) =>
    commentsOfAttempt(comments, id)
      .filter((note) => note.authorType === 'agent')
      .map((note) => note.commentText),
  );
  return {
    reviewAndDoProducer: input.flowTurn.producer,
    reviewHandoff,
    ...(fixes && { reviewAndDoWrites: true }),
  };
}
function evidenceAsked(input: ExecuteActivityInput): boolean {
  return input.flowTurn?.role === 'review' && input.flowTurn.evidence === true;
}

function flowForAttempt(input: ExecuteActivityInput) {
  return input.flowTurn ? { doerFlow: input.flowTurn.flow } : {};
}
