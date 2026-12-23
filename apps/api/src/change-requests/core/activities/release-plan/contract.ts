import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `release_plan@1` structured contract — the release planner's
// deliverable, as data rather than prose.
//
// What changed with this contract: the planner used to end its turn with a
// markdown plan and a fenced JSON block, and the system regex-scraped both
// out of the chat. Nothing checked that the plan kept the triage's slicing,
// that its phase ids were real, or that the files it named existed — and a
// step whose deliverable is "whatever the last message said" can never report
// that it produced nothing.
//
// `buildGateContext` is where every read happens: whether the step told the planner a detailed
// design ran (_plans/mvp-rework/08-planner.md), the detailed design's files and the work beyond
// code a phase may carry (numbered BC1…, `beyond-code.ts`), the risk register and the planning
// conditions, the requirement universe, and a worktree snapshot so the file rule can be a pure
// synchronous predicate.

import {
  RELEASE_PLAN_SUBMIT_CAPS,
  type ReleasePlanCaps,
  releasePlanSchemas,
  reviseReleasePlanSchema,
  storedReleasePlanSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import { compileAreaIndex } from '../../../../governance/core/code-map-driven-governance/area-map.js';
import { declaredAreas } from '../../../../governance/core/code-map-driven-governance/labels.js';
import { cannedObligationAnswers } from '../../../../governance/core/obligation-ledger/canned.js';
import type { CitableFile } from '../../../../governance/core/obligation-ledger/citable.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import { MAX_DOES_ENTRIES } from '../../../../platform/core/domain/settings/planning.js';
import { readSpecPatterns } from '../../../../shared/core/domain/spec-patterns.js';
import { crDocsDirRel, crPlanFileRel } from '../../deliverables/index.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../doer-reviewer/delivery.js';
import { foundSomething } from '../../doer-reviewer/recorded-checks.js';
import { currentFunctionalAreaList } from '../../domain/functional-area-list.js';
import {
  type RequiredVerificationFact,
  readPackageScripts,
  readRequiredVerificationFacts,
  type UnreadableFactSource,
} from '../../domain/required-verification-facts.js';
import { runsSpecsAfterDelivery } from '../../domain/verification-settings.js';
import { checkOf } from '../../levels/checks.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import type {
  ContractRunFacts,
  ContractScenario,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  designRiskIds,
  READ_ONLY_DISALLOWED_TOOLS,
  requirementUniverse,
  toolWireName,
} from '../../structured-contract/index.js';
import { reviseVariantOf } from '../../structured-contract/revise-merge.js';
import {
  docsDirRelative,
  pathExistsIn,
  snapshotWorktree,
} from '../../structured-contract/worktree-snapshot.js';

