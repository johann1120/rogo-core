// Assembles AgentContext by reading CR docs from the worktree and looking up
// the CR + Repository through their service ports. Phase 4 supports the four
// CR document directives; `source_files_in_phase` landed with the developer
// agent (Phase 7) and `prior_output` with the design stage (machinery §3) —
// the only cross-activity data channel there is.

/* eslint-disable security/detect-non-literal-fs-filename */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { CompletionDeclaration, PlanFilePhase, UpstreamRef } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentContext, PhaseContext } from '../../../../agent-execution/core/domain/agent.js';
import {
  compileAreaIndex,
  listRepoFiles,
} from '../../../../governance/core/code-map-driven-governance/area-map.js';
import {
  type AreaMapBrief,
  areaMapBrief,
  unclaimedFoldersNear,
} from '../../../../governance/core/code-map-driven-governance/brief.js';
import { resolveCrReadScope } from '../../../../governance/core/code-map-driven-governance/cr-read-scope.js';
import { decisionQueryAreas } from '../../../../governance/core/design-decision-driven-governance/relevance.js';
import type { ProducerClaim } from '../../../../governance/core/document-driven-governance/profile.js';
import {
  type DocumentRunPosition,
  resolveDocumentsForActivity,
} from '../../../../governance/core/document-driven-governance/resolve.js';
import type { ProducerLedger } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import {
  attestationContextFor,
  blockingClaimsOf,
  producerLedgersOf,
} from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import {
  type DecisionScope,
  getDecisionMemory,
} from '../../../../governance/core/ports/DecisionMemory.port.js';
import { crLogger, getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { isAbsence } from '../../../../shared/core/domain/absent-on.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { resolvePlanPhaseId } from '../../../core/activities/plan-phase-id.js';
import { savedCompletionForRun } from '../../../core/completion/saved-read.js';
import { crDocsDirRel as crDocsDirRelOf } from '../../../core/deliverables/index.js';
import { crDocumentsProfileRel, STEPS_DIR } from '../../../core/deliverables/layout.js';
import { readDoerDelivery } from '../../../core/doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import { toldAssuranceLevel } from '../../../core/domain/assurance-level.js';
import {
  type ContextRequirement,
  contextRequirementsSchema,
} from '../../../core/domain/context-requirement-schema.js';
import type { CrAreas } from '../../../core/domain/cr-areas.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import {
  crFunctionalAreasOf,
  currentFunctionalAreaList,
  renderFunctionalAreaList,
} from '../../../core/domain/functional-area-list.js';
import type { GatherContextParams } from '../../../core/domain/inputs.js';
import type { UpstreamReads } from '../../../core/domain/prior-output.js';
import {
  readRequiredVerificationFacts,
  type UnreadableFactSource,
} from '../../../core/domain/required-verification-facts.js';
import { currentRunRecordsOf } from '../../../core/domain/run-history-scope.js';
import { isReviewableChange } from '../../../core/domain/worktree-path-policy.js';
import { readGateDefinition } from '../../../core/gate-history/definition.js';
import { passedDownBriefFor } from '../../../core/levels/passed-down.js';
import { redoInstructionsFor } from '../../../core/pipeline/redo/applied.js';
import { getActivityCatalog } from '../../../core/ports/ActivityCatalog.port.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import type { IContextGatherer } from '../../../core/ports/ContextGatherer.port.js';
import {
  type CrHistoryInput,
  resolveCrHistoryBuilder,
} from '../../../core/ports/CrHistoryBuilder.port.js';
import { findCrStore } from '../../../core/ports/CrStore.port.js';
import { findFunctionalAreaListStore } from '../../../core/ports/FunctionalAreaListStore.port.js';
import { getPhaseService } from '../../../core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../../core/ports/PlanFileStore.port.js';
import { getRedoRequests } from '../../../core/ports/RedoRequests.port.js';
import type { DoerProtocolAdapter } from '../../../core/review-protocol/adapter.js';
import {
  CHECKPOINT_DIFF_FILE,
  deliveredTreesOf,
} from '../../../core/review-protocol/checkpoint-brief.js';
import { renderCycleBrief } from '../../../core/review-protocol/cycle-brief.js';
import { protocolPositionOf } from '../../../core/review-protocol/deliveries.js';
import { collectPriorOutputForRun } from '../../../core/review-protocol/engine-ports.js';
import { exactDesignReviseBase } from '../../../core/review-protocol/exact-design-delivery.js';
import { exportProvenanceOf } from '../../../core/review-protocol/export-provenance.js';
import { exactGatherContextOf } from '../../../core/review-protocol/gather-upstream.js';
import { protocolRunState } from '../../../core/review-protocol/history.js';
import type { ReviseBase } from '../../../core/review-protocol/revise-base.js';
import { reviseForDocuments } from '../../../core/review-protocol/revise-base.js';
import type { ReviseRunInput } from '../../../core/review-protocol/revise-run.js';
import {
  renderCorrectionMemberBrief,
  renderReviseBrief,
  reviseBaseOf,
  reviseRunHistory,
} from '../../../core/review-protocol/revise-run.js';
import {
  contractAnswersObligations,
  contractAttestsCode,
  contractAttestsObligations,
} from '../../../core/structured-contract/index.js';
import { triageLocations } from '../../../core/structured-contract/prior-outputs.js';
import { protocolContractLookup } from '../../../core/structured-contract/protocol-lookup.js';
import {
  contractReadsUpstreamVerdicts,
  getStructuredContract,
} from '../../../core/structured-contract/registry.js';
import {
  runReadsSettledUpstream,
  settledUpstreamSection,
} from '../../../core/structured-contract/settled-upstream-run.js';

