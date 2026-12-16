import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `plan_review@1` contract — the coverage gate on the plan (req §13).
//
// Its gate context is assembled entirely from what upstream already computed:
// the planning triage's `uncoveredRequirementIds` and its phase ids. Nothing
// here re-derives coverage, because the whole point is that one computation
// is enforced rather than two computations disagreeing.

import {
  agentSubmitPlanReviewSchema,
  planReviewDecision,
  storedPlanReviewSchema,
} from '@rogo/api-schemas';
import type { AgentArtifact } from '../../../../agent-execution/core/domain/agent.js';
import {
  attestationContextFor,
  claimsNotOwed,
  stampAttestationVerification,
} from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import { cannedAttestations } from '../../../../governance/core/obligation-ledger/canned.js';
import { ledgerContextOf } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { getDecisionMemory } from '../../../../governance/core/ports/DecisionMemory.port.js';
import { deliveryContract } from '../../doer-reviewer/contract.js';
import { writeReviewerVerdict } from '../../doer-reviewer/delivery.js';
import { withProducerChecks } from '../../doer-reviewer/recorded-checks.js';
import { toldAssuranceLevel } from '../../domain/assurance-level.js';
import { checkOf } from '../../levels/checks.js';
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
  hoistedIds,
  priorField,
  priorPayload,
  READ_ONLY_DISALLOWED_TOOLS,
  requirementUniverse,
  toolWireName,
  withAttestedDocumentIds,
} from '../../structured-contract/index.js';
import { buildPathExistsOrNull } from '../../structured-contract/worktree-snapshot.js';
import { plannerLevel } from '../release-plan/level.js';
import type { PlanReviewGateContext } from './gate.js';
import { planReviewGateFindings, planReviewGateReason } from './gate.js';
import { planReviewAsks, planReviewHistoryDigest } from './history.js';
import { disputePlanReviewPayload, nullPlanReviewPayload } from './null-payload.js';
import { renderPlanReviewDocs } from './renderers.js';
import { planReviewProtocol } from './review-protocol.js';
import { planReviewCommentAnchor, type SubmitPlanReviewInput } from './schema.js';
import {
  buildPlanReviewTools,
  PLAN_REVIEW_CONTRACT_ID,
  PLAN_REVIEW_SERVER,
  SUBMIT_PLAN_REVIEW,
} from './tools.js';

const SUBMIT_WIRE = toolWireName(PLAN_REVIEW_SERVER, SUBMIT_PLAN_REVIEW);