import { triageBeyondCode } from './beyond-code.js';
import { renderReleasePlanBrief } from './brief.js';
import {
  DETAILED_DESIGN_SKIPPED,
  DETAILED_DESIGN_TOLD,
  decisionSpecList,
  designBeyondCode,
  designComponentList,
  designFileList,
  type PlannerMode,
  plannerModeOf,
  solutionDesignBeyondCode,
} from './design-files.js';
import { submitCommandsOf } from './done-means.js';
import type { ReleasePlanGateContext } from './gate.js';
import {
  releasePlanGateFindings,
  releasePlanGateReason,
  releasePlanRecordedChecks,
} from './gate.js';
import { releasePlanHistoryDigest } from './history.js';
import { plannerLevel } from './level.js';
import {
  advertisedReleasePlanSchema,
  advertisedReleasePlanSchemaFor,
  fileReleasePlanSchema,
  fileReleasePlanSchemaFor,
  normaliseReleasePlan,
} from './normalise.js';
import { nullReleasePlanPayload } from './null-payload.js';
import { nullReleasePlanRevise } from './null-revise.js';
import { planningConditionsOf } from './planning-conditions.js';
import { renderReleasePlanDocs } from './renderers.js';
import { releasePlanProtocol } from './review-protocol.js';
import type { SubmitReleasePlanInput } from './schema.js';
import {
  buildReleasePlanTools,
  RELEASE_PLAN_CONTRACT_ID,
  RELEASE_PLAN_SERVER,
  releasePlanToolsFor,
  SUBMIT_RELEASE_PLAN,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(RELEASE_PLAN_SERVER, SUBMIT_RELEASE_PLAN);

// The planner's delivery, as its record's one writer validates it (plan-review-on-the-shared-
// doer-reviewer-base 2.6): the stored plan, its declared extension (`RELEASE_PLAN_DELIVERY`).
const PLAN_DELIVERY = deliveryContract({
  contractId: RELEASE_PLAN_CONTRACT_ID,
  side: 'doer',
  levelId: plannerLevel.id,
  payloadSchema: storedReleasePlanSchema,
});

export const releasePlanContract: StructuredContract<
  SubmitReleasePlanInput,
  ReleasePlanGateContext
> = {
  recordedCompletion: {
    revision: plannerLevel.completion?.revision ?? 'unavailable',
    levelId: plannerLevel.id,
    checks: LEVEL_REGISTRY.checksOf(plannerLevel.id),
  },
  id: RELEASE_PLAN_CONTRACT_ID,
  activityType: 'release_planner',
  // Answers its obligation list (`documentConformance`, item by item — design-review-convergence
  // 7.3); its output carries the list, which every plan reviewer attests. The plan file this
  // submit renders is citable, by phase and step (`<plan file>#P2.S3`), though it is not on
  // disk until the plan is accepted.
  answersObligations: {
    answersOf: (payload) => payload.documentConformance,
    citablePaths: planCitablePaths,
    contextOf: ledgerContextOf,
  },
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: releasePlanProtocol,
  serverName: RELEASE_PLAN_SERVER,
  submitTool: SUBMIT_RELEASE_PLAN,
  schema: submitReleasePlanSchema,
  // A committed `result.json` or a recorded draft is a stored plan: read at the
  // fixed ceiling, never the submit caps (settings-registry decision 5 / 1.4a).
  storedSchema: storedReleasePlanSchema,
  // Work beyond code is picked by id from the listed entries (`promptBrief`);
  // `normalise` stores the listed text in its place, and the advertised
  // shape asks for ids (pipeline-efficiency #4b).
  advertisedSchema: advertisedReleasePlanSchema,
  // A person's `result.json` is shown the whole plan without a revise's `fixes`.
  fileSchema: fileReleasePlanSchema,
  normalise: normaliseReleasePlan,
  promptBrief: renderReleasePlanBrief,
  buildTools: buildReleasePlanTools,
  // A change request that froze another `does` cap submits against it (settings-registry 5.1).
  forSettings: releasePlanForSettings,
  buildGateContext,
  gate: releasePlanGateReason,
  gateFindings: releasePlanGateFindings,
  render: renderDocs,
  historyDigest: releasePlanHistoryDigest,
  scenarios: ['minimal', 'full'],
  nullPayload: (scenario: ContractScenario, ctx) => ({
    ...nullReleasePlanPayload(scenario, ctx),
    documentConformance: cannedObligationAnswers(ledgerContextOf(ctx)),
  }),
  // On a revise, the canned planner edits only the part its failed list names (3.2).
  nullRevise: (_scenario, ctx) => nullReleasePlanRevise(ctx),
  toOutput,
  // Read-only: the plan describes work, it does not do it. The document is
  // rendered from the payload by code, so the model has no reason to write.
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1); `answer_ready_check` answers its
  // ready-for-review turn without a whole resubmit (3.4); git and the change's own reads (Phase 4).
  stepTools: [
    'check_submission',
    'preview_document',
    'check_claims',
    'answer_ready_check',
    'changes',
    'diff',
    'read_file',
    'cr_record',
    'document',
    'obligations',
    'code_map',
    'decisions',
    'check_citation',
    'quote_at',
    'locate_symbol',
    'references',
    'spec_files',
    'verification_facts',
    'classify_done_means',
    'performer_of',
  ],
};