// An activity can only run on a CR that has its branch; null is the window
// between the row insert and the worktree, and nothing runs in it.
function recordedBranch(cr: ChangeRequest): string {
  if (cr.featureBranchName === null) throw new Error(`CR ${cr.id} has no feature branch`);
  return cr.featureBranchName;
}

const CR_DOC_FILES: Record<
  'requirements_doc' | 'design_doc' | 'plan_doc' | 'phase_plan_doc',
  { file: string; field: 'requirements' | 'design' | 'plan' | 'phasePlan' }
> = {
  requirements_doc: { file: 'requirements.md', field: 'requirements' },
  // The design moved into `design/` when it became a rendered document set
  // (design-stage req §3) — the same move `assessment/` made, and for the
  // same reason: three analyst-role activities used to collide on one
  // filename in the CR docs root.
  design_doc: { file: 'design/design.md', field: 'design' },
  plan_doc: { file: 'plan.yaml', field: 'plan' },
  phase_plan_doc: { file: 'phase-plan.md', field: 'phasePlan' },
};

export class ContextGatherer implements IContextGatherer {
  async gather(params: GatherContextParams): Promise<AgentContext> {
    const cr = await getChangeRequestService().findById(params.changeRequestId);
    if (!cr) throw new ChangeRequestNotFoundError(params.changeRequestId);

    const repo = await getRepositoryService().findById(cr.repositoryId);
    if (!repo) throw new Error(`Repository ${cr.repositoryId} not found`);

    const activity = await getActivityCatalog().findByType(params.activityType);
    if (!activity) throw new Error(`Activity ${params.activityType} not found`);

    const worktreePath = await getGitService().resolveWorktreePath(cr.repositoryId, cr.id);
    const crDocsDirRel = crDocsDirRelOf(cr.crNumber, cr.slug);
    const crDocsDir = path.join(worktreePath, crDocsDirRel);
    const definition = await gateDefinitionOf(cr.id);

    // History section — resolved per activity (exact type → role → base);
    // the base just references the on-disk step trail, a gate's producer and
    // reviewers get the round-by-round gate history (gate-history-builder).
    const reviewComments = params.priorComments ?? [];
    const historyBuilder = resolveCrHistoryBuilder(params.activityType, activity.role);
    const historyInput: CrHistoryInput = {
      activityType: params.activityType,
      activityRole: activity.role,
      crDocsDirRel,
      stepKey: params.stepKey,
      phaseId: params.phaseId ?? null,
      repositoryId: cr.repositoryId,
      changeRequestId: cr.id,
      changeRequestBranch: recordedBranch(cr),
      worktreePath,
      stepParameters: params.parameters ?? {},
      reviewComments,
    };
    const history = await historyBuilder.build(historyInput);

    const files: AgentContext['files'] = {
      requirements: null,
      design: null,
      plan: null,
      phasePlan: null,
    };

    // Phase block — loaded once when this is a phase-level activity (P7-D7).
    let phase: PhaseContext | null = null;
    if (params.phaseId !== undefined) {
      const phaseSvc = getPhaseService();
      const row = await phaseSvc.findById(params.phaseId);
      if (row) {
        const allPhases = await phaseSvc.findByCrId(cr.id);
        const total = allPhases.length;
        phase = {
          phaseId: row.id,
          phaseNumber: row.phaseNumber,
          totalPhases: total,
          description: row.description ?? '',
          files: [],
          steps: [],
        };
      }
    }

    // One bounded readdir walk per gather, not three. `documentsFor`,
    // `areaMapIfWanted` and `readScopeFor` each wanted the same listing of the
    // same worktree at the same instant; they now share one promise.
    //
    // Sized honestly: on a small repo this is milliseconds, and the baseline
    // puts all of context assembly at ~4% of the critical path. It is here
    // because it is free and obviously right, not because it is a lever
    // (cr-test-pipeline-latency Phase 2).
    let repoFiles: Promise<string[]> | null = null;
    const listFiles = (): Promise<string[]> => {
      repoFiles ??= listRepoFiles(worktreePath);
      return repoFiles;
    };

    const requirements = parseRequirements(params.activityType, activity.contextRequirements);
    const exactContext = await exactGatherContextOf(params, cr.id, definition, {});
    const priorOutputs = exactContext.priorOutputs;
    // `read_scope` and `decision_memory` are resolved AFTER the loop: both
    // are derived from the CR's classified areas, which only exist once
    // `prior_output` has been collected. Order inside `contextRequirements`
    // must not decide whether an activity gets a scope or ranked precedent.
    const scopePrefixes: string[] = [];
    let wantsDecisionMemory = false;
    let wantsAreaMap = false;
    let documentsMode: 'resolve' | 'pinned' | null = null;

    for (const req of requirements) {
      switch (req.kind) {
        case 'area_map': {
          wantsAreaMap = true;
          break;
        }
        case 'requirements_doc':
        case 'design_doc':
        case 'plan_doc':
        case 'phase_plan_doc': {
          const meta = CR_DOC_FILES[req.kind];
          files[meta.field] = await readCrDoc(req.kind, crDocsDir, params.phaseId !== undefined);
          break;
        }
        case 'assessment_docs': {
          // Reference by path (never inline) — same contract as the CR docs.
          files.assessmentDocs = await listStageDocs(crDocsDir, crDocsDirRel, 'assessment');
          break;
        }
        case 'design_docs': {
          const designDocs = await listStageDocs(crDocsDir, crDocsDirRel, 'design');
          files.designDocs = withoutExcluded(designDocs, req.exclude);
          break;
        }
        case 'decision_memory': {
          wantsDecisionMemory = true;
          break;
        }
        case 'source_files_in_phase': {
          // Surface the phase's in-scope file paths (paths only — the agent
          // reads contents on demand from the worktree). They come from
          // `plan.yaml`'s steps — the planner SAID which files each step
          // touches, so nothing has to guess. This used to scrape
          // `phase-plan.md` for anything that looked like a path, which
          // picked up prose as often as files (`plan-phases-and-steps.md`
          // recommendation 11).
          if (phase) {
            const planned = await plannedPhase(worktreePath, crDocsDir, cr.id, phase.phaseNumber);
            phase.steps = planned?.steps ?? [];
            phase.files = [...new Set(phase.steps.flatMap((step) => step.files))];
            // The functional areas this phase creates (15-functional-domain-gates).
            phase.createsFunctionalAreas = planned?.createsFunctionalAreas ?? [];
          }
          break;
        }
        case 'prior_output': {
          // A directive on a side of the run's gate (`of`) reads the frozen row this run holds;
          // a run without one reads the default tables, as a definitionless roster does.
          await collectPriorOutputForRun(
            priorOutputs,
            req,
            params.activityType,
            cr.id,
            exactContext.upstreamReads,
            definition,
          );
          break;
        }
        case 'read_scope': {
          scopePrefixes.push(req.prefix);
          break;
        }
        case 'documents': {
          documentsMode = req.mode;
          break;
        }
      }
    }

    // The CR's functional area list (15-functional-domain-gates); for a CR from before it, the
    // analyst's classification — never the requester's guess (R5.7).
    const areas = crFunctionalAreasOf(await currentFunctionalAreaList(cr.id), priorOutputs);
    if (scopePrefixes.length > 0) {
      files.readScope = await readScopeFor(worktreePath, listFiles, areas, scopePrefixes);
    }
    const decisionMemory: AgentContext['decisionMemory'] = wantsDecisionMemory
      ? await retrieveDecisions({ changeRequestId: cr.id, worktreePath }, cr.title, areas)
      : [];
    // The whole map, compiled off the worktree — the same compile the
    // contract's gate context runs, so the areas the architect is shown are
    // the areas its submit is judged against — plus the unclaimed folders
    // around where the triage said the work is (Phase 5).
    const areaMap = await areaMapIfWanted(wantsAreaMap, worktreePath, listFiles, priorOutputs);
    // Also area-dependent, so also post-loop. Same shared resolution the
    // interactive session calls — the parity test holds the two together.
    const documents = await documentsFor(
      worktreePath,
      listFiles,
      params.activityType,
      documentsMode,
      areas,
      {
        crNumber: cr.crNumber,
        slug: cr.slug,
        correlationId: params.correlationId,
        changeRequestId: cr.id,
        activityRecordId: params.activityRecordId,
        phaseId: phase?.phaseId ?? null,
        panel: params.panel,
      },
      {
        claims: blockingClaimsOf(priorOutputs),
        ledgers: producerLedgersOf(priorOutputs),
        attests: contractAttestsObligations(activity.structuredContract),
        attestsCode: contractAttestsCode(activity.structuredContract),
        filesConformance: contractAnswersObligations(activity.structuredContract),
      },
      // Where this run sits, for the path scoping at delivery (#12a).
      {
        repositoryId: cr.repositoryId,
        changeRequestId: cr.id,
        branch: recordedBranch(cr),
        crDocsDirRel,
        phaseId: params.phaseId ?? null,
      },
    );

    return {
      definition,
      correlationId: params.correlationId,
      activityType: params.activityType,
      activityRecordId: params.activityRecordId,
      changeRequestId: cr.id,
      changeRequestNumber: cr.crNumber,
      changeRequestTitle: cr.title,
      changeRequestSlug: cr.slug,
      changeRequestBranch: recordedBranch(cr),
      repositoryId: repo.id,
      repositoryName: repo.name,
      worktreePath,
      crDocsDir,
      stepKey: params.stepKey,
      activityRole: activity.role,
      activityOutputShape: activity.outputShape,
      structuredContract: activity.structuredContract,
      files,
      priorOutputs,
      stepParameters: params.parameters ?? {},
      decisionMemory,
      documents,
      reviewComments,
      history: history.text,
      reviewCommentsFromCycle: history.reviewCommentsFromCycle,
      ...exactContext.fields,
      ...(await savedCompletionForRun(
        cr.id,
        params.activityRecordId,
        exactContext.upstreamReads,
        findCrStore()?.attempts,
        exactContext.records?.find((record) => record.id === params.activityRecordId),
      )),
      ...(await reviewProtocolSectionsOf(
        activity.structuredContract,
        cr.id,
        params,
        definition,
        {
          worktreePath,
          crDocsDir,
          documentEntries: documents?.entries ?? null,
          ...phaseSourceFields({
            upstream: exactContext.upstreamReads,
            completionPolicy: exactContext.fields.completionPolicy,
            reviewed: exactContext.fields.reviewed,
          }),
        },
        exactContext.records,
        // A revise keeps the gate history's "Now" blocks (5.3), read only for one.
        () => historyBuilder.nowBlocks?.(historyInput) ?? Promise.resolve(null),
      )),
      // What the upstream gates settled (verified-review-cycle 7.1), named for every reviewer that
      // reads them (plan-review-on-the-shared-doer-reviewer-base 3.5).
      ...(await settledUpstreamFieldOf(activity.structuredContract, cr.id, params, definition, {
        worktreePath,
        priorOutputs,
        documents,
        upstream: exactContext.upstreamReads,
        records: exactContext.records,
      })),
      // What the reviewers of the level above passed down (design-levels-adoption 8.1).
      ...(await passedDownFieldOf(cr.id, params.activityType, exactContext.upstreamReads)),
      ...(await redoInstructionsOf(cr.id, params.stepKey)),
      phase,
      // null when this activity did not ask for the intake output.
      areas,
      ...(areaMap !== undefined && { areaMap }),
      ...(await functionalAreaListField(cr.id, requirements)),
      ...(await requiredVerificationField(repo.settings, worktreePath)),
      agentConfig: params.agentConfig,
    };
  }
}

