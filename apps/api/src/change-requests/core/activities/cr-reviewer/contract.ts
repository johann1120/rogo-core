// The `cr_review@1` contract — the merge gate, off the fence at last
// (claude-5-prompt-alignment Phase 4.2).
//
// `cr_reviewer` was the last LIVE activity whose deliverable was scraped out
// of chat prose: a ```json block the parser hunted for, and, when it found
// none, a fallback that decided the verdict by testing whether the word
// "approved" appeared in the transcript without "rejected". That is the last
// step before a change request merges.
//
// `toOutput` hoists `decision` and `comments` for the generic gate
// interpreter — `inferVerdict` and `reviewDecisionOf` read exactly those two
// and nothing else — while the full verdict rides alongside under
// `structuredVerdict`, the same key a human reviewer's route writes.

import {
  type CompletionPart,
  type CrReviewCaps,
  crReviewSchemas,
  type FunctionalAreaCheck,
  functionalAreaCheckSchema,
  renderCrReviewSummary,
  SUBMIT_REVIEW_GATE_CAPS,
  storedReviewSchema,
  submitReviewGateSchema,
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
import {
  type FrozenSettings,
  frozenValue,
} from '../../../../platform/core/domain/settings/frozen.js';
import {
  SUBMIT_REVIEW_GATE_CAPS_COMMENTS,
  SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION,
} from '../../../../platform/core/domain/settings/review-and-ship.js';
import { completionReviewReasons } from '../../doer-reviewer/completion-review-reasons.js';
import { settledCompletion } from '../../doer-reviewer/completion-settlements.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeReviewerVerdict } from '../../doer-reviewer/delivery.js';
import {
  ADOPTED_ASSUMPTIONS_HEADING,
  adoptedAssumptionList,
  adoptedAssumptionsOf,
} from '../../domain/adopted-assumptions.js';
import { crScopedKey } from '../../domain/prior-output.js';
import { filesNamedIn } from '../../review-protocol/failed-list.js';
import { joinBriefSections, renderReviewRoster } from '../../review-protocol/roster.js';
import { scopeCompletionForReview } from '../../scope/scope-receipt.js';
import type {
  ContractScenario,
  GateContextInput,
  PriorOutputs,
  RenderContext,
  StructuredContract,
  StructuredOutput,
} from '../../structured-contract/index.js';
import {
  READ_ONLY_DISALLOWED_TOOLS,
  toolWireName,
  withAttestedDocumentIds,
} from '../../structured-contract/index.js';
import { buildPathExistsOrNull } from '../../structured-contract/worktree-snapshot.js';
import { developerLevel } from '../developer/level.js';
import { aggregateCompletionForReview } from './completion.js';
import type { CrReviewGateContext } from './gate.js';
import { crReviewGateFindings, crReviewGateReason, functionalAreaReasons } from './gate.js';
import { crReviewAsks } from './history.js';
import { nullCrReviewPayload } from './null-payload.js';
import { renderCrReviewDocs } from './renderers.js';
import { crReviewProtocol } from './review-protocol.js';
import type { SubmitReviewInput } from './schema.js';
import {
  advertisedCrReviewSchema,
  advertisedCrReviewSchemaFor,
  normaliseCrReview,
} from './server-filled.js';
import {
  buildCrReviewTools,
  CR_REVIEW_CONTRACT_ID,
  CR_REVIEW_SERVER,
  crReviewToolsFor,
  SUBMIT_REVIEW,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(CR_REVIEW_SERVER, SUBMIT_REVIEW);

// Its verdict, as its record's one writer validates it (plan-review-on-the-shared-doer-reviewer-base
// 2.6): the stored final review; no extension of its own (`CR_REVIEW_VERDICT`).
const CR_REVIEW_DELIVERY = deliveryContract({
  contractId: CR_REVIEW_CONTRACT_ID,
  side: 'reviewer',
  payloadSchema: storedReviewSchema,
});

export const crReviewContract: StructuredContract<SubmitReviewInput, CrReviewGateContext> = {
  id: CR_REVIEW_CONTRACT_ID,
  activityType: 'cr_reviewer',
  // Attests the union of the doers' obligation lists it is shown (`upstreamConformance`, per
  // obligation — design-review-convergence 7.4), and is held to a verdict that agrees with its
  // disputes (7.5). One cycle, no conditional: a disputed `explain` rejects too.
  attestsObligations: {
    attestationsOf: (payload) => payload.upstreamConformance,
    // An issue carries no anchor, so a send-back's dispute is joined to a `blocker` naming its
    // obligation (and producer, where the id is on more than one list) with a toHold
    // (obligation-list-review 1.2).
    // Its files bound the developer's fix: each becomes a failed entry's anchor
    // (final-review-sends-fixes-to-developer 1.2).
    findingsOf: (payload) =>
      payload.issues.map((issue, index) => ({
        id: issue.id ?? `i${String(index + 1)}`,
        blocking: issue.severity === 'blocker',
        ...(issue.obligationId !== undefined && { obligationId: issue.obligationId }),
        ...(issue.activityType !== undefined && { activityType: issue.activityType }),
        ...(issue.toHold !== undefined && { toHold: issue.toHold }),
        ...(issue.files.length > 0 && { files: issue.files }),
      })),
    verdictOf: (payload) => payload.decision,
    verdictPolicy: { approving: ['approved'], sendBack: ['rejected'] },
    contextOf: ledgerContextOf,
  },
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: crReviewProtocol,
  serverName: CR_REVIEW_SERVER,
  submitTool: SUBMIT_REVIEW,
  // The submit-gate variant (Phase 0b caps); see `submitReviewGateSchema`.
  schema: submitReviewGateSchema,
  // What the finalize re-validation reads: string comments/descriptions
  // upgrade to lists, an issue with no id is numbered, then meet the gate.
  storedSchema: storedReviewSchema,
  // An issue's id is Rogo's to fill, by position (`i1`, `i2`, …): the model is
  // asked for issues without one (_plans/review-panels.md 1.3).
  // …and an attestation naming its obligation and not its document gets the document (7.4).
  normalise: (raw) => normaliseCrReview(withAttestedDocumentIds(raw)),
  advertisedSchema: advertisedCrReviewSchema,
  buildTools: buildCrReviewTools,
  // A change request that froze other caps submits against them (settings-registry 5.2a).
  forSettings: crReviewForSettings,
  // The producer rows shown under the prior outputs, for attestation
  // (audit-pipeline Phase 7) — the one thing outside the payload this gate
  // reads; see the note in `gate.ts`.
  buildGateContext,
  // The assumptions Rogo adopted for the requester, listed in the reviewer's
  // message so it checks the change holds to them (#13).
  // Who else reviews the change this round comes first (design-review-convergence 8.6) — nothing
  // while the final gate runs one validator and no panel.
  promptBrief: (priorOutputs, run) =>
    joinBriefSections([
      renderReviewRoster(run, 'This change'),
      renderAdoptedAssumptionsBrief(priorOutputs),
    ]),
  gate: crReviewGateReason,
  gateFindings: crReviewGateFindings,
  preparedCompletion: (ctx) => completionPartOf(ctx),
  render: renderDocs,
  // Every issue, ranked by its own severity — the `severity.md` scale.
  reviewAsks: crReviewAsks,
  scenarios: ['minimal', 'full'],
  nullPayload: (scenario: ContractScenario, ctx) => ({
    ...nullCrReviewPayload(scenario),
    upstreamConformance: cannedAttestations(ledgerContextOf(ctx)),
  }),
  toOutput,
  humanPayload,
  // Reads the whole change, and runs the allowlisted checks — through the
  // hosted `run_check` tool, never a shell. This is the only reviewer that
  // sees the change as one thing, so it is the only one that can catch a
  // regression across a phase boundary, and that class of defect shows up
  // when the suite runs rather than when the diff is read.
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
    // Each phase's changes, the files more than one touched, every requirement's proof (9.4).
    'phase_changes',
    'seams',
    'requirement_trace',
  ],
};

// The final review built for one change request's frozen caps
// (`review-and-ship.submitReviewGateCaps.{comments,description}`, settings-registry 5.2a,
// decision 5): the gate schema, the advertised shape and the submit tool's own re-parse take them;
// `storedSchema` (the fixed ceiling), `humanPayload`, the renderers and the gate
// come through as registered. The registered contract itself at the default caps; otherwise one
// object per pair of caps, built once.
type CrReviewContract = StructuredContract<SubmitReviewInput, CrReviewGateContext>;

const crReviewByCaps = new Map<string, CrReviewContract>();

function crReviewForSettings(frozen: FrozenSettings | null): CrReviewContract {
  const caps: CrReviewCaps = {
    comments: frozenValue(frozen, SUBMIT_REVIEW_GATE_CAPS_COMMENTS),
    description: frozenValue(frozen, SUBMIT_REVIEW_GATE_CAPS_DESCRIPTION),
  };
  if (
    caps.comments === SUBMIT_REVIEW_GATE_CAPS.comments &&
    caps.description === SUBMIT_REVIEW_GATE_CAPS.description
  ) {
    return crReviewContract;
  }
  const key = `${String(caps.comments)}:${String(caps.description)}`;
  const known = crReviewByCaps.get(key);
  if (known !== undefined) return known;
  const schemas = crReviewSchemas(caps);
  const advertisedSchema = advertisedCrReviewSchemaFor(schemas);
  const built: CrReviewContract = {
    ...crReviewContract,
    schema: schemas.gate,
    advertisedSchema,
    buildTools: crReviewToolsFor(schemas.gate, advertisedSchema),
  };
  crReviewByCaps.set(key, built);
  return built;
}

function renderDocs(
  payload: SubmitReviewInput,
  ctx: RenderContext,
  gateCtx: CrReviewGateContext,
): AgentArtifact[] {
  return renderCrReviewDocs({
    ...(ctx.completion === undefined ? {} : { completion: ctx.completion }),
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
    adoptedAssumptions: gateCtx.adoptedAssumptions,
  });
}

// The requester never answered these; Rogo adopted the triage's assumption
// for each, and the design and the plan were built on it. The final review is
// the last step that can still see whether the code honours them. Null when
// there are none, like every brief.
function renderAdoptedAssumptionsBrief(priorOutputs: PriorOutputs): string | null {
  const adopted = adoptedAssumptionsOf(priorOutputs['design_triage']);
  if (adopted.length === 0) return null;
  return [
    `## ${ADOPTED_ASSUMPTIONS_HEADING}`,
    '',
    'The design triage asked the requester these questions and marked them non-blocking. Rogo adopted the assumption stated with each, and the design and the plan were built on it. Your final review lists them for the requester, and so does the pull request. Check the change holds to each: code that contradicts one is an issue.',
    '',
    adoptedAssumptionList(adopted),
  ].join('\n');
}

async function buildGateContext(input: GateContextInput): Promise<CrReviewGateContext> {
  const [scope, aggregate] = await Promise.all([
    scopeCompletionForReview(input, true),
    aggregateCompletionForReview(input),
  ]);
  const acceptances = input.acceptedCompletions ?? [];
  const planCompletion =
    aggregate.plan === null ? null : settledCompletion(aggregate.plan, acceptances);
  const requirementCompletion =
    aggregate.requirement === null ? null : settledCompletion(aggregate.requirement, acceptances);
  const scopeCompletion = scope === null ? null : settledCompletion(scope, acceptances);
  const verificationCompletion =
    aggregate.verification === null ? null : settledCompletion(aggregate.verification, acceptances);
  const recordedCompletion =
    aggregate.recorded === null ? null : settledCompletion(aggregate.recorded, acceptances);
  return {
    scopeCompletion,
    verificationCompletion,
    recordedCompletion,
    planCompletion,
    requirementCompletion,
    completionReasons: completionReviewReasons([
      planCompletion,
      requirementCompletion,
      scopeCompletion,
      verificationCompletion,
      recordedCompletion,
    ]),
    attestation: attestationContextFor(
      input.priorOutputs,
      input.documentProfile,
      await buildPathExistsOrNull(input.worktreePath),
    ),
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
    // For final-review.md, off the triage record (pipeline-efficiency #13).
    adoptedAssumptions: adoptedAssumptionsOf(input.priorOutputs['design_triage']),
    // The newest functional area check (15-functional-domain-gates): a final-review fix's, else
    // the last phase commit's (final-review-sends-fixes-to-developer 2.4) — so a round never
    // judges a check the fix has already superseded. Its findings are the gate's own send-back
    // reasons (1.3).
    ...(scopeCompletion === null
      ? functionalAreaFieldsOf(
          functionalAreaCheckOf(input.priorOutputs[crScopedKey(developerLevel.doer)]) ??
            functionalAreaCheckOf(input.priorOutputs['phase_committer']),
        )
      : {}),
  };
}

function toOutput(payload: SubmitReviewInput, ctx: CrReviewGateContext): StructuredOutput {
  const summary = renderCrReviewSummary(payload);
  const completion = completionPartOf(ctx);
  return writeReviewerVerdict(
    CR_REVIEW_DELIVERY,
    {
      summary: firstLine(summary),
      // The full verdict, where the review surface reads it.
      payload,
      // For the generic gate interpreter — the merge decision itself.
      decision: payload.decision,
      // The rendered rendition, not the raw field: the issues have to travel with the verdict
      // through the one string channel the gate, the event log and the review card all read, or a
      // rejection arrives as a paragraph with its list of blockers left behind in the payload.
      comments: summary,
      forWorkflow: {},
    },
    {
      identity: {},
      ...(completion === undefined ? {} : { completion }),
      attestations: {
        // The reviewer's attestation of upstream rows (Phase 7), each locator stamped with what
        // the rule checked of it (in-session-doer-validation 6.2).
        upstreamConformance: stampAttestationVerification(
          payload.upstreamConformance,
          ctx.attestation,
        ),
        // The producer claims it owed no attestation for — their documents were not delivered
        // to it (review-gate-robustness 4b) — copied into `gate.decided`.
        claimsNotDelivered: claimsNotOwed(ctx.attestation),
      },
    },
  );
}

function completionPartOf(ctx: CrReviewGateContext): CompletionPart | undefined {
  const sources = [
    ['plan', ctx.planCompletion],
    ['requirement', ctx.requirementCompletion],
    ['scope', ctx.scopeCompletion],
    ['verification', ctx.verificationCompletion],
    ['obligation', ctx.recordedCompletion],
  ] as const;
  const selected = sources.flatMap(([source, assessment]) =>
    assessment == null ? [] : [{ source, assessment }],
  );
  const assessments = selected.map((entry) => entry.assessment);
  const current = assessments.find((entry) => !entry.eligible) ?? assessments[0];
  if (current === undefined) return undefined;
  return {
    assessments,
    current: current.inputDigest,
    sourceAssessments: selected.map(({ source, assessment }) => ({
      source,
      inputDigest: assessment.inputDigest,
    })),
  };
}

// A person clicking Approve / Reject on the merge-gate ticket. The route
// already refuses a rejection with no comments, so the blocker text is always
// there to carry — and it is carried as an issue as well as prose, because
// gate rule R1 is right about a rejection needing a list and a person owes
// that list no less than an agent does. A person's text is one fact: it is
// wrapped as a one-entry list, never split — it is judged through
// `storedReviewSchema`, whose 20 000-character ceiling (settings-registry 5.2a)
// fits any ticket comment; the model's submit caps never apply to it. Its one
// issue carries the id the filler would give it (`i1`): this payload is
// committed as it is, never through `normalise`. Its files are the repository
// paths the text names (`filesNamedIn`), which bound the developer's fix
// (final-review-sends-fixes-to-developer 1.1).
function humanPayload(verdict: {
  outcome: 'approved' | 'rejected';
  comments: string | null;
}): SubmitReviewInput {
  const said = verdict.comments?.trim() ?? '';
  if (verdict.outcome === 'approved') {
    return {
      decision: 'approved',
      comments: [said === '' ? 'Approved at the merge gate.' : said],
      issues: [],
      // A person's verdict attests nothing: the review surface shows no producer list, and a
      // person owes no attestation (`submittedBy: 'person'`, design-review-convergence 7.5).
      upstreamConformance: [],
    };
  }
  const blocker = said === '' ? 'Rejected at the merge gate.' : said;
  return {
    decision: 'rejected',
    comments: [blocker],
    issues: [{ id: 'i1', severity: 'blocker', description: [blocker], files: filesNamedIn(said) }],
    upstreamConformance: [],
  };
}

// The check, and its before-PR findings as the gate's send-back reasons.
function functionalAreaFieldsOf(
  check: FunctionalAreaCheck | null,
): Pick<CrReviewGateContext, 'functionalAreaCheck' | 'sendBackReasons'> {
  const reasons = functionalAreaReasons(check);
  return { functionalAreaCheck: check, ...(reasons.length > 0 && { sendBackReasons: reasons }) };
}

// The functional area check a commit recorded; null when it recorded none or it does not parse (a
// commit from before 15).
function functionalAreaCheckOf(
  commit: Record<string, unknown> | undefined,
): FunctionalAreaCheck | null {
  const parsed = functionalAreaCheckSchema.safeParse(commit?.['functionalAreaCheck']);
  return parsed.success ? parsed.data : null;
}
