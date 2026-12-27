import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `code_review@1` contract — the last review to stop emitting prose.
//
// Everything a LEVEL needs lives in the shape rather than the prompt: typed
// verification, a mandatory citation per finding and a nit cap. There is no
// review window: the reviewer reviews what it is given. A record from before
// that (cr-throughput-review-and-verification Phase 1) may still carry
// `split_required`, so the contract reads every payload as a stored one
// (`CodeReviewPayload`) and a split reads as a rejection. `toOutput`
// hoists `decision` and `comments` for the generic gate interpreter — the
// only two keys it reads — while the full verdict rides alongside under
// `structuredVerdict`, the same key a human reviewer's route writes.

import type { CodeReviewFinding } from '@rogo/api-schemas';
import {
  admissibleFindings,
  codeReviewDecision,
  renderCodeReviewSummary,
  storedCodeReviewSchema,
  submitCodeReviewGateSchema,
  submittedStepSchema,
} from '@rogo/api-schemas';
import { firstLine } from '@rogo/api-schemas/primitives';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import {
  attestationContextFor,
  claimsNotOwed,
  stampAttestationVerification,
} from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import { cannedAttestations } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
  planStepCompletion,
} from '../../doer-reviewer/completion-facts.js';
import { completionReviewReasons } from '../../doer-reviewer/completion-review-reasons.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { readDoerDelivery, writeReviewerVerdict } from '../../doer-reviewer/delivery.js';
import { toldAssuranceLevel } from '../../domain/assurance-level.js';
import { checkOf } from '../../levels/checks.js';
import { PhaseSkips } from '../../pipeline/owed-steps/owed-steps.js';
import { getPlanFileStore } from '../../ports/PlanFileStore.port.js';
import { cannedClosedRowsOf } from '../../review-protocol/closed-rows.js';
import { renderReviewRoster } from '../../review-protocol/roster.js';
import type {
  ContractScenario,
  GateContextInput,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
  withAttestedDocumentIds,
} from '../../structured-contract/index.js';
import { readCited } from '../../structured-contract/worktree-read.js';
import { buildPathExistsOrNull } from '../../structured-contract/worktree-snapshot.js';
import { developerLevel } from '../developer/level.js';
import { phaseCompletionsFor } from '../phase-completion-facts.js';
import { readSavedRequirementProof, withRequirementSourceNames } from '../requirement-proof.js';
import { renderCodeReviewBrief } from './brief.js';
import { codeReviewL1, codeReviewL2, codeReviewL3 } from './definition.js';
import { findingContentsOf, openingQuoteOf } from './finding-quotes.js';
import type { CodeReviewGateContext } from './gate.js';
import { codeReviewGateFindings, codeReviewGateReason } from './gate.js';
import { codeReviewAsks, codeReviewHistoryDigest } from './history.js';
import { legacyRequirementSpecsOf } from './legacy-requirement-specs.js';
import { cannedFix } from './null-fix.js';
import { CITABLE_FILES, disputeCodeReviewPayload, nullCodeReviewPayload } from './null-payload.js';
import { renderCodeReviewDocs } from './renderers.js';
import { codeReviewProtocol } from './review-protocol.js';
import type { CodeReviewPayload, SubmitCodeReviewInput } from './schema.js';
import {
  buildCodeReviewTools,
  CODE_REVIEW_CONTRACT_ID,
  CODE_REVIEW_SERVER,
  SUBMIT_CODE_REVIEW,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(CODE_REVIEW_SERVER, SUBMIT_CODE_REVIEW);

// Its verdict, as its record's one writer validates it (plan-review-on-the-shared-doer-reviewer-base
// 2.6): the stored code review, its declared extension (`CODE_REVIEW_VERDICT`).
const CODE_REVIEW_DELIVERY = deliveryContract({
  contractId: CODE_REVIEW_CONTRACT_ID,
  side: 'reviewer',
  levelId: developerLevel.id,
  payloadSchema: storedCodeReviewSchema,
});

export const codeReviewContract: StructuredContract<CodeReviewPayload, CodeReviewGateContext> = {
  recordedCompletion: {
    revision: developerLevel.completion?.revision ?? 'unavailable',
    levelId: developerLevel.id,
    checks: LEVEL_REGISTRY.checksOf(developerLevel.id),
  },
  id: CODE_REVIEW_CONTRACT_ID,
  // Its three activity types, read from their declaration (`definition.ts`, 6.3).
  activityType: codeReviewL1.type,
  alsoServes: [codeReviewL2.type, codeReviewL3.type],
  // Attests the developer's obligation list (`upstreamConformance`, per obligation —
  // design-review-convergence 7.4) and re-attests the design's and the plan's against the diff,
  // owing of each list the obligations on documents its slice delivers (in-session-doer-validation
  // 9.1, 9.2); held to a verdict that agrees with its disputes (7.5). No conditional verdict: a
  // disputed `explain` — or a design `holds` the diff breaks — sends the code back.
  attestsObligations: {
    attestationsOf: (payload) => payload.upstreamConformance,
    // The work under review is the code (in-session-doer-validation Q3): a named test a confirm
    // cites must be there.
    codeExists: true,
    // Its findings as the review protocol reads them: a `blocking` severity blocks; the producer,
    // toHold and `file:line` are what a send-back's disputes are joined to — the producer named
    // where the id is on more than one of the lists it attests (obligation-list-review 1.2).
    findingsOf: (payload) => codeReviewProtocol.findingsOf(payload),
    verdictOf: (payload) => payload.verdict,
    verdictPolicy: {
      approving: ['approve'],
      sendBack: ['revise'],
      // No submit can carry it; a stored review finalized after the size limit went
      // (cr-throughput-review-and-verification Phase 1) still may, and is not refused for it.
      exempt: ['split_required'],
      defects: { producer: developerLevel.doer },
    },
    contextOf: ledgerContextOf,
  },
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: codeReviewProtocol,
  serverName: CODE_REVIEW_SERVER,
  submitTool: SUBMIT_CODE_REVIEW,
  // The submit-gate variant (Phase 0b caps) — see `submitCodeReviewGateSchema`.
  schema: submitCodeReviewGateSchema,
  // A stored payload upgrades string summary/finding/evidence to lists, then
  // meets the gate.
  storedSchema: storedCodeReviewSchema,
  buildTools: buildCodeReviewTools,
  buildGateContext,
  // An attestation naming its obligation and not its document gets the document (7.4).
  normalise: (raw) => withAttestedDocumentIds(raw),
  // The findings' files read through the submit's reader, so each quote is held to its line (9.3).
  prepareGate: async (payload, ctx, reader) => {
    const findingContents = await findingContentsOf(payload.findings, ctx.worktreeRoot, reader);
    return findingContents === null ? ctx : { ...ctx, findingContents };
  },
  gate: codeReviewGateReason,
  gateFindings: codeReviewGateFindings,
  preparedCompletion: (ctx) => reviewCompletionOf(ctx).completion,
  render: renderDocs,
  historyDigest: codeReviewHistoryDigest,
  reviewAsks: codeReviewAsks,
  // Who reviews this phase's code this round, what each one owns, and the checks that ran
  // before them (`local_verification`) — design-review-convergence 8.6. Then the guidance the
  // developer departed from, and why (design-levels-adoption 7.3), and what the developer's own
  // submit checks recorded (7.2): nothing when there is neither.
  promptBrief: (priorOutputs, run) =>
    renderCodeReviewBrief(renderReviewRoster(run, "This phase's code"), priorOutputs),
  // `dispute`: cycle 1 sends the code back on one owed `must` (obligation-list-review 2.3).
  scenarios: ['minimal', 'full', 'dispute', 'fix'],
  nullPayload: (scenario: ContractScenario, ctx) => {
    const approved: SubmitCodeReviewInput = {
      ...nullCodeReviewPayload(scenario),
      upstreamConformance: cannedAttestations(ledgerContextOf(ctx)),
      // From round 2 on, a row closing each finding it sent back (verified-review-cycle 5.5).
      ...cannedClosedRowsOf(ctx.reviewProtocol),
    };
    return scenario === 'dispute' ? disputeCodeReviewPayload(approved, ctx) : approved;
  },
  nullRevision: (scenario, ctx, run) =>
    scenario === 'fix' && ctx.cycle === 1 ? cannedFix(run) : Promise.resolve(null),
  toOutput,
  // A reviewer reads, and runs the allowlisted checks — through the hosted
  // `run_check` tool, never a shell. `Bash` stays on the denylist for every
  // structured contract: a reviewer with a shell can rewrite the code it is
  // judging. `run_check` gives it execution grounding with nothing to
  // inject into and nothing to write with.
  allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  // Run tools this step mounts (model-step-tools 1.1); `answer_ready_check` answers its
  // ready-for-review turn without a whole resubmit (3.4); git and the change's own reads (Phase 4);
  // the checks Rogo runs for it, their results, its sandbox and its base's checks (Phase 6).
  stepTools: [
    'run_check',
    'check_status',
    'check_results',
    'check_environment',
    'base_checks',
    'check_submission',
    'answer_ready_check',
    'changes',
    'diff',
    'file_at',
    'history',
    'read_file',
    'cr_record',
    'document',
    'obligations',
    'code_map',
    'check_citation',
    'quote_at',
    'locate_symbol',
    'references',
    'spec_files',
    'verification_facts',
    'phase_steps',
    // The valid targets of a blocking finding (model-step-tools 9.3).
    'parts',
  ],
};

async function buildGateContext(input: GateContextInput): Promise<CodeReviewGateContext> {
  const pathExists = await buildPathExistsOrNull(input.worktreePath);
  // The producer rows shown under the prior outputs — the developer's, the design's and the
  // plan's — for attestation (audit-pipeline Phase 7; in-session-doer-validation 9.1).
  // Its work is code (`attestsObligations.codeExists`): the lists are narrowed past what each
  // producer answered in its own work, as its prompt was (in-session-doer-validation 9.2).
  const attestation = attestationContextFor(input.priorOutputs, input.documentProfile, pathExists, {
    codeExists: codeReviewContract.attestsObligations?.codeExists === true,
  });
  const [prepared, requirementSpecs] = await Promise.all([
    phaseCompletionsFor(input, 'approve_delivery'),
    savedRequirementSpecsOf(input, pathExists),
  ]);
  const completion =
    input.completionPolicy === undefined
      ? legacyReviewedStepCompletion(input, await skippedStepIdsOf(input))
      : prepared.plan;
  const scopeCompletion = prepared.scope;
  const requirementAssessment = prepared.requirement;
  return {
    completionReasons: completionReviewReasons([
      completion,
      scopeCompletion,
      requirementAssessment,
      prepared.verification,
    ]),
    requirementCompletion: requirementAssessment,
    verificationCompletion: prepared.verification,
    // The gate-cycle step seeds `cycle` on every validator run it makes.
    // Absent only for a step outside a gate — that is its first cycle.
    cycle: readCycle(input.stepParameters),
    // Told by the gate, never inferred from the activity type (P7-D3).
    assuranceLevel: toldAssuranceLevel(input.stepParameters),
    pathExists,
    // The reviewer's own rows, if it files any — stamped, no longer owed (the obligation ledger,
    // design-review-convergence 7.2). pathExists is the TRI-STATE snapshot predicate.
    documents: {
      profile: input.documentProfile ?? null,
      pathExists,
      acceptedDecisionIds: await getDecisionMemory().allIds(input),
    },
    attestation,
    // Every requirement's named spec, as the developer's gate checked it on the tree it delivered
    // (verified-review-cycle 11.3; design-levels-adoption 6.2, 7.2): its saved result, read —
    // never run again (plan-review-on-the-shared-doer-reviewer-base 4.1); a record from before
    // Phase 4 keeps the old re-run (`legacy-requirement-specs.ts`).
    requirementSpecs,
    completion,
    scopeCompletion,
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    // Where the findings' files are read at submit, to hold each quote to its line (9.3).
    worktreeRoot: input.worktreePath,
    cannedCitation: await cannedCitationOf(input.worktreePath, pathExists),
  };
}

// What the canned dispute cites: the first fixture file the worktree holds, and a quote of its
// opening lines a quote check accepts (9.3). Null when neither file reads.
async function cannedCitationOf(
  worktreePath: string,
  pathExists: ((relPath: string) => boolean) | null,
): Promise<{ file: string; quote: string } | null> {
  const file = CITABLE_FILES.find((path) => pathExists === null || pathExists(path));
  if (file === undefined) return null;
  const [read] = (await readCited([file], worktreePath)) ?? [];
  const quote = openingQuoteOf(read?.content ?? null);
  return quote === null ? null : { file, quote };
}

// The steps the reviewed phase no longer owes (`owedSteps`), from the legacy path's source, the plan
// file: their reports are not held against the phase. Empty with no plan phase or no plan.
async function skippedStepIdsOf(input: GateContextInput): Promise<ReadonlySet<string>> {
  if (input.planPhaseId === null) return new Set();
  const skips = await PhaseSkips.of(input.changeRequestId);
  if (skips === PhaseSkips.NONE) return new Set();
  const plan = await getPlanFileStore().read(
    input.worktreePath,
    input.crDocsDir,
    input.changeRequestId,
  );
  const phase = plan?.phases.find((entry) => entry.id === input.planPhaseId);
  return phase === undefined ? new Set() : skips.skippedIds(phase.id, phase.steps);
}

function legacyReviewedStepCompletion(
  input: GateContextInput,
  skipped: ReadonlySet<string>,
): CodeReviewGateContext['completion'] {
  const producer = developerLevel.doer;
  const output =
    input.upstream === undefined
      ? (Object.getOwnPropertyDescriptor(input.priorOutputs, producer)?.value as unknown)
      : input.upstream.deliveries.get(producer)?.output;
  if (output === undefined) return null;
  const delivery = readDoerDelivery(output);
  const parsed = submittedStepSchema.array().safeParse(delivery.payload['steps']);
  if (!parsed.success) return null;
  const recordId =
    delivery.identity.recordId ?? input.upstream?.deliveries.get(producer)?.recordId ?? null;
  const parent = delivery.upstream.find((ref) => ref.level === developerLevel.parent);
  const revision = parent?.recordId ?? delivery.delivered.payloadDigest ?? 'legacy_unbound';
  return planStepCompletion({
    requireBinding: input.completionInput !== undefined,
    transition: 'approve_delivery',
    targetAttempt: input.activityRecordId,
    binding: completionBindingOf({
      conditionSetRevision: input.completionPolicy?.revision ?? null,
      generation: input.generation ?? null,
      deliveryDigests: completionDeliveryDigests(input.upstream),
      deliveries: [
        ...delivery.upstream,
        ...(recordId === null ? [] : [{ level: developerLevel.id, recordId }]),
      ],
      planRevision: parent?.recordId ?? null,
      tree: delivery.delivered.deliveredTree,
      treeExclusion: delivery.delivered.treeExclusion,
    }),
    level: developerLevel.id,
    recordId,
    sourceRevision: revision,
    // The reports of the steps the phase owes alone.
    steps: parsed.data.filter((step) => !skipped.has(step.step)),
    permittedWork: [],
  });
}

// The central requirement-spec check's result (`code.requirement-specs`, design-levels-adoption
// 7.2) as the developer's delivery under review saved it: the producer's accepted record by id where
// the run was told it (plan-review-on-the-shared-doer-reviewer-base 3.2), else the developer prior
// output the gatherer handed, read through the delivery reader (`savedCheckIn`). Null when there is
// no developer delivery (a lone review) or its check had nothing to look at. A record delivered
// before Phase 4 — no saved result, or one without its findings — gets the old re-run on the tree
// under review, in its one legacy module; saved findings that do not read are `notChecked`, which an
// approval is refused on.
async function savedRequirementSpecsOf(
  input: GateContextInput,
  pathExists: ((relPath: string) => boolean) | null,
): Promise<CodeReviewGateContext['requirementSpecs']> {
  const producer = developerLevel.doer;
  const output =
    input.upstream?.deliveries.get(producer)?.output ??
    // eslint-disable-next-line security/detect-object-injection -- the declared doer's activity type, into a gatherer-built map
    input.priorOutputs[producer];
  if (output === undefined) return null;
  const saved = readSavedRequirementProof(output, developerLevel.id);
  // Named compatibility: a definition without completion policy kept an empty check invisible.
  if (
    input.completionPolicy === undefined &&
    saved.outcome === 'saved' &&
    saved.result?.notChecked === undefined &&
    saved.result?.findings.length === 0 &&
    saved.result.items.length === 0
  )
    return null;
  if (saved.outcome === 'legacy' && input.completionPolicy !== undefined)
    return { checkId: 'code.requirement-specs', findings: [], items: [], notChecked: saved.reason };
  return saved.outcome === 'legacy'
    ? withRequirementSourceNames(
        await legacyRequirementSpecsOf(input, pathExists),
        developerLevel.id,
      )
    : saved.result;
}

function readCycle(stepParameters: Readonly<Record<string, unknown>>): number {
  const told = stepParameters['cycle'];
  return typeof told === 'number' && Number.isInteger(told) && told >= 1 ? told : 1;
}

function renderDocs(
  payload: CodeReviewPayload,
  ctx: RenderContext,
  gateCtx: CodeReviewGateContext,
): AgentArtifact[] {
  const { kept, dropped } = admissibleFindings(payload.findings, gateCtx.pathExists);
  return renderCodeReviewDocs({
    ...(ctx.completion === undefined ? {} : { completion: ctx.completion }),
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
    kept,
    dropped,
  });
}

function toOutput(payload: CodeReviewPayload, gateCtx: CodeReviewGateContext): StructuredOutput {
  // The drop happens HERE as well as in the renderer, deliberately: what the
  // producer's next cycle reads as `priorComments` must be the same set of
  // findings the document shows, never the raw submission.
  const { kept, dropped } = admissibleFindings(payload.findings, gateCtx.pathExists);
  const summary = renderCodeReviewSummary(payload, kept);
  return writeReviewerVerdict(
    CODE_REVIEW_DELIVERY,
    {
      summary: firstLine(summary),
      // The full verdict, where the review surface reads it.
      payload,
      // For the generic gate interpreter — `inferVerdict` and `reviewDecisionOf` read exactly
      // these two and nothing else.
      decision: codeReviewDecision(payload.verdict),
      comments: summary,
      forWorkflow: {},
      extensions: {
        // G3 — the false-success guard counts evidence rows. A citation IS a piece of evidence,
        // so an approval with no findings reads as what it is: ungrounded, and detectably so.
        evidence: kept.map((finding) => toEvidence(finding)),
        droppedFindingCount: dropped.length,
      },
    },
    {
      identity: {},
      ...reviewCompletionOf(gateCtx),
      // Claimed + checked, per delivered document (audit-pipeline Phase 2).
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        gateCtx.documents,
      ),
      attestations: {
        // The reviewer's attestation of the producer's rows (Phase 7), each locator stamped with
        // what the rule checked of it (in-session-doer-validation 6.2).
        upstreamConformance: stampAttestationVerification(
          payload.upstreamConformance,
          gateCtx.attestation,
        ),
        // The producer claims it owed no attestation for — their documents were not delivered
        // to it (review-gate-robustness 4b) — copied into `gate.decided`.
        claimsNotDelivered: claimsNotOwed(gateCtx.attestation),
      },
    },
  );
}

function reviewCompletionOf(ctx: CodeReviewGateContext): {
  completion?: import('@rogo/api-schemas').CompletionPart;
} {
  const assessments = [
    ctx.completion,
    ctx.requirementCompletion,
    ctx.scopeCompletion,
    ctx.verificationCompletion,
  ].filter((entry) => entry != null);
  const active = assessments.find((entry) => !entry.eligible) ?? assessments[0];
  if (active === undefined) return {};
  return {
    completion: {
      assessments,
      current: active.inputDigest,
      sourceAssessments: assessments.flatMap((assessment) =>
        [...new Set(assessment.conditions?.map((condition) => condition.source.kind))].map(
          (source) => ({ source, inputDigest: assessment.inputDigest }),
        ),
      ),
    },
  };
}

function toEvidence(finding: CodeReviewFinding): {
  file: string;
  line: number;
  claim: readonly string[];
} {
  return { file: finding.file, line: finding.line, claim: finding.finding };
}