async function gateDefinitionOf(changeRequestId: string): Promise<DefinitionSnapshot | null> {
  try {
    return await readGateDefinition(changeRequestId);
  } catch (error) {
    crLogger(changeRequestId).warn({ err: error }, 'review_protocol.definition_unavailable');
    return null;
  }
}

// The change request's functional area list, rendered from its stored revisions — nothing for a
// CR without one (15-functional-domain-gates).
async function functionalAreaListField(
  changeRequestId: string,
  requirements: readonly { kind: string }[],
): Promise<Pick<AgentContext, 'functionalAreaList'>> {
  if (!requirements.some((req) => req.kind === 'functional_area_list')) return {};
  const history = (await findFunctionalAreaListStore()?.history(changeRequestId)) ?? [];
  return history.length === 0 ? {} : { functionalAreaList: renderFunctionalAreaList(history) };
}

// A file the required-verification facts could not read: the domain hands it over, it is logged
// here, and the facts read it as absent as they always did (run-logging 7.1/7.2).
function logUnreadableFactSource(unreadable: UnreadableFactSource): void {
  const fields = { source: unreadable.source, path: unreadable.path, err: unreadable.error };
  // A missing file, or a script file the command may not run, is detail; anything else is a fallback.
  if (unreadable.absent || unreadable.source === 'script_file')
    getLogger().debug(fields, 'required_verification.source_unreadable');
  else getLogger().warn(fields, 'required_verification.source_unreadable');
}