// The release plan built for one change request's frozen `does` cap
// (`planning.step.maxDoesEntries`, settings-registry 5.1, decision 5): the submit schema,
// the advertised shape and the submit tool's own re-parse take the cap; the stored schema, the
// renderers, `toOutput`, the gate and the canned payloads come through as registered. The
// registered contract itself at the default cap; otherwise one object per cap, built once — the
// setting's bounds keep the set small. A revise run takes that contract's revise variant, also
// built once per cap.
type ReleasePlanContract = StructuredContract<SubmitReleasePlanInput, ReleasePlanGateContext>;

const releasePlanByCap = new Map<number, ReleasePlanContract>();
const reviseByCap = new Map<number, ReleasePlanContract>();

// A revise (obligation-list-review-and-scoped-revision 3.2) takes the revise variant of the
// contract built for its cap: the envelope advertised and shown, the whole plan judged.
function releasePlanForSettings(
  frozen: FrozenSettings | null,
  run?: ContractRunFacts,
): ReleasePlanContract {
  const maxDoesEntries = frozenValue(frozen, MAX_DOES_ENTRIES);
  const whole = releasePlanForCap({ maxDoesEntries });
  if (run?.revise !== true) return whole;
  const known = reviseByCap.get(maxDoesEntries);
  if (known !== undefined) return known;
  const built = reviseVariantOf(whole, reviseReleasePlanSchema);
  reviseByCap.set(maxDoesEntries, built);
  return built;
}

function releasePlanForCap(caps: ReleasePlanCaps): ReleasePlanContract {
  if (caps.maxDoesEntries === RELEASE_PLAN_SUBMIT_CAPS.maxDoesEntries) return releasePlanContract;
  const known = releasePlanByCap.get(caps.maxDoesEntries);
  if (known !== undefined) return known;
  const schemas = releasePlanSchemas(caps);
  const advertisedSchema = advertisedReleasePlanSchemaFor(schemas);
  const built: ReleasePlanContract = {
    ...releasePlanContract,
    schema: schemas.submit,
    advertisedSchema,
    fileSchema: fileReleasePlanSchemaFor(schemas),
    buildTools: releasePlanToolsFor(schemas.submit, advertisedSchema),
  };
  releasePlanByCap.set(caps.maxDoesEntries, built);
  return built;
}

async function buildGateContext(input: GateContextInput): Promise<ReleasePlanGateContext> {
  const mode = modeOnThisRun(input);
  const detailedDesignTold = mode === 'detailed_design';
  // ONE snapshot, two readings: the typed listing the file rule looks paths up
  // in (null when it failed — "we failed to look" is not evidence a path is
  // invented, so nothing is refused on it) and the TRI-STATE predicate the
  // document-conformance rule uses (null when it failed, so the rule says
  // "not checked" instead of silently passing citations).
  const listing = await snapshotWorktree(input.worktreePath);
  const areaIndex = await compileAreaIndex(input.worktreePath);
  const list = await currentFunctionalAreaList(input.changeRequestId);
  const { requiredVerification, submitCommands, specPatterns, specsRunAfterDelivery } =
    await verificationFactsOf(input);

  return {
    requirementIds: requirementUniverse(input.priorOutputs),
    detailedDesignTold,
    plannerMode: mode,
    designFiles: designFileList(input.priorOutputs),
    designComponents: mode === 'solution_design' ? designComponentList(input.priorOutputs) : [],
    beyondCodeList: beyondCodeOf(mode, input.priorOutputs),
    beyondCodeSource: mode,
    riskIds: designRiskIds(input.priorOutputs),
    planningConditions: planningConditionsOf(input.priorOutputs),
    ...decisionSpecsField(input.priorOutputs),
    // The code map, for `stricter_review_unsupported` (06): compiled as the developer's is.
    areaIndex,
    // The CR functional area list (15-functional-domain-gates): the new and amended functional
    // areas the plan creates, phase by phase. Null on a CR the list does not gate.
    functionalAreaList: list?.gated === true ? list.entries : null,
    definingPolicies: new Map(declaredAreas(areaIndex).map((a) => [a.area, a.sourceFile])),
    listing,
    // Where this submit's plan file lands, so the ledger counts it as citable.
    ...docsDirField(input),
    // Document conformance (doc-catalog Phase 5).
    documents: {
      profile: input.documentProfile ?? null,
      pathExists: pathExistsIn(listing),
      acceptedDecisionIds: await getDecisionMemory().allIds(input),
    },
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    ...(input.revise !== undefined && { revise: input.revise }),
    ...(requiredVerification.length > 0 && { requiredVerification }),
    ...(submitCommands.length > 0 && { submitCommands }),
    ...(specPatterns !== null && { specPatterns }),
    ...(specsRunAfterDelivery !== null && { specsRunAfterDelivery }),
  };
}