export const planReviewContract: StructuredContract<SubmitPlanReviewInput, PlanReviewGateContext> =
  {
    recordedCompletion: {
      revision: plannerLevel.completion?.revision ?? 'unavailable',
      levelId: plannerLevel.id,
      checks: LEVEL_REGISTRY.checksOf(plannerLevel.id),
    },
    id: PLAN_REVIEW_CONTRACT_ID,
    activityType: 'plan_review_l1',
    alsoServes: ['plan_review_l2', 'plan_review_l3'],
    // Attests its producers' obligation lists (`upstreamConformance`, per obligation —
    // design-review-convergence 7.4), and is held to a verdict that agrees with its disputes
    // (7.5). No conditional verdict: a disputed `explain` sends the plan back.
    attestsObligations: {
      attestationsOf: (payload) => payload.upstreamConformance,
      // Its comments as the review protocol reads them: a `must_fix` blocks; the producer,
      // toHold and phase or step anchor are what a send-back's disputes are joined to
      // (obligation-list-review 1.2).
      findingsOf: (payload) => planReviewProtocol.findingsOf(payload),
      verdictOf: (payload) => payload.verdict,
      verdictPolicy: {
        approving: ['approve'],
        sendBack: ['revise'],
        exempt: ['defer', 'hold', 'kill'],
      },
      contextOf: ledgerContextOf,
    },
    // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
    // threads' messages; the submit gate appends the protocol rule by it.
    reviewProtocol: planReviewProtocol,
    // The design gates' settled items are not judged again here (verified-review-cycle 7.1) — on a
    // run told no upstream too (a legacy input); one told it reads them by its level, as every
    // reviewer whose level builds on another does (plan-review-on-the-shared-doer-reviewer-base 3.5).
    readsUpstreamVerdicts: true,
    serverName: PLAN_REVIEW_SERVER,
    submitTool: SUBMIT_PLAN_REVIEW,
    // What an agent submits: no question, a suggestion only out of scope (obligation-list-review
    // 1.2). A stored verdict, a person's committed one and the Null host's read through
    // `storedSchema`, which keeps every kind and upgrades string comments to lists.
    schema: agentSubmitPlanReviewSchema,
    storedSchema: storedPlanReviewSchema,
    buildTools: buildPlanReviewTools,
    buildGateContext,
    // An attestation naming its obligation and not its document gets the document (7.4).
    normalise: (raw) => withAttestedDocumentIds(raw),
    gate: planReviewGateReason,
    gateFindings: planReviewGateFindings,
    render: renderDocs,
    historyDigest: planReviewHistoryDigest,
    reviewAsks: planReviewAsks,
    // Who reviews this plan this round, and what each one owns (design-review-convergence 8.6):
    // nothing for one reviewer alone, the roster for a panel seat.
    // Then what the plan's own submit checks recorded for its reviewer (design-levels-adoption 1.2),
    // its producer the level's doer (`levels/levels.ts`): per check the level declares, what it did
    // not find clear, or "not checked" where the plan saved no result for it (plan-review-on-the-
    // shared-doer-reviewer-base 4.1); nothing when every saved check found nothing.
    promptBrief: (priorOutputs, run) => {
      const level = LEVEL_REGISTRY.levelOfReviewer(run.activityType);
      return withProducerChecks(
        [renderReviewRoster(run, 'This plan')],
        priorOutputs[level?.doer ?? ''],
        level === undefined ? [] : LEVEL_REGISTRY.checksOf(level.id),
      );
    },
    // `dispute`: cycle 1 sends the plan back on one owed `must` (obligation-list-review 2.3).
    scenarios: ['minimal', 'full', 'dispute'],
    nullPayload: (scenario: ContractScenario, ctx) => {
      const approved: SubmitPlanReviewInput = {
        ...nullPlanReviewPayload(scenario),
        upstreamConformance: cannedAttestations(ledgerContextOf(ctx)),
        // From round 2 on, a row closing each finding it sent back (verified-review-cycle 5.5).
        ...cannedClosedRowsOf(ctx.reviewProtocol),
      };
      return scenario === 'dispute' ? disputePlanReviewPayload(approved, ctx) : approved;
    },
    toOutput,
    allowedTools: [SUBMIT_WIRE, 'Read', 'Grep', 'Glob'],
    disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
    // Run tools this step mounts (model-step-tools 1.1); `answer_ready_check` answers its
    // ready-for-review turn without a whole resubmit (3.4); git and the change's own reads (Phase 4).
    stepTools: [
      'check_submission',
      'answer_ready_check',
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
      // The valid targets of a blocking finding (model-step-tools 9.3).
      'parts',
    ],
  };