// The repository's required verification scripts as facts (developer-loop-speed-and-judge-
// convergence 5.2) — nothing when it requires none, so a context without them is unchanged.
async function requiredVerificationField(
  settings: Record<string, unknown>,
  worktreePath: string,
): Promise<Pick<AgentContext, 'requiredVerification'>> {
  const facts = await readRequiredVerificationFacts(
    settings,
    worktreePath,
    logUnreadableFactSource,
  );
  return facts.length === 0 ? {} : { requiredVerification: facts };
}

// The cycle brief (design-review-convergence 8.7) and, on a doer's revise, its previous work
// (obligation-list-review-and-scoped-revision 3.1): read from the change request's records, the
// history the gate judges. Nothing for a contract without the protocol, a run outside a gate that
// cycles, or a run with nothing to see — the brief from round 2 on only (a reviewer's round 1:
// its doer's weakest points); a history that could not be read logs and leaves both out.
function phaseSourceFields(input: {
  upstream: UpstreamReads | undefined;
  completionPolicy: CompletionDeclaration | undefined;
  reviewed: UpstreamRef | undefined;
}): { upstream?: UpstreamReads; completionPolicy?: CompletionDeclaration; reviewed?: UpstreamRef } {
  return {
    ...(input.upstream === undefined ? {} : { upstream: input.upstream }),
    ...(input.completionPolicy === undefined ? {} : { completionPolicy: input.completionPolicy }),
    ...(input.reviewed === undefined ? {} : { reviewed: input.reviewed }),
  };
}

