import { LEVEL_REGISTRY } from '../../levels/registry.js';

// The `developer@1` contract — the first WRITING contract.
//
// Every structured contract before it was an analysis: it read the repository,
// judged it, and denied itself Write/Edit/Bash through
// `READ_ONLY_DISALLOWED_TOOLS`. The developer inverts that. Its deliverable IS
// the worktree, so it keeps the whole coding surface (`DEVELOPER_TOOLS`, the
// same named set the prose path handed it) and declares `writesWorktree` so
// the conformance suite checks the opposite property rather than exempting it.
//
// What moves off prose is only the REPORT. Before this, a run ended with a
// fenced ```json block and a parser scraped `fileChanges` out of the final
// message; a run that forgot the fence was a `failed` step with nothing to
// correct. Now the report is a submit tool call, validated in-session, denied
// with the exact violation — and the fence parser stays only for the legacy
// prose activities that still use it.
//
// `toOutput` hoists what downstream reads out of plain JSON: `fileChanges`
// (the shape the fence carried, unchanged), plus `touchedAreas` and the level
// the touched code demands — the hoist `touched-areas-hoist.ts` performs for
// the prose path, done here for the structured one, from the same code map.

import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  advertisedReviseFileChangesSchema,
  type CrFunctionalAreaEntry,
  type PlanFileStep,
  type ReviseEdit,
} from '@rogo/api-schemas';
import { isRecord, isRogoRecord } from '@rogo/api-schemas/primitives';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { RAW_GIT_AND_SHELL_EDIT_RULES } from '../../../../agent-execution/core/domain/shell-command-rules.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import {
  listedUnusedIds,
  offListPaths,
} from '../../../../governance/core/code-map-driven-governance/functional-area-check.js';
import {
  declaredAreas,
  knownAreaIds,
  resolveLabels,
} from '../../../../governance/core/code-map-driven-governance/labels.js';
import { touchedAreasOf } from '../../../../governance/core/code-map-driven-governance/touched-areas.js';
import { cannedObligationAnswers } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../../logger.js';
import { isInsideRoot } from '../../../../shared/core/domain/fs-paths.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../doer-reviewer/delivery.js';
import { foundSomething } from '../../doer-reviewer/recorded-checks.js';
import { currentFunctionalAreaList, listMapFiles } from '../../domain/functional-area-list.js';
import { checkOf } from '../../levels/checks.js';
import { owedSteps } from '../../pipeline/owed-steps/owed-steps.js';
import { getPlanFileStore } from '../../ports/PlanFileStore.port.js';
import { runningPhaseWork } from '../../scope/phase-work.js';
import { prepareScopeCompletion } from '../../scope/prepare-scope.js';
import type {
  ContractRunFacts,
  ContractScenario,
  ContractToolsInput,
  DraftStateView,
  GateContextInput,
  NullPrepareRun,
  PromptBriefRun,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import { DEVELOPER_TOOLS, outputOf, toolWireName } from '../../structured-contract/index.js';
import { reviseVariantOf } from '../../structured-contract/revise-merge.js';
import { pathExistsIn, snapshotWorktree } from '../../structured-contract/worktree-snapshot.js';
import { acceptedPlanOf, type PlanPhases } from '../accepted-plan.js';
import { repositorySpecFacts } from '../repository-spec-patterns.js';
import { specPath } from '../requirement-spec-links.js';
import {
  namedSpecDeclarations,
  type RequirementSpecFacts,
  requirementSpecFactsFor,
} from '../requirement-specs-facts.js';
import { namedProofCheck, RepoChecksPassCheck, scopeCompletionCheck } from './completion-checks.js';
import { type CrAreaFacts, readCrAreaFacts } from './cr-area-facts.js';
import { deliveredPathsOf, withDeferredSpecFacts } from './deferred-specs.js';
import { FINAL_FIX_TOLD, isFinalFix, renderFinalFixBrief, toldFinalFix } from './final-fix.js';
import {
  ADD_TOUCHED_FUNCTIONAL_AREA,
  addTouchedFunctionalArea,
  SETTLE_FUNCTIONAL_AREA,
  settleFunctionalArea,
  WRITE_FUNCTIONAL_AREA,
  writeFunctionalArea,
} from './functional-areas.js';
import type { DeveloperGateContext } from './gate.js';
import {
  deferredSpecsOf,
  developerGateFindings,
  developerGateReason,
  developerRecordedChecks,
} from './gate.js';
import { developerHistoryDigest } from './history.js';
import { developerLevel } from './level.js';
import { nullFileChangesPayload } from './null-payload.js';
import { nullDeveloperRevise } from './null-revise.js';
import { withPlannedStepFailures } from './planned-failures.js';
import { renderFileChangesDocs } from './renderers.js';
import { developerProtocol } from './review-protocol.js';
import { DEVELOPER_REVISE_TOOL_NOTE } from './revise-direction.js';
import type { SubmitFileChangesInput } from './schema.js';
import {
  advertisedFileChangesSchema,
  renderFileChangesSummary,
  storedFileChangesSchema,
  submitFileChangesGateSchema,
} from './schema.js';
import { DEVELOPER_SELF_REVIEW } from './self-review.js';
import {
  buildDeveloperTools,
  cutSubmittedStepNotes,
  DEVELOPER_CONTRACT_ID,
  DEVELOPER_SERVER,
  REPORT_STEP,
  resetStepsForNewRun,
  SUBMIT_FILE_CHANGES,
  settleSubmittedSteps,
} from './tools.js';
import { withCarriedSteps, withDerivedReport } from './work-report.js';

const SUBMIT_WIRE = toolWireName(DEVELOPER_SERVER, SUBMIT_FILE_CHANGES);

// The developer's delivery, as its record's one writer validates it (plan-review-on-the-shared-
// doer-reviewer-base 2.6): the stored file changes, its declared extension (`DEVELOPER_DELIVERY`).
const CHANGE_DELIVERY = deliveryContract({
  contractId: DEVELOPER_CONTRACT_ID,
  side: 'doer',
  levelId: developerLevel.id,
  payloadSchema: storedFileChangesSchema,
});
// Named for the same reason `record_design_decision` is: headless never needs
// it (session tools are always visible there), but an interactive run
// auto-approves only what `allowedTools` names — otherwise the call parks on
// an owner permission card instead of just running.
const REPORT_STEP_WIRE = toolWireName(DEVELOPER_SERVER, REPORT_STEP);

export const developerContract: StructuredContract<SubmitFileChangesInput, DeveloperGateContext> = {
  recordedCompletion: {
    revision: developerLevel.completion?.revision ?? 'unavailable',
    levelId: developerLevel.id,
    checks: LEVEL_REGISTRY.checksOf(developerLevel.id),
  },
  id: DEVELOPER_CONTRACT_ID,
  activityType: developerLevel.doer,
  budgetContinuation: {
    openPlannedSteps: (payload, context) =>
      context.plannedStepIds.some(
        (id) => !(payload.steps ?? []).some((step) => step.step === id && step.status === 'done'),
      ),
  },
  // Answers its obligation list (`documentConformance`, item by item — design-review-convergence
  // 7.3); its output carries the list, which every code reviewer attests. A file it creates is
  // citable, though the worktree snapshot predates it.
  answersObligations: {
    answersOf: (payload) => payload.documentConformance ?? [],
    citablePaths: (payload) =>
      payload.fileChanges
        .filter((change) => change.operation !== 'delete')
        .map((change) => change.filePath),
    removedPaths: (payload) =>
      payload.fileChanges
        .filter((change) => change.operation === 'delete')
        .map((change) => change.filePath),
    // Its work is the code (in-session-doer-validation Q3, Q4): a named test must be there, and
    // a document's own `check:` runs against the work — a pattern at submit, an allowlisted
    // script inside the session.
    codeExists: true,
    contextOf: ledgerContextOf,
  },
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: developerProtocol,
  prepareRevise: async (input) =>
    withPlannedStepFailures(input.revise, {
      phaseId: input.phaseId,
      planPhaseId: input.planPhaseId,
      plan: await revisePlanOf(input),
    }),
  serverName: DEVELOPER_SERVER,
  submitTool: SUBMIT_FILE_CHANGES,
  // The submit-gate variant (Phase 0b caps) — see `submitFileChangesGateSchema`.
  schema: submitFileChangesGateSchema,
  // A stored payload upgrades string summaries to lists, then meets the gate.
  storedSchema: storedFileChangesSchema,
  // The whole report as it is asked for, in a session and in a `result.json`: without a revise's
  // `fixes`, which only a revise envelope carries (obligation-list-review-and-scoped-revision 3.2).
  advertisedSchema: advertisedFileChangesSchema,
  fileSchema: advertisedFileChangesSchema,
  buildTools: buildDeveloperTools,
  // The final review's fix is told so (final-review-sends-fixes-to-developer 2.1): what to fix,
  // that there are no plan steps, and when to ask for a design change instead.
  promptBrief: developerPromptBrief,
  // A revise run takes the revise variant: the envelope over the report's file entries.
  forSettings: developerForSettings,
  buildGateContext,
  // The functional area list read again just before the gate (15-functional-domain-gates): an
  // entry `add_touched_functional_area` appended during the run is on it. So are the steps the
  // phase owes (`owedSteps`): a step skipped during the run is not owed at the submit. A payload that defers
  // specs also gets the repository's spec patterns and the delivered diff (5.4).
  // On a final fix it also reads the CR's changed paths and both maps, so the listed-unused rule
  // judges the tree as submitted (functional-area-unused-entry-fixable 3.1).
  // Where the central requirement-spec check holds the run to its specs, a fresh snapshot of the
  // tree as delivered (plan-review-on-the-shared-doer-reviewer-base 4.1): the engine prepares the
  // gate just before it judges the final submit, so the check's saved result is of that tree.
  prepareGate: async (payload, ctx) =>
    withScopeCompletion(
      payload,
      await withPhaseWork(
        await withDeliveredTree(
          await withDeferredSpecFacts(
            payload,
            ctx.changeRequestId === undefined
              ? ctx
              : {
                  ...(await withOwedSteps(ctx)),
                  functionalAreaList: await gatedListOf(ctx.changeRequestId),
                  ...(ctx.finalFix === true && { crAreaFacts: await crAreaFactsOf(ctx) }),
                },
          ),
        ),
      ),
    ),
  gate: developerGateReason,
  gateFindings: developerGateFindings,
  // A submitted step's note is cut to what the plan keeps, not refused — the
  // same cut `report_step` makes (pipeline-efficiency #1c, #17).
  normalise: (raw, ctx) =>
    withDerivedReport(withCarriedSteps(cutSubmittedStepNotes(raw), ctx), ctx),
  // The submit gate asks what THIS run reported, not what the file says —
  // see `stepsSettledRule`.
  bindDraft: (ctx: DeveloperGateContext, state: DraftStateView<SubmitFileChangesInput>) => {
    ctx.draft = state;
  },
  // A new run un-ticks its phase's steps; a Temporal retry of the same run
  // leaves them alone (invariant 7).
  onRunStart: async (
    input: ContractToolsInput,
    state: DraftStateView<SubmitFileChangesInput>,
  ): Promise<void> => {
    await resetStepsForNewRun(input, state);
  },
  onAccepted: (input: ContractToolsInput, payload: SubmitFileChangesInput): Promise<void> =>
    settleSubmittedSteps(input, payload.steps),
  render: renderDocs,
  historyDigest: developerHistoryDigest,
  scenarios: ['minimal', 'full'],
  nullPayload: (scenario: ContractScenario, ctx: DeveloperGateContext) => {
    const answers = cannedObligationAnswers(ledgerContextOf(ctx));
    const canned = nullFileChangesPayload(scenario);
    return {
      ...canned,
      steps: nullFinalSteps(ctx),
      // The map files `nullPrepare` wrote for the functional areas this phase creates.
      fileChanges: [
        ...canned.fileChanges,
        ...createdMapFileChanges(ctx),
        ...namedSpecFileChanges(ctx, canned.fileChanges),
      ],
      ...(answers.length > 0 && { documentConformance: answers }),
    };
  },
  // The canned coder writes the functional areas its phase creates (15-functional-domain-gates)
  // with `write_functional_area`'s writer, before its payload is built — the hermetic proof that
  // the coder's tool works.
  nullPrepare: async (_scenario, ctx, run) => {
    for (const entry of createdEntries(ctx)) {
      await writeFunctionalArea({
        worktreePath: run.worktreePath,
        crNumber: run.crNumber,
        entry,
      });
    }
    await coverRevisedReach(ctx, run);
    await settleListedUnused(ctx, run);
    await writeFinalFix(ctx, run);
    await writeNamedSpecs(ctx, run);
  },
  // On a revise, the canned developer edits only the file entry its failed list names (3.2).
  nullRevise: (_scenario: ContractScenario, ctx: DeveloperGateContext) => {
    const revise = nullDeveloperRevise(ctx);
    return revise === null
      ? null
      : {
          ...revise,
          steps: nullFinalSteps(ctx),
        };
  },
  // Preserve the canned run's live progress. These calls do not settle the
  // final submission: nullPayload and nullRevise explicitly carry its steps.
  nullToolCalls: (_scenario: ContractScenario, ctx: DeveloperGateContext) =>
    ctx.plannedStepIds.map((step) => ({
      tool: REPORT_STEP,
      input: { step, status: 'done' },
    })),
  toOutput,
  // The coding surface, named rather than inherited from the SDK preset, plus
  // the one hosted tool. `tools` is what actually restricts the run
  // (`build-config.ts`, `builtInTools`), so this list IS the surface.
  allowedTools: [
    SUBMIT_WIRE,
    REPORT_STEP_WIRE,
    toolWireName(DEVELOPER_SERVER, WRITE_FUNCTIONAL_AREA),
    toolWireName(DEVELOPER_SERVER, ADD_TOUCHED_FUNCTIONAL_AREA),
    toolWireName(DEVELOPER_SERVER, SETTLE_FUNCTIONAL_AREA),
    ...DEVELOPER_TOOLS,
  ],
  // Refused: raw git and the in-place editors (model-step-tools 12.2) — Rogo commits; git reads
  // and edits are tools. Claude Code holds them under bypassPermissions; Codex cannot
  // (_docs/code-harness-architecture.md, "Shell command rules"), and 12.1's count measures it.
  disallowedTools: [...RAW_GIT_AND_SHELL_EDIT_RULES],
  // Run tools this step mounts (model-step-tools 1.1); git and the change's own reads (Phase 4);
  // the checks Rogo runs for it — unguarded, its own tree — their results, its sandbox and its
  // base's checks (Phase 6).
  stepTools: [
    'run_check',
    'check_status',
    'check_results',
    'check_environment',
    'base_checks',
    'check_submission',
    'changes',
    'diff',
    'file_at',
    'history',
    'read_file',
    'restore_file',
    'edit_files',
    'format_files',
    'cr_record',
    'document',
    'obligations',
    'code_map',
    'spec_files',
    'verification_facts',
    'phase_steps',
  ],
  writesWorktree: true,
  readyForReview: false,
  selfReview: DEVELOPER_SELF_REVIEW,
  // The repo's own checks pass before the session closes — the failure a
  // `local_verification` rejection would otherwise send to a whole new run.
  ioCompletionChecks: [new RepoChecksPassCheck()],
  completionChecks: [
    scopeCompletionCheck,
    namedProofCheck((payload, gate) => outputOf(developerContract, payload, gate)),
  ],
};

// The developer takes no frozen setting; a revise (obligation-list-review-and-scoped-revision 3.2)
// takes its revise variant — the envelope advertised and shown, the whole report judged — built
// once.
type DeveloperContract = StructuredContract<SubmitFileChangesInput, DeveloperGateContext>;

async function revisePlanOf(
  input: Parameters<NonNullable<DeveloperContract['prepareRevise']>>[0],
): Promise<PlanPhases | null> {
  if (input.phaseId === null || input.planPhaseId === null) return null;
  if (input.completionPolicy !== undefined) {
    if (input.upstream === undefined)
      throw new Error('The accepted planner input is unavailable for revise bounds');
    return acceptedPlanOf(input.upstream).plan;
  }
  return getPlanFileStore().read(input.worktreePath, input.crDocsDir, input.changeRequestId);
}

let developerRevise: DeveloperContract | undefined;

function developerForSettings(_frozen: unknown, run?: ContractRunFacts): DeveloperContract {
  if (run?.revise !== true) return developerContract;
  developerRevise ??= reviseVariantOf(
    developerContract,
    advertisedReviseFileChangesSchema,
    DEVELOPER_REVISE_TOOL_NOTE,
  );
  return developerRevise;
}

async function buildGateContext(input: GateContextInput): Promise<DeveloperGateContext> {
  const finalFix = finalFixOf(input);
  // TRI-STATE, and taken BEFORE the run — see the note in `gate.ts` for what
  // that does and does not let a rule ask. One walk: the predicate is read off the listing.
  const listing = await snapshotWorktree(input.worktreePath);
  const pathExists = pathExistsIn(listing);
  // Exact final fixes inherit applicable whole-change proof even though they have no phase list.
  const requirementSpecs = await requirementSpecsOf(input);
  const exactPhase = requirementSpecs?.plan?.phases.find((phase) => phase.id === input.planPhaseId);
  const modern = input.completionPolicy !== undefined;
  let phaseSteps: readonly PlanFileStep[] | undefined;
  let phaseCreates: string[] = [];
  if (!finalFix) {
    if (modern) {
      phaseSteps = exactPhase?.steps ?? [];
      phaseCreates = exactPhase?.createsFunctionalAreas ?? [];
    } else {
      phaseSteps = await plannedStepsOf(input);
      phaseCreates = await phaseCreatesOf(input);
    }
  }
  // The steps this phase owes, from the source read above (agent-cr-wait-note-and-step-handoff
  // 3.3): with no skip recorded, every one of them.
  const plannedStepIds =
    phaseSteps === undefined
      ? []
      : await owedStepIdsOf(input.changeRequestId, input.planPhaseId, phaseSteps);
  return {
    listing,
    pathExists,
    worktreePath: input.worktreePath,
    crDocsDir: input.crDocsDir,
    ...(input.completionPolicy?.sources.includes('scope') === true && { scopeInput: input }),
    areaIndex: await compileAreaIndex(input.worktreePath),
    // The final review's fix has no plan steps: the step rules are off for it.
    plannedStepIds,
    ...(phaseSteps !== undefined && { phaseSteps, planPhaseId: input.planPhaseId }),
    // The CR functional area list and what this phase creates (15-functional-domain-gates).
    changeRequestId: input.changeRequestId,
    functionalAreaList: await gatedListOf(input.changeRequestId),
    phaseCreates,
    finalFix,
    // Filled by `bindDraft`, right after the tools are built.
    draft: null,
    // The obligation list (design-review-convergence 7.3): the documents delivered to this run,
    // the same snapshot for citations, the accepted decisions a waiver may cite.
    ...(input.documentProfile !== undefined && {
      documents: {
        profile: input.documentProfile,
        pathExists,
        acceptedDecisionIds: await getDecisionMemory().allIds(input),
      },
    }),
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    ...(input.revise !== undefined && { revise: input.revise }),
    ...(requirementSpecs !== null && {
      requirementSpecs,
      // The files the trace check holds the report to (6.1): the phase's and its steps'.
      phaseFiles: phaseFilesOf(requirementSpecs, input.planPhaseId),
    }),
  };
}

// The central check's facts (`requirement-specs-facts.ts`): the verification source of the nearest
// ancestor of the developer's level that declares one and ran — the accepted delivery by id where
// the run was told its upstream (plan-review-on-the-shared-doer-reviewer-base 3.2; none in it: it
// did not run), else read through the prior output port, so the developer's prompt carries nothing
// new (5.1). When a source's record cannot be read, which source holds cannot be told: the facts
// name the failed read (`unread`), which the check records `not_checked` and the code review is
// shown (4.2) — never swallowed into silence.
async function requirementSpecsOf(input: GateContextInput): Promise<RequirementSpecFacts | null> {
  if (
    input.planPhaseId === null &&
    input.upstream?.aggregate === undefined &&
    input.upstream?.acceptedPhases === undefined
  )
    return null;
  return await requirementSpecFactsFor({
    levelId: developerLevel.id,
    changeRequestId: input.changeRequestId,
    worktreePath: input.worktreePath,
    crDocsDir: input.crDocsDir,
    planPhaseId: input.planPhaseId,
    ...(input.upstream !== undefined && { upstream: input.upstream }),
  });
}

// The files this run's plan phase names, its steps' included, once each; null when the plan or the
// phase is not there.
function phaseFilesOf(facts: RequirementSpecFacts, planPhaseId: string | null): string[] | null {
  const phase = facts.plan?.phases.find((entry) => entry.id === planPhaseId);
  if (phase === undefined) return null;
  return [...new Set([...phase.files, ...phase.steps.flatMap((step) => step.files)])];
}

// Told, never sniffed: the step's own `finalFix` parameter, or a revise with no phase — the run the
// final gate sends back at change-request scope (final-review-sends-fixes-to-developer 2.1).
function finalFixOf(input: GateContextInput): boolean {
  return isFinalFix({
    phaseId: input.phaseId,
    revise: input.revise !== undefined,
    stepParameters: input.stepParameters,
  });
}

// Whether the central requirement-spec check looks at the tree this run: the plan's last phase,
// with a source linking requirements to specs (7.2).
function holdsToSpecs(ctx: DeveloperGateContext): boolean {
  const facts = ctx.requirementSpecs;
  return facts?.lastPhase === true && (facts.delivery?.links ?? []).length > 0;
}

// The gate context with the tree as delivered (`deliveredPathExists`), snapshot now — one walk —
// and what its named specs declare, where the requirement-spec check reads it; the context as it was elsewhere. A snapshot that cannot
// be taken is null: the check records the specs `not_checked`.
async function withDeliveredTree(ctx: DeveloperGateContext): Promise<DeveloperGateContext> {
  if (!holdsToSpecs(ctx) || ctx.worktreePath === undefined) return ctx;
  const deliveredListing = await snapshotWorktree(ctx.worktreePath);
  const namesEdits = (ctx.requirementSpecs?.delivery?.links ?? []).some(
    (link) => (link.edits ?? []).length > 0,
  );
  return {
    ...ctx,
    ...(namesEdits &&
      ctx.deliveredPaths === undefined && { deliveredPaths: await deliveredPathsOf(ctx) }),
    deliveredListing,
    deliveredPathExists: pathExistsIn(deliveredListing),
    deliveredTestDeclarations: await namedSpecDeclarations(
      ctx.worktreePath,
      ctx.requirementSpecs?.delivery ?? null,
    ),
  };
}

async function withPhaseWork(ctx: DeveloperGateContext): Promise<DeveloperGateContext> {
  const { changeRequestId, worktreePath, crDocsDir } = ctx;
  if (changeRequestId === undefined || worktreePath === undefined || crDocsDir === undefined) {
    return ctx;
  }
  const [phaseWork, facts] = await Promise.all([
    runningPhaseWork({ changeRequestId, worktreePath, crDocsDir }),
    ctx.specPatterns === undefined
      ? repositorySpecFacts(
          changeRequestId,
          'developer gate: the repository settings could not be read — test files are classified by the default spec patterns',
        )
      : null,
  ]);
  return {
    ...ctx,
    phaseWork,
    ...(facts !== null && { specPatterns: facts.specPatterns }),
  };
}

async function withScopeCompletion(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): Promise<DeveloperGateContext> {
  if (ctx.scopeInput === undefined) return ctx;
  const prepared = await prepareScopeCompletion(ctx.scopeInput, payload);
  return { ...ctx, scopeCompletion: prepared.assessment };
}

// The brief of a told final fix; nothing for any other run, nor for one whose caller did not say
// where it stands.
function developerPromptBrief(
  _priorOutputs: Readonly<Record<string, Record<string, unknown>>>,
  run: PromptBriefRun,
): string | null {
  // A caller that did not say where the run stands (`phaseId` absent) is told by the parameter only.
  const atCrScope = run.phaseId === null && run.revise === true;
  return renderFinalFixBrief(atCrScope || toldFinalFix(run.stepParameters));
}

// The steps this phase's plan file declares (the legacy path's source). All gate I/O happens here,
// once, before the run — so the rule that reads them stays pure and synchronous. Empty (the rule
// then skips) for a CR-level run, an unresolved plan phase, or a CR whose plan file is absent or
// unreadable: "we failed to look" is never evidence the developer skipped anything.
async function plannedStepsOf(input: GateContextInput): Promise<readonly PlanFileStep[]> {
  if (input.planPhaseId === null) return [];
  const plan = await getPlanFileStore().read(
    input.worktreePath,
    input.crDocsDir,
    input.changeRequestId,
  );
  const phase = plan?.phases.find((p) => p.id === input.planPhaseId);
  return phase?.steps ?? [];
}

// The ids of the steps the phase owes (`owedSteps`), in the source's order.
async function owedStepIdsOf(
  changeRequestId: string,
  planPhaseId: string | null,
  steps: readonly PlanFileStep[],
): Promise<string[]> {
  const { owed } = await owedSteps({ changeRequestId, planPhaseId, steps });
  return owed.map((step) => step.id);
}

// The gate context with the steps the phase owes read again, just before the gate: a step skipped
// during the run is not owed at the submit.
async function withOwedSteps(ctx: DeveloperGateContext): Promise<DeveloperGateContext> {
  if (ctx.changeRequestId === undefined || ctx.phaseSteps === undefined) return ctx;
  return {
    ...ctx,
    plannedStepIds: await owedStepIdsOf(
      ctx.changeRequestId,
      ctx.planPhaseId ?? null,
      ctx.phaseSteps,
    ),
  };
}

// The final fix's changed paths and maps; null when git could not answer — the rule then skips,
// and the final check still judges the list.
async function crAreaFactsOf(ctx: DeveloperGateContext): Promise<CrAreaFacts | null> {
  if (ctx.changeRequestId === undefined || ctx.worktreePath === undefined) return null;
  try {
    return await readCrAreaFacts({
      changeRequestId: ctx.changeRequestId,
      worktreePath: ctx.worktreePath,
    });
  } catch (error) {
    getLogger().warn(
      { changeRequestId: ctx.changeRequestId, err: error },
      'developer gate: the change request’s changed paths could not be read — functional_area_listed_unused is left to the final check',
    );
    return null;
  }
}

// The CR's functional area list on a CR it gates; null otherwise.
async function gatedListOf(changeRequestId: string): Promise<CrFunctionalAreaEntry[] | null> {
  const list = await currentFunctionalAreaList(changeRequestId);
  return list?.gated === true ? list.entries : null;
}

// What this phase's entry in the plan file creates; empty for a CR-level run or an unread plan.
async function phaseCreatesOf(input: GateContextInput): Promise<string[]> {
  if (input.planPhaseId === null) return [];
  const plan = await getPlanFileStore().read(
    input.worktreePath,
    input.crDocsDir,
    input.changeRequestId,
  );
  return plan?.phases.find((p) => p.id === input.planPhaseId)?.createsFunctionalAreas ?? [];
}

// A canned revise edits the file its failed list names — on the `dispute` scenario a root file
// (`README.md`, `package.json`) that lands in the root policy's functional area, which the list need
// not name. As a real coder is told to, the canned one records that reach with
// `add_touched_functional_area`'s writer before it submits (`functional_area_reach_unlisted`
// otherwise refuses its own payload); the gate reads the list again (`prepareGate`).
async function coverRevisedReach(ctx: DeveloperGateContext, run: NullPrepareRun): Promise<void> {
  const list = ctx.functionalAreaList;
  if (ctx.revise === undefined || list === null || list === undefined) return;
  const paths = nullRevisedPaths(ctx);
  const known = knownAreaIds(ctx.areaIndex) ?? [];
  for (const filePath of paths) {
    if (offListPaths(ctx.areaIndex, list, [filePath]).length === 0) continue;
    const area = resolveLabels(ctx.areaIndex, filePath).areas[0];
    if (area === undefined) continue;
    await addTouchedFunctionalArea({
      changeRequestId: run.changeRequestId,
      activityRecordId: run.activityRecordId,
      known,
      functionalAreaId: area,
      reason: `The hermetic revise edits ${filePath}, which the review named.`,
      unusedReason: 'The Null pipeline writes no code.',
    });
  }
}

// The files the canned revise edits (`nullDeveloperRevise`), by their paths.
function nullRevisedPaths(ctx: DeveloperGateContext): string[] {
  const edits = (nullDeveloperRevise(ctx)?.['edits'] ?? []) as ReviseEdit[];
  return edits.map((edit): string => {
    const value: unknown = 'value' in edit ? edit.value : undefined;
    const filePath = isRecord(value) ? value['filePath'] : undefined;
    return typeof filePath === 'string' ? filePath : edit.part;
  });
}

// The canned final-review fix (final-review-sends-fixes-to-developer 4.2) writes a line into the
// file its revise edits, so the fix it delivers is a change on the branch: the executor commits it
// as the fix, and the hermetic e2e sees that commit. Every other canned revise writes nothing.
async function writeFinalFix(ctx: DeveloperGateContext, run: NullPrepareRun): Promise<void> {
  if (ctx.finalFix !== true || ctx.revise === undefined) return;
  for (const filePath of nullRevisedPaths(ctx)) {
    const target = path.resolve(run.worktreePath, filePath);
    if (!isInsideRoot(run.worktreePath, target, { rootCounts: false })) continue;
    // A map file or another Rogo record is never fixed by a line (functional-area-unused-entry-
    // fixable 4.0): a `listed_unused` send-back names the central list, and the settle is the fix.
    if (isRogoRecord(filePath)) continue;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above
    await mkdir(path.dirname(target), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above
    await appendFile(target, `${NULL_FINAL_FIX_LINE}\n`);
  }
}

const NULL_FINAL_FIX_LINE = '// Fixed by the hermetic final-review fix.';

// The final review's send-back for an entry no code lands in (`functionalAreaReasons`).
const LISTED_UNUSED_OBLIGATION = 'functional-area:functional_area_listed_unused';

// The canned final fix settles what the final review called unused (functional-area-unused-entry-
// fixable 4.0) with `settle_functional_area`'s writer, judged by the merge check's own rule on the
// CR's change: each existing entry is kept with a reason — the Null pipeline writes no code. A new
// or amended one is the design's and stays.
async function settleListedUnused(ctx: DeveloperGateContext, run: NullPrepareRun): Promise<void> {
  const list = ctx.functionalAreaList;
  if (ctx.finalFix !== true || ctx.revise === undefined || list === null || list === undefined) {
    return;
  }
  const asked = ctx.revise.failedList.some(
    (entry) => 'obligationId' in entry && entry.obligationId === LISTED_UNUSED_OBLIGATION,
  );
  if (!asked) return;
  const facts = await readCrAreaFacts({
    changeRequestId: run.changeRequestId,
    worktreePath: run.worktreePath,
  });
  for (const id of listedUnusedIds({ list, ...facts })) {
    if (list.find((entry) => entry.functionalAreaId === id)?.status !== 'existing') continue;
    await settleFunctionalArea({
      changeRequestId: run.changeRequestId,
      activityRecordId: run.activityRecordId,
      functionalAreaId: id,
      settlement: { unusedReason: 'The Null pipeline writes no code.' },
    });
  }
}

// The canned coder writes the specs its requirements name (design-levels-adoption 7.2): the code
// review holds the plan's last phase to every spec the detailed design's `verification` — or, where
// none ran, the plan steps' `verifies` — names, so a canned coder that wrote none would deliver work
// its own canned review must refuse. It writes those its phase's plan files name and, at the last
// phase, every one still missing; never over a file the tree already has. A spec holds one test
// per case any requirement names for it, under exactly that title — the developer's own submit
// refuses a named case no spec declares.
async function writeNamedSpecs(ctx: DeveloperGateContext, run: NullPrepareRun): Promise<void> {
  for (const spec of nullNamedSpecs(ctx)) {
    const target = path.resolve(run.worktreePath, spec);
    if (!isInsideRoot(run.worktreePath, target, { rootCounts: false })) continue;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above
    await mkdir(path.dirname(target), { recursive: true });
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- checked inside the worktree above
      await writeFile(target, nullSpecSource(nullCasesOf(ctx, spec)), { flag: 'wx' });
    } catch (error) {
      if (!isRecord(error) || error['code'] !== 'EEXIST') throw error;
    }
  }
}

const NULL_SPEC_LINE =
  "// The hermetic developer's spec for the requirements the design names it for.";

// Every case some requirement names for `spec`, each once, in the links' order.
function nullCasesOf(ctx: Partial<DeveloperGateContext>, spec: string): string[] {
  const links = ctx.requirementSpecs?.delivery?.links ?? [];
  return [
    ...new Set(
      links.filter((link) => link.specs.includes(spec)).flatMap((link) => link.cases ?? []),
    ),
  ];
}

/** The canned spec file: one test declaration per named case, by its title. */
export function nullSpecSource(cases: readonly string[]): string {
  if (cases.length === 0) return `${NULL_SPEC_LINE}\n`;
  return [
    NULL_SPEC_LINE,
    "import { it } from 'node:test';",
    '',
    ...cases.map((title) => `it(${JSON.stringify(title)}, () => {});`),
    '',
  ].join('\n');
}

// The named specs the canned coder delivers this run, normalised as the check names them.
function nullNamedSpecs(ctx: Partial<DeveloperGateContext>): string[] {
  const facts = ctx.requirementSpecs;
  const named = [...new Set((facts?.delivery?.links ?? []).flatMap((link) => link.specs))];
  if (facts?.lastPhase === true) return named;
  const phase = new Set((ctx.phaseFiles ?? []).map((file) => specPath(file)));
  return named.filter((spec) => phase.has(spec));
}

// The canned report's entries for the named specs it writes that the tree did not have and the
// canned report does not already name.
function namedSpecFileChanges(
  ctx: Partial<DeveloperGateContext>,
  reported: SubmitFileChangesInput['fileChanges'],
): SubmitFileChangesInput['fileChanges'] {
  const named = new Set(reported.map((change) => change.filePath));
  return nullNamedSpecs(ctx)
    .filter((spec) => !named.has(spec) && ctx.pathExists?.(spec) !== true)
    .map((spec) => ({
      filePath: spec,
      operation: 'create' as const,
      isTest: true,
      summary: ['The spec the design names for the requirements this change satisfies.'],
    }));
}

// Some subscription probes request a canned payload without a built gate context.
function nullFinalSteps(
  ctx: Partial<DeveloperGateContext>,
): NonNullable<SubmitFileChangesInput['steps']> {
  return (ctx.plannedStepIds ?? []).map((step) => ({ step, status: 'done' }));
}

// The list's new and amended entries this phase creates.
function createdEntries(ctx: DeveloperGateContext): CrFunctionalAreaEntry[] {
  const creates = new Set(ctx.phaseCreates);
  return (ctx.functionalAreaList ?? []).filter(
    (entry) => entry.status !== 'existing' && creates.has(entry.functionalAreaId),
  );
}

// The canned report's entries for the map files of what this phase creates: `modify` for a file
// the worktree held before the run (the central list), `create` otherwise.
function createdMapFileChanges(ctx: DeveloperGateContext): SubmitFileChangesInput['fileChanges'] {
  // A canned payload asked for with no gate context (the subscription stub's `nullPayload('full',
  // {})`) has no map to write to: nothing to add.
  if ((ctx as Partial<DeveloperGateContext>).areaIndex === undefined) return [];
  const defining = new Map(declaredAreas(ctx.areaIndex).map((a) => [a.area, a.sourceFile]));
  const paths = [
    ...new Set(
      createdEntries(ctx).flatMap((entry) =>
        listMapFiles(entry, ctx.areaIndex.format, defining.get(entry.functionalAreaId)),
      ),
    ),
  ];
  return paths.map((filePath) => ({
    filePath,
    operation: ctx.pathExists?.(filePath) === true ? ('modify' as const) : ('create' as const),
    isTest: false,
    summary: [`The code map entry this phase creates, written by write_functional_area.`],
  }));
}

function renderDocs(payload: SubmitFileChangesInput, ctx: RenderContext): AgentArtifact[] {
  return renderFileChangesDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
  });
}

