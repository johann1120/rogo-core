import { activityTypeDefinition } from '../../../core/activities/activity-types.js';
import { reviewSession } from '../../../core/doer-flows/doer-review-and-do/session.js';
// The executor-side adapter onto the activity engine (Phase 12): an agent
// that holds an `AgentContext` and a host runs the activity's contract
// through the ONE engine. Infrastructure resolves the ports from the
// registry; the engine itself is handed them explicitly.

import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import { seatSessionKey } from '../../../../agent-execution/core/domain/session-anchor.js';
import { responseLimitOf } from '../../../../agent-execution/core/ports/session-tool-pager.js';
import { knownFactsEnginePorts } from '../../../../governance/core/known-facts/engine-port.js';
import { getLogger } from '../../../../logger.js';
import { getAuditEmitter } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { runQuestionsPort } from '../../../../run-insights/core/ports/RunQuestions.port.js';
import { resolvePlanPhaseId } from '../../../core/activities/plan-phase-id.js';
import { completionRunContextFieldsOf } from '../../../core/domain/completion-input.js';
import { activityOwner } from '../../../core/domain/run-owner.js';
import { verificationLimitsOf } from '../../../core/domain/verification-policy.js';
import { getArtifactPersister } from '../../../core/ports/ArtifactPersister.port.js';
import { findAskJudge } from '../../../core/ports/AskJudge.port.js';
import { findClaimDisputes } from '../../../core/ports/ClaimDisputes.port.js';
import { findPersonAskStore } from '../../../core/ports/PersonAsks.port.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../core/ports/PlanFileStore.port.js';
import { getStepCommentService } from '../../../core/ports/StepCommentService.port.js';
import {
  functionalAreaListPorts,
  reviewProtocolPorts,
} from '../../../core/review-protocol/engine-ports.js';
import { runToolsPorts } from '../../../core/run-tools/registry.js';
import { runReadsPorts } from '../../../core/scope/run-reads.js';
import type {
  ActivityHost,
  EngineOutcome,
  EngineRunContext,
  PersonAskPorts,
} from '../../../core/structured-contract/index.js';
import { contractForRun, createEngine } from '../../../core/structured-contract/index.js';
import { workTreePorts } from '../../../core/verification/work-tree-port.js';

export async function runContractActivity(
  context: AgentContext,
  host: ActivityHost,
  agentId: string,
  // The run's harness's tool-result ceiling (`HarnessCapabilities.toolResultChars`,
  // model-step-tools 1.2): what its tools page within. Absent: the default.
  harness: { toolResultChars?: number | null } = {},
): Promise<EngineOutcome> {
  if (context.structuredContract === null) {
    throw new Error(`${context.activityType} declares no structured contract`);
  }
  // Built for the change request's frozen settings (settings-registry 5.1 / 5.2a): the prompt's
  // schema section, the advertised tool, the submit gate and its re-parse all take the caps it
  // started with — for a single agent, a panel member, a consolidator and the Null agent alike.
  // The reader is lazy: a contract that takes no setting never reads them.
  // A revise (its execute input carries a failed list) takes the doer's revise variant
  // (obligation-list-review-and-scoped-revision 3.2).
  const contract = await contractForRun(
    context.structuredContract,
    context.changeRequestId,
    (changeRequestId) => getFrozenSettings().read(changeRequestId),
    {
      ...(context.stepParameters['findingProtocol'] === 2 && { findingProtocol: 2 as const }),
      ...(context.testSelection !== undefined && { testSelection: context.testSelection }),
      revise:
        !(context.designCorrection !== undefined && context.panel?.role === 'member') &&
        (context.failedList?.length ?? 0) > 0,
    },
  );
  const engine = createEngine({
    persister: getArtifactPersister(),
    comments: getStepCommentService(),
    audit: getAuditEmitter(),
    ...runQuestionsPort(),
    ...reviewProtocolPorts(),
    ...functionalAreaListPorts(),
    ...knownFactsEnginePorts(),
    ...personAskPorts(),
    ...runToolsPorts(),
    ...workTreePorts(),
    ...runReadsPorts(),
  });
  if (context.reviewAndDoProducer) {
    const id = activityTypeDefinition(context.reviewAndDoProducer)?.structuredContract;
    if (!id) throw new Error('Missing producer contract');
    const producer = await contractForRun(
      id,
      context.changeRequestId,
      (cr) => getFrozenSettings().read(cr),
      {
        ...(context.stepParameters['findingProtocol'] === 2 && { findingProtocol: 2 as const }),
        ...(context.testSelection !== undefined && { testSelection: context.testSelection }),
      },
    );
    const { revisionDocuments } = context;
    if (revisionDocuments === undefined) throw new Error('Missing revision document context');
    const combined = reviewSession(
      contract,
      producer,
      getStepCommentService(),
      {
        authorType: 'agent',
        authorId: agentId,
        activityRecordId: context.activityRecordId,
        changeRequestId: context.changeRequestId,
      },
      context.reviewed?.recordId,
      () => workTreePorts().workTree.treeOf(context.worktreePath, context.crDocsDir),
    );
    return engine.runActivity(
      { contract: combined.contract, activityRole: context.activityRole, reviewAndDo: true },
      {
        ...host,
        obtainSubmission: async (input) => {
          await combined.attach(input, revisionDocuments);
          return host.obtainSubmission(input);
        },
      },
      {
        ...(await engineContextOf(context, agentId)),
        toolResponseLimit: responseLimitOf(harness.toolResultChars),
      },
    );
  }
  return await engine.runActivity({ contract, activityRole: context.activityRole }, host, {
    ...(await engineContextOf(context, agentId)),
    toolResponseLimit: responseLimitOf(harness.toolResultChars),
  });
}