async function reviewProtocolSectionsOf(
  contractId: string | null,
  changeRequestId: string,
  params: GatherContextParams,
  definition: DefinitionSnapshot | null,
  workspace: {
    worktreePath: string;
    crDocsDir: string;
    documentEntries?: readonly { id: string }[] | null;
    upstream?: UpstreamReads;
    completionPolicy?: CompletionDeclaration;
    reviewed?: UpstreamRef;
  },
  exactRecords?: ActivityRecordRow[],
  // The gate history's "Now" blocks, which a revise keeps (`ICrHistoryBuilder.nowBlocks`).
  historyNow: () => Promise<string | null> = () => Promise.resolve(null),
): Promise<
  Pick<AgentContext, 'cycleBrief' | 'reviseBrief' | 'failedList'> & ReviseRunHistoryFields
> {
  const told = { reviewComments: params.priorComments ?? [], now: historyNow };
  const adapter =
    contractId === null ? undefined : protocolContractLookup(contractId)?.reviewProtocol;
  if (params.designCorrection !== undefined) {
    if (adapter?.side !== 'doer' || contractId === null)
      throw new Error('Required design correction has no doer contract');
    const records = exactRecords ?? (await currentRunRecordsOf(changeRequestId));
    const previous = exactDesignReviseBase(params.designCorrection, params.failedList ?? [], {
      changeRequestId,
      definition,
      records,
      activityType: params.activityType,
      stepKey: params.stepKey,
      ...(params.panel === undefined ? {} : { panelRole: params.panel.role }),
    });
    return (
      (await reviseBriefOf(
        contractId,
        adapter,
        {
          activityType: params.activityType,
          activityRecordId: params.activityRecordId,
          records,
          deliveries: [],
        },
        { ...workspace, phaseId: params.phaseId ?? null, changeRequestId },
        told,
        previous,
        params.panel?.role === 'member',
      )) ?? {}
    );
  }
  if (adapter === undefined) return {};
  try {
    if (protocolPositionOf(params.stepKey, params.activityType, definition) === null) return {};
    const records = await currentRunRecordsOf(changeRequestId);
    const state = protocolRunState({
      definition,
      changeRequestId,
      stepKey: params.stepKey,
      activityType: params.activityType,
      activityRecordId: params.activityRecordId,
      side: adapter.side,
      submittedBy: 'agent',
      records,
      lookup: protocolContractLookup,
    });
    const brief = await cycleBriefOf(
      {
        side: adapter.side,
        run: state.gate.run,
        round: state.gate.round,
        deliveries: state.deliveries,
        ...(params.parameters?.['findingProtocol'] === 2 && { findingProtocol: 2 as const }),
      },
      { ...workspace, changeRequestId },
      params.stepKey,
    );
    const revise =
      adapter.side === 'doer' && contractId !== null
        ? await reviseBriefOf(
            contractId,
            adapter,
            {
              activityType: params.activityType,
              activityRecordId: params.activityRecordId,
              records,
              deliveries: state.reviseDeliveries,
              ...(params.failedList !== undefined && { failedList: params.failedList }),
            },
            { ...workspace, phaseId: params.phaseId ?? null, changeRequestId },
            told,
          )
        : null;
    return {
      ...(brief !== null && { cycleBrief: brief }),
      ...revise,
    };
  } catch (error) {
    getLogger().warn({ err: error }, 'review_protocol.history_unavailable');
    return {};
  }
}

// The items the upstream gates settled (verified-review-cycle 7.1), as the section a reviewer that
// reads them is shown (`runReadsSettledUpstream`: told its upstream, every reviewer whose level
// builds on another; told none, the plan review — plan-review-on-the-shared-doer-reviewer-base 3.5)
// — the same items the engine owes it no row for and refuses a dispute of. `{}` for a run that does
// not read them, nothing settled, or a history that cannot be read. The records the run's upstream
// was read off when it was told one; else read here, only for a run that reads them.
async function settledUpstreamFieldOf(
  contractId: string | null,
  changeRequestId: string,
  params: GatherContextParams,
  definition: DefinitionSnapshot | null,
  run: {
    worktreePath: string;
    priorOutputs: Record<string, Record<string, unknown>>;
    documents: AgentContext['documents'];
    upstream: UpstreamReads | undefined;
    records: ActivityRecordRow[] | undefined;
  },
): Promise<Pick<AgentContext, 'settledUpstream'>> {
  if (!contractAttestsObligations(contractId)) return {};
  const readsUpstreamVerdicts = contractReadsUpstreamVerdicts(contractId);
  const settledRun = {
    activityType: params.activityType,
    stepKey: params.stepKey,
    worktreePath: run.worktreePath,
    assuranceLevel: toldAssuranceLevel(params.parameters ?? {}),
    ...(run.upstream !== undefined && { upstream: run.upstream }),
  };
  if (!runReadsSettledUpstream(readsUpstreamVerdicts, settledRun, definition)) return {};
  try {
    const text = await settledUpstreamSection({
      readsUpstreamVerdicts,
      run: settledRun,
      records: run.records ?? (await currentRunRecordsOf(changeRequestId)),
      definition,
      // As the reviewer's own gate context reads its lists: narrowed for a reviewer of code.
      attestation: attestationContextFor(run.priorOutputs, run.documents, null, {
        codeExists: contractAttestsCode(contractId),
      }),
    });
    return text === null ? {} : { settledUpstream: text };
  } catch (error) {
    getLogger().warn({ err: error }, 'review_protocol.settled_upstream_unavailable');
    return {};
  }
}