function toOutput(
  payload: SubmitFileChangesInput,
  gateCtx: DeveloperGateContext,
): StructuredOutput {
  // Every check's full result (design-levels-adoption 7.2, 6.1; plan-review-on-the-shared-doer-
  // reviewer-base 4.1): the record keeps it, and its code review is shown and reads it.
  const recorded = developerRecordedChecks(payload, gateCtx);
  const found = recorded.filter((check) => foundSomething(check));
  if (found.length > 0) {
    getLogger().info(
      {
        contractId: DEVELOPER_CONTRACT_ID,
        checks: found.map((check) => ({ checkId: check.checkId, codes: check.codes })),
      },
      `${SUBMIT_FILE_CHANGES}: ${String(found.length)} check(s) found something or could not check an item; recorded for the code review`,
    );
  }
  return developerOutput(payload, gateCtx, recorded);
}

function developerOutput(
  payload: SubmitFileChangesInput,
  gateCtx: DeveloperGateContext,
  recorded: ReturnType<typeof developerRecordedChecks>,
): StructuredOutput {
  const touched = touchedAreasOf(
    gateCtx.areaIndex,
    payload.fileChanges.map((change) => change.filePath),
  );
  const deferredSpecs = deferredSpecsOf(payload);
  return writeDoerDelivery(
    CHANGE_DELIVERY,
    {
      summary: renderFileChangesSummary(payload),
      payload,
      forWorkflow: {
        // A final fix that needs the design changed (2.3): the executor reads it and blocks the
        // step — nothing of it is committed.
        ...(payload.needsDesignChange !== undefined && {
          needsDesignChange: payload.needsDesignChange,
        }),
        // What this run was told, stamped so a revise of it is told the same (`revise-base.ts`).
        ...(gateCtx.finalFix === true && { toldParameters: { [FINAL_FIX_TOLD]: true } }),
        // Only when the code map actually demands one. An absent fact means "nothing to say",
        // which `resolveAssurance` reads as no bump — never as a de-escalation.
        ...(touched.level !== null && { assuranceLevel: touched.level }),
      },
      extensions: {
        // The spec files the developer's sandbox could not run, as the gate accepted them
        // (developer-loop-speed-and-judge-convergence 5.4): what the required verification script
        // is handed beside the plan's `verifiedBy.specs`. Absent when the phase deferred none.
        ...(deferredSpecs.length > 0 && { deferredSpecs }),
        touchedAreas: touched.areas,
      },
    },
    {
      identity: {},
      ...(gateCtx.scopeCompletion === undefined
        ? {}
        : {
            completion: {
              assessments: [gateCtx.scopeCompletion],
              current: gateCtx.scopeCompletion.inputDigest,
              sourceAssessments: [
                { source: 'scope', inputDigest: gateCtx.scopeCompletion.inputDigest },
              ],
            },
          }),
      // Its answers to the obligation list, with what the rule actually checked (7.3) — copied
      // into `gate.decided`, read by the code reviewers it is shown to.
      ...(gateCtx.documents !== undefined && {
        documentConformance: checkOf('obligation-ledger').stampAnswers(
          payload.documentConformance ?? [],
          gateCtx.documents,
        ),
      }),
      // Every check's full result: the record keeps it and its code review reads it.
      ...(recorded.length > 0 && { checks: recorded }),
    },
  );
}