function decisionSpecsField(
  priorOutputs: GateContextInput['priorOutputs'],
): Pick<ReleasePlanGateContext, 'decisionSpecs'> {
  const decisionSpecs = decisionSpecList(priorOutputs);
  return decisionSpecs === null ? {} : { decisionSpecs };
}

// A file the required-verification facts could not read: logged here, read as absent there.
function logUnreadableFactSource(unreadable: UnreadableFactSource): void {
  const fields = { source: unreadable.source, path: unreadable.path, err: unreadable.error };
  // A missing file, or a script file the command may not run, is detail; anything else is a fallback.
  if (unreadable.absent || unreadable.source === 'script_file')
    getLogger().debug(fields, 'required_verification.source_unreadable');
  else getLogger().warn(fields, 'required_verification.source_unreadable');
}

interface VerificationFacts {
  requiredVerification: RequiredVerificationFact[];
  // The commands Rogo runs at the submit (model-step-tools 8.1): what a doneMeans may not name.
  submitCommands: string[];
  // The repository's spec patterns (`readSpecPatterns`); null when its settings were not read.
  specPatterns: readonly string[] | null;
  specsRunAfterDelivery: boolean | null;
}

const NO_VERIFICATION_FACTS: VerificationFacts = {
  requiredVerification: [],
  submitCommands: [],
  specPatterns: null,
  specsRunAfterDelivery: null,
};

// The repository's required verification scripts, from its settings, with the package scripts
// they run read off the worktree (developer-loop-speed-and-judge-convergence 5.3) — the same
// facts the planner's brief names — and its spec patterns, which a step's `verifiedBy.specs` must
// match (one-citation-reader 7.2). A lookup that fails reads as none: the gate then refuses only
// `check:all` and holds `verifiedBy.specs` to the default patterns, and `local_verification` still
// runs the required scripts.
async function verificationFactsOf(input: GateContextInput): Promise<VerificationFacts> {
  try {
    const cr = await getChangeRequestService().findById(input.changeRequestId);
    if (cr === null) return NO_VERIFICATION_FACTS;
    const repo = await getRepositoryService().findById(cr.repositoryId);
    if (repo === null) return NO_VERIFICATION_FACTS;
    return {
      specPatterns: readSpecPatterns(repo.settings),
      specsRunAfterDelivery: runsSpecsAfterDelivery(repo.settings),
      submitCommands: submitCommandsOf(
        repo.settings,
        await readPackageScripts(input.worktreePath, logUnreadableFactSource),
      ),
      requiredVerification: await readRequiredVerificationFacts(
        repo.settings,
        input.worktreePath,
        logUnreadableFactSource,
      ),
    };
  } catch (error) {
    getLogger().warn(
      { contractId: RELEASE_PLAN_CONTRACT_ID, changeRequestId: input.changeRequestId, err: error },
      `${SUBMIT_RELEASE_PLAN}: required verification not read`,
    );
    return NO_VERIFICATION_FACTS;
  }
}