export async function engineContextOf(
  context: AgentContext,
  agentId: string | null,
): Promise<EngineRunContext> {
  return {
    owner: activityOwner(context.activityRecordId, context.changeRequestId),
    ...(context.budgetContinuations === undefined
      ? {}
      : { budgetContinuations: context.budgetContinuations }),
    ...(context.loadContinuationHandoff === undefined
      ? {}
      : { loadContinuationHandoff: context.loadContinuationHandoff }),
    activityRecordId: context.activityRecordId,
    changeRequestId: context.changeRequestId,
    phaseId: context.phase?.phaseId ?? null,
    planPhaseId: await resolvePlanPhaseId(
      {
        phaseId: context.phase?.phaseId ?? null,
        ...(context.phase !== null && { phaseNumber: context.phase.phaseNumber }),
        worktreePath: context.worktreePath,
        crDocsDir: context.crDocsDir,
      },
      {
        readPhase: (id) => getPhaseService().findById(id),
        readLegacyPlan: (worktree, docs) =>
          getPlanFileStore().read(worktree, docs, context.changeRequestId),
        onError: (error) => {
          getLogger().warn({ err: error }, 'contract_run.plan_phase_id.unresolved');
        },
      },
      {
        completionPolicy: context.completionPolicy,
        upstreamReads: context.upstreamRead,
        reviewed: context.reviewed,
      },
    ),
    activityType: context.activityType,
    // The run's frozen check limits, for a tool that runs a repository check (`run_check`).
    verificationLimits: verificationLimitsOf(context.caps),
    crNumber: context.changeRequestNumber,
    crSlug: context.changeRequestSlug,
    crTitle: context.changeRequestTitle,
    worktreePath: context.worktreePath,
    crDocsDir: context.crDocsDir,
    stepKey: context.stepKey,
    priorOutputs: context.priorOutputs,
    stepParameters: context.stepParameters,
    ...(context.designCorrection === undefined
      ? {}
      : { designCorrection: context.designCorrection }),
    ...(context.reviewedDeliveries === undefined
      ? {}
      : { reviewedDeliveries: context.reviewedDeliveries }),
    ...(context.upstream === undefined ? {} : { upstream: context.upstream }),
    ...(context.reviewed === undefined ? {} : { reviewed: context.reviewed }),
    ...completionRunContextFieldsOf({
      ...context,
      ...(context.generation === undefined ? {} : { completionGeneration: context.generation }),
    }),
    documents: context.documents,
    // The date the ADR files are stamped with. Read HERE, in infrastructure,
    // and passed down — `core/` renderers stay pure functions of their inputs.
    today: new Date().toISOString().slice(0, 10),
    agentId,
    // A panel run's place on its panel (review-panels 3.4); a single agent's
    // run carries none.
    ...(context.panel !== undefined && { panel: context.panel }),
    // A run that may ask the person (05-asking-the-person), its session's key, where its judge is
    // resolved, and the draft a re-run carrying the answers picks up.
    ...(context.askPerson !== undefined && { askPerson: context.askPerson }),
    ...(context.seat !== undefined && { sessionKey: seatSessionKey(context.seat) }),
    repositoryId: context.repositoryId,
    ...(context.hydrateFrom !== undefined && { hydrateFrom: context.hydrateFrom }),
  };
}

// The ports `ask_person` needs, when they are wired (05-asking-the-person).
function personAskPorts(): { personAsks?: PersonAskPorts } {
  const store = findPersonAskStore();
  if (store === undefined) return {};
  const judge = findAskJudge();
  // Where an ask on a claim dispute is kept for the review bench (verified-review-cycle 3.4).
  const disputes = findClaimDisputes();
  return {
    personAsks: {
      store,
      ...(judge !== undefined && { judge }),
      ...(disputes !== undefined && { disputes }),
    },
  };
}