// The note_downs passed down to this run's level (design-levels-adoption 8.1), as its section.
// `{}` for an activity no level notes down to, no note, or verdicts that cannot be read — a prompt
// is never refused over it.
async function passedDownFieldOf(
  changeRequestId: string,
  activityType: string,
  upstream: UpstreamReads | undefined,
): Promise<Pick<AgentContext, 'passedDown'>> {
  try {
    const text = await passedDownBriefFor(changeRequestId, activityType, undefined, upstream);
    return text === null ? {} : { passedDown: text };
  } catch (error) {
    crLogger(changeRequestId).warn(
      { err: error, activityType },
      'review_protocol.passed_down_unavailable',
    );
    return {};
  }
}

// What a revise puts in place of the gate history and its earlier rounds' review comments.
type ReviseRunHistoryFields = Partial<Pick<AgentContext, 'history' | 'reviewCommentsFromCycle'>>;

// The cycle brief and — a reviewer's from round 2 on — its checkpoint brief (verified-review-cycle
// 5.5): the files the two checkpoints' delivered trees differ in (a worktree-writing doer's) feed
// "cited code changed", and pages 2..P of the diff go to `checkpoint-diff.md` in the run's own step
// folder, where its Read reaches them (an `_rogo/` record, outside every revise's scope). A tree
// diff that fails leaves the claim verdicts' reads alone to say what cited code changed; a pages
// file that cannot be written leaves page 1 and the names of the rest.
async function cycleBriefOf(
  input: Omit<Parameters<typeof renderCycleBrief>[0], 'changedFiles' | 'pagesPath'>,
  workspace: { worktreePath: string; crDocsDir: string; changeRequestId: string },
  stepKey: string,
): Promise<NonNullable<AgentContext['cycleBrief']> | null> {
  if (input.side !== 'reviewer') return briefContextOf(renderCycleBrief(input));
  const git = getGitService();
  const trees = deliveredTreesOf(input);
  let changedFiles: string[] | undefined;
  if (trees !== null) {
    try {
      const changes = await git.diffTrees(workspace.worktreePath, trees.from, trees.to);
      const provenance = await exportProvenanceOf(workspace);
      changedFiles = changes
        .flatMap((change) =>
          change.from === undefined ? [change.path] : [change.path, change.from],
        )
        .filter((file) => isReviewableChange(file, provenance));
    } catch (error) {
      getLogger().warn({ err: error }, 'review_protocol.checkpoint_tree_diff_failed');
    }
  }
  const pagesPath = path.posix.join(
    path.relative(workspace.worktreePath, workspace.crDocsDir).split(path.sep).join('/'),
    STEPS_DIR,
    stepKey,
    CHECKPOINT_DIFF_FILE,
  );
  const known = { ...input, ...(changedFiles !== undefined && { changedFiles }) };
  const brief = renderCycleBrief({ ...known, pagesPath });
  const pages = brief?.checkpointBrief?.pages ?? null;
  if (pages === null) return briefContextOf(brief);
  try {
    await git.writeFile(workspace.worktreePath, pagesPath, pages);
    return briefContextOf(brief);
  } catch (error) {
    getLogger().warn({ err: error, path: pagesPath }, 'review_protocol.checkpoint_pages_unwritten');
    return briefContextOf(renderCycleBrief(known));
  }
}

function briefContextOf(
  brief: ReturnType<typeof renderCycleBrief>,
): NonNullable<AgentContext['cycleBrief']> | null {
  if (brief === null) return null;
  return {
    text: brief.text,
    carries: brief.carries,
    ...(brief.checkpointBrief !== undefined && { checkpoint: brief.checkpointBrief.text }),
  };
}