async function buildGateContext(input: GateContextInput): Promise<PlanReviewGateContext> {
  const pathExists = await buildPathExistsOrNull(input.worktreePath);
  // Phase ids come from the PLAN, not the triage. Where the planner declared
  // a deviation the two id sets differ, and a comment must anchor to a phase
  // that exists in the thing under review.
  const plan = priorPayload<{ phases?: { id: string; steps?: { id: string }[] }[] }>(
    input.priorOutputs,
    'release_planner',
  );

  return {
    // The gate-cycle step seeds `cycle` on every validator run it makes.
    // Absent only for a step outside a gate — that is its first cycle.
    cycle: readCycle(input.stepParameters),
    // Computed upstream. Read, never recomputed: the planner's hoist (08), else — a plan from
    // before the planner sliced — the planning triage's.
    uncoveredRequirementIds: hoistedIds(
      priorField(input.priorOutputs, 'release_planner', 'uncoveredRequirementIds') ??
        priorField(input.priorOutputs, 'planning_triage', 'uncoveredRequirementIds'),
    ),
    requirementIds: requirementUniverse(input.priorOutputs),
    // Told by the gate, never inferred from the activity type (P7-D3).
    assuranceLevel: toldAssuranceLevel(input.stepParameters),
    phaseIds: (plan.phases ?? []).map((phase) => phase.id),
    stepIds: (plan.phases ?? []).flatMap((phase) =>
      (phase.steps ?? []).map((step) => `${phase.id}.${step.id}`),
    ),
    // The reviewer's own rows, if it files any — stamped, no longer owed (the obligation ledger,
    // design-review-convergence 7.2). pathExists is the TRI-STATE snapshot predicate.
    documents: {
      profile: input.documentProfile ?? null,
      pathExists,
      acceptedDecisionIds: await getDecisionMemory().allIds(input),
    },
    // The producer rows shown under the prior outputs, for attestation
    // (audit-pipeline Phase 7).
    attestation: attestationContextFor(input.priorOutputs, input.documentProfile, pathExists),
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
  };
}

function readCycle(stepParameters: Readonly<Record<string, unknown>>): number {
  const told = stepParameters['cycle'];
  return typeof told === 'number' && Number.isInteger(told) && told >= 1 ? told : 1;
}

function renderDocs(payload: SubmitPlanReviewInput, ctx: RenderContext): AgentArtifact[] {
  return renderPlanReviewDocs({
    ...(ctx.completion === undefined ? {} : { completion: ctx.completion }),
    crNumber: ctx.crNumber,
    crSlug: ctx.crSlug,
    crTitle: ctx.crTitle,
    payload,
  });
}

// Its verdict, as its record's one writer validates it (plan-review-on-the-shared-doer-reviewer-base
// 2.6): the stored plan review; no extension of its own (`PLAN_REVIEW_VERDICT`).
const PLAN_REVIEW_DELIVERY = deliveryContract({
  contractId: PLAN_REVIEW_CONTRACT_ID,
  side: 'reviewer',
  levelId: plannerLevel.id,
  payloadSchema: storedPlanReviewSchema,
});

function toOutput(payload: SubmitPlanReviewInput, ctx: PlanReviewGateContext): StructuredOutput {
  const comments = [
    ...payload.acceptedOutOfScope.map((e) => `[out of scope] ${e.id}: ${e.reason}`),
    ...payload.comments.map(
      (c) => `[${planReviewCommentAnchor(c) ?? 'plan'}] ${c.kind}: ${c.comment.join(' ')}`,
    ),
  ].join('\n');
  return writeReviewerVerdict(
    PLAN_REVIEW_DELIVERY,
    {
      summary: planSummary(payload),
      payload,
      // What the generic gate interpreter reads, and nothing else.
      decision: planReviewDecision(payload.verdict),
      comments,
      forWorkflow: {},
    },
    {
      identity: {},
      // Claimed + checked, per delivered document (audit-pipeline Phase 2).
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        ctx.documents,
      ),
      attestations: {
        // The reviewer's attestation of the producer's rows (Phase 7), each locator stamped with
        // what the rule checked of it (in-session-doer-validation 6.2).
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

// One line per verdict, spelled out: the four non-approvals mean four
// different things to whoever reads the CR history, and collapsing them to
// "revision requested" would lose exactly the distinction the levels added.
function planSummary(payload: SubmitPlanReviewInput): string {
  const count = String(payload.comments.length);
  switch (payload.verdict) {
    case 'approve': {
      return 'Plan approved';
    }
    case 'revise': {
      return `Plan revision requested — ${count} comment(s)`;
    }
    case 'defer': {
      return `Plan deferred — sound, but not yet (${count} comment(s))`;
    }
    case 'hold': {
      return `Plan held — cannot be judged yet (${count} comment(s))`;
    }
    case 'kill': {
      return `Plan killed — this should not be built (${count} comment(s))`;
    }
  }
}