// Told, never sniffed: the step's own parameters (the planner row's `detailedDesign`, or what the
// row tells it at the triage's depth — 9.2), or on a revise — handed no row parameters — what its
// base was told (`ReviseBase.baseParameters`), which `toOutput` stamps again so a later revise
// inherits it too. Told nothing: a frozen pre-08 table, the planning triage's.
function modeOnThisRun(input: GateContextInput): PlannerMode {
  return (
    plannerModeOf(input.stepParameters) ??
    plannerModeOf(input.revise?.baseParameters) ??
    'planning_triage'
  );
}

// The work beyond code a phase may carry, from the design the run builds on.
function beyondCodeOf(mode: PlannerMode, priorOutputs: GateContextInput['priorOutputs']) {
  if (mode === 'detailed_design') return designBeyondCode(priorOutputs);
  if (mode === 'solution_design') return solutionDesignBeyondCode(priorOutputs);
  return triageBeyondCode(priorOutputs);
}

// What a run told it builds on stamps on its output, so a revise of it is told the same.
function toldStamp(mode: PlannerMode | undefined): Record<string, unknown> | null {
  if (mode === 'detailed_design') return { [DETAILED_DESIGN_TOLD]: true };
  if (mode === 'solution_design') return { [DETAILED_DESIGN_TOLD]: DETAILED_DESIGN_SKIPPED };
  return null;
}

function docsDirField(input: GateContextInput): { crDocsDirRel?: string } {
  const rel = docsDirRelative(input.worktreePath, input.crDocsDir);
  return rel === null ? {} : { crDocsDirRel: rel };
}

// The plan file this submit renders (design-review-convergence 7.7), at the path the renderer
// writes it to (`crPlanFileRel`, re-rooted on this CR's docs dir), with its content
// (in-session-doer-validation 1.2): the bytes the renderer writes, so a `path:line`, a quote or a
// `<plan file>#P2.S3` into the plan is checked though it is not on disk yet — its sections are
// read off those bytes (`sectionsOf`: each phase by its id, `P2`, each step by `P2.S3`;
// one-citation-reader-and-shared-helpers 4.4). When the render fails there are no bytes: the
// file then names the payload's phase and step ids as its sections (`P2`, `P2.S3`, never a bare
// `S3`), so a `#section` of it is still held to one. A plan that states claims also renders
// `planning/current-behaviour.md` (verified-review-cycle 11.2), citable the same way — the
// document a `claim:<id>` resolves into.
function planCitablePaths(
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
): CitableFile[] {
  const dir = ctx.crDocsDirRel;
  if (dir === undefined) return [];
  const rendered = renderedPlanDocs(payload);
  if (rendered !== null) {
    return rendered.map((doc) => ({ path: `${dir}/${doc.path}`, content: doc.content }));
  }
  const sections = payload.phases.flatMap((phase) => [
    phase.id,
    ...phase.steps.map((step) => `${phase.id}.${step.id}`),
  ]);
  return [{ path: `${dir}/${planFileInDocsDir()}`, sections: [...new Set(sections)] }];
}

// The documents the accepted submit renders — the plan file first — each by its path inside the CR
// docs dir, under a placeholder CR identity: the identity reaches only the `cr:` line and a title,
// one line either way, so every line number is the one that lands. Null when the render throws (a
// plan its own file schema refuses) — then the plan file is citable without content, and a line
// into it is not checked.
function renderedPlanDocs(
  payload: SubmitReleasePlanInput,
): { path: string; content: string }[] | null {
  const placeholderDir = `${crDocsDirRel(PLACEHOLDER_CR.number, PLACEHOLDER_CR.slug)}/`;
  try {
    return renderReleasePlanDocs({
      crNumber: PLACEHOLDER_CR.number,
      crSlug: PLACEHOLDER_CR.slug,
      crTitle: '',
      payload,
    }).flatMap((doc) =>
      doc.relativePath.startsWith(placeholderDir)
        ? [{ path: doc.relativePath.slice(placeholderDir.length), content: doc.content }]
        : [],
    );
  } catch (error) {
    getLogger().warn(
      { contractId: RELEASE_PLAN_CONTRACT_ID, err: error },
      `${SUBMIT_RELEASE_PLAN}: plan file not rendered for citation`,
    );
    return null;
  }
}