// A doer's "Your previous work" section on a revise (obligation-list-review-and-scoped-revision
// 3.1): the base the engine holds its envelope to (`reviseBaseOf`, the same records), rendered with
// the base delivery's documents; null when the run is not a revise. A revise is told nothing else
// of the rounds before (verified-review-cycle 5.3): its gate history and its earlier rounds'
// review comments give way (`reviseRunHistory`).
async function reviseBriefOf(
  contractId: string,
  adapter: DoerProtocolAdapter<unknown, unknown>,
  input: ReviseRunInput,
  workspace: {
    worktreePath: string;
    crDocsDir: string;
    documentEntries?: readonly { id: string }[] | null;
    upstream?: UpstreamReads;
    completionPolicy?: CompletionDeclaration;
    reviewed?: UpstreamRef;
    phaseId: string | null;
    changeRequestId: string;
  },
  // What the run was told of the rounds before: the review comments and the gate history's "Now"
  // blocks — a revise keeps the latest round's comments and the "Now" blocks (5.3).
  told: { reviewComments: readonly string[]; now: () => Promise<string | null> },
  requiredBase?: ReviseBase,
  memberContextOnly = false,
): Promise<(Pick<AgentContext, 'reviseBrief' | 'failedList'> & ReviseRunHistoryFields) | null> {
  const previous = reviseForDocuments(
    requiredBase ?? reviseBaseOf(input),
    workspace.documentEntries,
  );
  if (previous === undefined) return null;
  const contract = getStructuredContract(contractId);
  const revise =
    contract.prepareRevise === undefined
      ? previous
      : await contract.prepareRevise({
          ...workspace,
          revise: previous,
          planPhaseId: await resolvePlanPhaseId(
            workspace,
            {
              readPhase: (id) => getPhaseService().findById(id),
              readLegacyPlan: (root, docs) =>
                getPlanFileStore().read(root, docs, workspace.changeRequestId),
            },
            {
              completionPolicy: workspace.completionPolicy,
              upstreamReads: workspace.upstream,
              reviewed: workspace.reviewed,
            },
          ),
        });
  const base = input.deliveries.find((delivery) => delivery.record.id === revise.baseRecordId);
  return {
    ...reviseRunHistory(told.reviewComments, (await told.now()) ?? undefined),
    ...(memberContextOnly || contract.prepareRevise === undefined
      ? {}
      : { failedList: revise.failedList }),
    reviseBrief: (memberContextOnly ? renderCorrectionMemberBrief : renderReviseBrief)({
      revise,
      adapter,
      submitTool: contract.submitTool,
      documents: documentsOf(
        base?.record.outputData ??
          input.records.find((record) => record.id === revise.baseRecordId)?.outputData ??
          null,
      ),
      ...(contract.answersObligations !== undefined && {
        answersOf: (payload: unknown) => contract.answersObligations?.answersOf(payload) ?? [],
      }),
    }),
  };
}

// The repo-relative paths a delivery's record stamped as written (`delivered.documents`), the ADR
// files left out — they are the decision store's, not the delivery's own.
function documentsOf(outputData: Record<string, unknown> | null): string[] {
  if (outputData === null) return [];
  const documents: readonly unknown[] = readDoerDelivery(outputData).delivered.documents;
  return documents.filter(
    (doc): doc is string => typeof doc === 'string' && !doc.includes('/decisions/'),
  );
}

// A redo's instructions reach the redone step's first cycle only
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a). The gather runs
// as the activity starts, so now is when it started.
async function redoInstructionsOf(
  changeRequestId: string,
  stepKey: string,
): Promise<Pick<AgentContext, 'redoInstructions'>> {
  const found = redoInstructionsFor(
    await getRedoRequests().list(changeRequestId),
    stepKey,
    new Date(),
  );
  return found === null ? {} : { redoInstructions: found };
}

// The documents delivery, off the worktree — the same shared resolution the
// interactive session calls (doc-catalog Phase 3). Null mode (the activity
// declared no `documents` requirement) delivers null.
async function documentsFor(
  worktreePath: string,
  listFiles: () => Promise<string[]>,
  activityType: string,
  mode: 'resolve' | 'pinned' | null,
  areas: CrAreas | null,
  cr: {
    crNumber: number;
    slug: string;
    correlationId: string;
    changeRequestId: string;
    activityRecordId: string;
    phaseId: string | null;
    // The run's seat on a panel, named on the delivery's fact; undefined for a single run.
    panel: unknown;
  },
  producers: {
    claims: ProducerClaim[];
    ledgers: ProducerLedger[];
    attests: boolean;
    attestsCode: boolean;
    filesConformance: boolean;
  },
  position: DocumentRunPosition,
): Promise<AgentContext['documents']> {
  if (mode === null) return null;
  const allPaths = await listFiles();
  return resolveDocumentsForActivity({
    source: { allPaths, read: (relPath) => readOptional(path.join(worktreePath, relPath)) },
    worktreePath,
    activityType,
    mode,
    areas,
    profileRelPath: crDocumentsProfileRel(cr.crNumber, cr.slug),
    // The record this delivery is for — `documents.delivered` is emitted
    // inside the shared resolution (audit-pipeline Phase 2).
    audit: {
      changeRequestId: cr.changeRequestId,
      activityRecordId: cr.activityRecordId,
      phaseId: cr.phaseId,
      correlationId: cr.correlationId,
      panel: cr.panel,
    },
    producerClaims: producers.claims,
    producerLedgers: producers.ledgers,
    attestsUpstream: producers.attests,
    attestsCode: producers.attestsCode,
    filesConformance: producers.filesConformance,
    position,
  });
}

// The code map brief off the worktree. Same shape the fake gatherer builds
// off its Map — the parity test holds the two together.
async function areaMapIfWanted(
  wanted: boolean,
  worktreePath: string,
  listFiles: () => Promise<string[]>,
  priorOutputs: Record<string, Record<string, unknown>>,
): Promise<AreaMapBrief | undefined> {
  if (!wanted) return undefined;
  const index = await compileAreaIndex(worktreePath);
  const seeds = triageLocations(priorOutputs);
  const unclaimed = seeds.length === 0 ? [] : unclaimedFoldersNear(index, await listFiles(), seeds);
  return areaMapBrief(index, unclaimed);
}