const PLACEHOLDER_CR = { number: 0, slug: 'citable' };

// The plan file's path inside a CR docs dir, from the layout's own two helpers.
function planFileInDocsDir(): string {
  return crPlanFileRel(PLACEHOLDER_CR.number, PLACEHOLDER_CR.slug).slice(
    crDocsDirRel(PLACEHOLDER_CR.number, PLACEHOLDER_CR.slug).length + 1,
  );
}

function renderDocs(payload: SubmitReleasePlanInput, ctx: RenderContext): AgentArtifact[] {
  return renderReleasePlanDocs({
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
  });
}

function toOutput(payload: SubmitReleasePlanInput, ctx: ReleasePlanGateContext): StructuredOutput {
  // Every check's full result (design-levels-adoption 6.1; plan-review-on-the-shared-doer-reviewer-
  // base 4.1): the record keeps it, and its plan reviewer is shown it.
  const recorded = releasePlanRecordedChecks(payload, ctx);
  const found = recorded.filter((check) => foundSomething(check));
  if (found.length > 0) {
    getLogger().info(
      {
        contractId: RELEASE_PLAN_CONTRACT_ID,
        checks: found.map((check) => ({ checkId: check.checkId, codes: check.codes })),
      },
      `${RELEASE_PLAN_CONTRACT_ID}: ${String(found.length)} check(s) found something or could not check an item; recorded for the reviewer`,
    );
  }
  return planOutput(payload, ctx, recorded);
}

function planOutput(
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
  recorded: ReturnType<typeof releasePlanRecordedChecks>,
): StructuredOutput {
  const uncoveredRequirementIds = uncovered(payload, ctx);
  const files = new Set(payload.phases.flatMap((phase) => phase.files.map((file) => file.path)));
  const coverage =
    uncoveredRequirementIds.length === 0
      ? 'all requirements covered'
      : `uncovered: ${uncoveredRequirementIds.join(', ')}`;
  const told = toldParametersOf(ctx);
  return writeDoerDelivery(
    PLAN_DELIVERY,
    {
      summary: `Plan: ${String(payload.phases.length)} phase(s), ${String(files.size)} file(s) — ${coverage}`,
      payload,
      forWorkflow: {
        // What the workflow keeps of the phases: their count (`retainResult`), never the specs.
        plannerPhaseCount: payload.phases.length,
        // What this run was told, stamped so a revise of it is told the same (`revise-base.ts`).
        ...(told !== null && { toldParameters: told }),
      },
      extensions: {
        // For `PhaseSynthesizer`, which creates one phase row per entry in order. It reads
        // `{ name, description }` — mapping it HERE is what keeps the synthesizer ignorant of
        // which contract produced the plan. `description` is a single stored string (agent
        // context, not UI prose), so the bullet list joins into one line here.
        phases: payload.phases.map((phase) => ({
          name: `${phase.id} — ${phase.title}`,
          description: phase.delivers.join('; '),
        })),
        // Computed by code, never by the model (08; the planning triage hoisted it before): the
        // requirements no phase covers — what plan review's coverage gate reads.
        uncoveredRequirementIds,
      },
    },
    {
      identity: {},
      // Claimed + checked, per delivered document (audit-pipeline Phase 2).
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        ctx.documents,
      ),
      // Every check's full result: the record keeps it and its plan reviewer is shown it.
      ...(recorded.length > 0 && { checks: recorded }),
    },
  );
}

// The `told` stamp of this run's mode; null for an untold run.
function toldParametersOf(ctx: ReleasePlanGateContext): Record<string, unknown> | null {
  return toldStamp(ctx.plannerMode ?? (ctx.detailedDesignTold ? 'detailed_design' : undefined));
}

// The requirement universe less what the phases claim, in the universe's order.
function uncovered(payload: SubmitReleasePlanInput, ctx: ReleasePlanGateContext): string[] {
  const covered = new Set(payload.phases.flatMap((phase) => phase.satisfies));
  return ctx.requirementIds.filter((id) => !covered.has(id));
}