// Read scope off the worktree. Both this and the interactive session service
// go through `resolveCrReadScope`, so the two paths cannot drift; the only
// thing that differs is where the file listing comes from.
async function readScopeFor(
  worktreePath: string,
  listFiles: () => Promise<string[]>,
  areas: Parameters<typeof resolveCrReadScope>[1],
  prefixes: string[],
): Promise<string[]> {
  const allPaths = await listFiles();
  const scope = await resolveCrReadScope(
    { allPaths, read: (relPath) => readOptional(path.join(worktreePath, relPath)) },
    areas,
    prefixes,
  );
  return scope.files;
}

// This phase's entry in `plan.yaml`, by POSITION: the synthesizer creates one
// row per plan phase, in order, so row `phaseNumber` (1-based) is
// `plan.phases[phaseNumber - 1]`. null when the CR has no readable plan file
// — the caller then leaves the phase's steps and files empty rather than
// inventing either.
async function plannedPhase(
  worktreePath: string,
  crDocsDir: string,
  changeRequestId: string,
  phaseNumber: number,
): Promise<PlanFilePhase | null> {
  try {
    const plan = await getPlanFileStore().read(worktreePath, crDocsDir, changeRequestId);
    return plan?.phases[phaseNumber - 1] ?? null;
  } catch (error: unknown) {
    // A plan that is there but cannot be read is not "no plan": the phase still runs without its
    // planned steps and files, as before, and the line says why (run-logging 5.3).
    getLogger().warn({ err: error, phaseNumber }, 'context.plan_phase_unreadable');
    return null;
  }
}

// One of the CR documents (`CR_DOC_FILES`), null when it is not there. A run in no phase (a
// change-request-scope developer revise at the final review — final-review-sends-fixes-to-developer
// 2.1) has no phase plan: `phase-plan.md` on the branch is the LAST phase's leftover, not this
// run's, so it is not read; the failed list's files stand in for it.
async function readCrDoc(
  kind: keyof typeof CR_DOC_FILES,
  crDocsDir: string,
  inPhase: boolean,
): Promise<string | null> {
  if (kind === 'phase_plan_doc' && !inPhase) return null;
  // eslint-disable-next-line security/detect-object-injection -- a literal union key into a literal map
  return readOptional(path.join(crDocsDir, CR_DOC_FILES[kind].file));
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// A stage's documents without the file names a requirement excludes (`design_docs.exclude`: the
// high-level design's reviewers read no detailed design, _plans/mvp-rework/07-design-split.md).
export function withoutExcluded(paths: readonly string[], exclude?: readonly string[]): string[] {
  const names = new Set(exclude);
  return paths.filter((doc) => !names.has(doc.slice(doc.lastIndexOf('/') + 1)));
}

// The request-intake output set: `assessment/*.md` under the CR docs dir,
// as repo-root-relative paths. Missing dir (headless intake, old CRs) → [].
async function listStageDocs(
  crDocsDir: string,
  crDocsDirRel: string,
  stage: 'assessment' | 'design',
): Promise<string[]> {
  try {
    const entries = await readdir(path.join(crDocsDir, stage), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => `${crDocsDirRel}/${stage}/${entry.name}`)
      .toSorted((a, b) => a.localeCompare(b));
  } catch (error: unknown) {
    // No stage folder is "no documents"; any other error is not, and says so — the run still goes
    // on without them, as before (run-logging 5.3).
    if (!isAbsence(error, ['ENOENT', 'ENOTDIR']))
      getLogger().warn({ err: error, stage }, 'context.stage_docs_unreadable');
    return [];
  }
}

// Keywords come from the CR title, areas from the intake classification —
// widened to every functional area that meets one, with former ids
// (`decisionQueryAreas`, functional-area-hierarchy 2.2): cheap, deterministic,
// and good enough for a mechanical scorer. Anything smarter would need an LLM
// in the gatherer, which is exactly what makes retrieval un-reproducible.
async function retrieveDecisions(
  scope: DecisionScope,
  crTitle: string,
  areas: CrAreas | null,
): Promise<AgentContext['decisionMemory']> {
  const records = await getDecisionMemory().relevant(scope, {
    keywords: crTitle
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3),
    ...(areas !== null && {
      areas: decisionQueryAreas(await compileAreaIndex(scope.worktreePath), [
        areas.primary,
        ...areas.touched,
      ]),
    }),
  });
  return records.map((record) => ({
    id: record.id,
    path: record.sourceFile,
    summary: `${record.status}${record.reversibility === 'one_way' ? ', one-way' : ''}: ${record.title} — ${record.decision}`,
  }));
}

function parseRequirements(activityType: string, raw: unknown): ContextRequirement[] {
  try {
    return contextRequirementsSchema.parse(raw);
  } catch (error) {
    throw new Error(
      `Activity '${activityType}' has invalid contextRequirements: ${errorMessage(error)}`,
    );
  }
}
