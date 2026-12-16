import { LEVEL_REGISTRY } from '../../levels/registry.js';
// The `design_review@1` contract — the headless reviewer.
//
// Its whole reason for existing as a contract is that a person and an agent
// must produce the SAME record (machinery §5.2). `toOutput` therefore writes
// `decision` and `comments` at the top level, because that is the only shape
// the generic gate interpreter reads — while the full structured verdict is
// the record's `payload` (plan-review-on-the-shared-doer-reviewer-base 2.6: no
// `structuredVerdict` copy beside it), where the review surface, the planning
// gate and anyone asking "what did we actually agree to" find it.

import {
  renderVerdictSummary,
  type storedDesignReviewVerdictSchema,
  storedDetailedDesignReviewVerdictSchema,
  verdictDecision,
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
import { type DeliveryContract, deliveryContract } from '../../doer-reviewer/contract.js';
import { writeReviewerVerdict } from '../../doer-reviewer/delivery.js';
import { toldAssuranceLevel } from '../../domain/assurance-level.js';
import { checkOf } from '../../levels/checks.js';
import { cannedClosedRowsOf } from '../../review-protocol/closed-rows.js';
import type {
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
import { buildPathExistsOrNull } from '../../structured-contract/worktree-snapshot.js';
import { detailedDesignLevel } from '../detailed-design/level.js';
import { architectLevel } from '../solution-design/level.js';
import type { DesignReviewGateContext } from './gate.js';
import { designReviewGateFindings, designReviewGateReason } from './gate.js';
import { designReviewAsks, designReviewHistoryDigest } from './history.js';
import { normaliseDesignReviewVerdict } from './normalise.js';
import { disputeDesignReviewPayload, nullDesignReviewPayload } from './null-payload.js';
import type { DesignReviewDocument } from './renderers.js';
import { DESIGN_REVIEW_DOCUMENT, renderDesignReviewDocs } from './renderers.js';
import { designReviewProtocol } from './review-protocol.js';
import { renderDesignReviewBrief } from './roster.js';
import type { DesignReviewVerdict } from './schema.js';
import { advertisedDesignReviewSchema, stampRevision } from './server-filled.js';
import { designReviewTargets } from './targets.js';
import type { DesignReviewToolNames } from './tools.js';
import {
  DESIGN_REVIEW_TOOLS,
  DETAILED_DESIGN_REVIEW_TOOLS,
  designReviewToolsFor,
} from './tools.js';

// One review family (_plans/mvp-rework/07-design-split.md): the design it reviews (`producer`, the
// prior output its targets and revisions are read from), the activity types that run it, its
// tool, and the document its verdict renders. The architect's high-level design and the detailed
// design are reviewed by the same contract shape, one family each.
export interface DesignReviewFamily {
  tools: DesignReviewToolNames;
  // The level reviewers, L1 first.
  types: readonly [string, ...string[]];
  producer: string;
  document: DesignReviewDocument;
  // Prepended to every condition id an agent's verdict carries, so this family's conditions are
  // told apart from another's where a reader unions them (the planner, 08). Absent: as written.
  conditionIdPrefix?: string;
  // What a stored verdict of this family is read with — its submit schema is the tool's
  // (`tools.schema`).
  storedSchema:
    | typeof storedDesignReviewVerdictSchema
    | typeof storedDetailedDesignReviewVerdictSchema;
  // Its reviewers may challenge a claim the producer states (verified-review-cycle 3.5): the
  // producer states claims, and the verdict takes `claimChallenges`. Absent: they may not.
  challengesClaims?: true;
  // The level whose doer it reviews (`LevelDefinition.id`), stamped in its record's identity.
  levelId: string;
}

export const DESIGN_REVIEW_FAMILY: DesignReviewFamily = {
  tools: DESIGN_REVIEW_TOOLS,
  types: ['design_review_l1', 'design_review_l2', 'design_review_l3'],
  producer: 'solution_architect',
  document: DESIGN_REVIEW_DOCUMENT,
  // The high-level design states claims (verified-review-cycle 11.1): its reviewers may challenge
  // one, as the detail's do (3.5), and a stored verdict reads with its challenges.
  storedSchema: storedDetailedDesignReviewVerdictSchema,
  challengesClaims: true,
  levelId: architectLevel.id,
};

export const DETAILED_DESIGN_REVIEW_FAMILY: DesignReviewFamily = {
  tools: DETAILED_DESIGN_REVIEW_TOOLS,
  types: ['detailed_design_review_l1', 'detailed_design_review_l2', 'detailed_design_review_l3'],
  producer: 'detailed_design',
  document: { file: 'detailed-review.md', title: 'Detailed design review' },
  conditionIdPrefix: 'dd-',
  storedSchema: storedDetailedDesignReviewVerdictSchema,
  challengesClaims: true,
  levelId: detailedDesignLevel.id,
};

export function designReviewContractFor(
  family: DesignReviewFamily,
): StructuredContract<DesignReviewVerdict, DesignReviewGateContext> {
  const [activityType, ...alsoServes] = family.types;
  const { contractId, serverName, submitTool } = family.tools;
  // Its verdict, as its record's one writer validates it (plan-review-on-the-shared-doer-reviewer-
  // base 2.6): the family's stored verdict, the design reviews' extension (`DESIGN_REVIEW_VERDICT`).
  const delivery = deliveryContract({
    contractId,
    side: 'reviewer',
    payloadSchema: family.storedSchema,
    levelId: family.levelId,
  });
  return {
    ...designReviewContractBody,
    recordedCompletion: {
      revision: LEVEL_REGISTRY.level(family.levelId).completion?.revision ?? 'unavailable',
      levelId: family.levelId,
      checks: LEVEL_REGISTRY.checksOf(family.levelId),
    },
    ...(family.challengesClaims === true && {
      attestsObligations: {
        ...designReviewContractBody.attestsObligations,
        claimChallengesOf: (payload: DesignReviewVerdict) => payload.claimChallenges ?? [],
      },
    }),
    schema: family.tools.schema,
    // The verdict less what Rogo stamps (2.1): the reviewer never echoes its revision back.
    advertisedSchema: advertisedDesignReviewSchema(family.tools.schema),
    storedSchema: family.storedSchema,
    id: contractId,
    activityType,
    alsoServes,
    serverName,
    submitTool,
    buildTools: designReviewToolsFor(family.tools),
    buildGateContext: (input) => buildGateContext(input, family.producer),
    normalise: (raw, ctx) =>
      prefixConditionIds(
        normaliseDesignReviewVerdict(withAttestedDocumentIds(stampRevision(raw, ctx)), ctx),
        family.conditionIdPrefix,
      ),
    promptBrief: (priorOutputs, run) => renderDesignReviewBrief(priorOutputs, run, family.producer),
    render: (payload, ctx) => renderDocs(payload, ctx, family.document),
    toOutput: (payload, ctx) => toOutput(payload, ctx, delivery),
    allowedTools: [toolWireName(serverName, submitTool), 'Read', 'Grep', 'Glob'],
  };
}

// What every family shares; `designReviewContractFor` fills in the rest.
const designReviewContractBody: Omit<
  StructuredContract<DesignReviewVerdict, DesignReviewGateContext>,
  | 'id'
  | 'activityType'
  | 'alsoServes'
  | 'serverName'
  | 'submitTool'
  | 'buildTools'
  | 'buildGateContext'
  | 'normalise'
  | 'promptBrief'
  | 'render'
  | 'toOutput'
  | 'allowedTools'
  | 'schema'
  | 'storedSchema'
> & {
  attestsObligations: NonNullable<
    StructuredContract<DesignReviewVerdict, DesignReviewGateContext>['attestsObligations']
  >;
} = {
  // Attests its producers' obligation lists (`upstreamConformance`, per obligation —
  // design-review-convergence 7.4), and is held to a verdict that agrees with its disputes (7.5).
  attestsObligations: {
    attestationsOf: (payload) => payload.upstreamConformance,
    // Its comments as the review protocol reads them: a `must_fix` blocks; the producer, toHold
    // and section anchor are what a send-back's disputes are joined to (obligation-list-review
    // 1.2).
    findingsOf: (payload) => designReviewProtocol.findingsOf(payload),
    verdictOf: (payload) => payload.verdict,
    verdictPolicy: {
      approving: ['approve'],
      conditional: 'approve_with_conditions',
      sendBack: ['revise'],
    },
    conditionsOf: (payload) =>
      payload.conditions.map((condition) => ({
        id: condition.id,
        ...(condition.obligationId !== undefined && { obligationId: condition.obligationId }),
      })),
    contextOf: ledgerContextOf,
  },
  // The review protocol (design-review-convergence 8.2, 8.3): how this payload carries its
  // threads' messages; the submit gate appends the protocol rule by it.
  reviewProtocol: designReviewProtocol,
  // What an agent submits — the family's tool schema: no question, a suggestion only out of scope
  // (obligation-list-review 1.2). A stored verdict, a person's committed one and the Null host's
  // read through the family's `storedSchema`, which keeps every kind and upgrades string
  // comments/answers to lists.
  // An anchor spelled with its file's `.md`, a bare heading, `PR1` for
  // `tq-PR1` — repaired to what the gate reads (#1a, #1f); an answer to a
  // question Rogo already answered, dropped (#13). A comment's kind is never
  // repaired (obligation-list-review 1.2).
  // An attestation naming its obligation and not its document gets the document (7.4).
  // Who reviews this round and what each owns (design-review-convergence
  // 6.1), then the anchors, the must-answer questions and the assumptions Rogo
  // adopted, listed in the reviewer's message.
  gate: designReviewGateReason,
  gateFindings: designReviewGateFindings,
  historyDigest: designReviewHistoryDigest,
  reviewAsks: designReviewAsks,
  // `dispute`: revision 1 sends the design back on one owed `must` (obligation-list-review 2.3).
  scenarios: ['minimal', 'full', 'dispute'],
  nullPayload: (scenario, ctx) => {
    const approved: DesignReviewVerdict = {
      ...nullDesignReviewPayload(scenario, ctx),
      upstreamConformance: cannedAttestations(ledgerContextOf(ctx)),
      // From round 2 on, a row closing each finding it sent back (verified-review-cycle 5.5).
      ...cannedClosedRowsOf(ctx.reviewProtocol),
    };
    return scenario === 'dispute' ? disputeDesignReviewPayload(approved, ctx) : approved;
  },
  // A reviewer reads. It never edits the thing it is judging.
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
    'decisions',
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

export const designReviewContract = designReviewContractFor(DESIGN_REVIEW_FAMILY);
export const detailedDesignReviewContract = designReviewContractFor(DETAILED_DESIGN_REVIEW_FAMILY);

// An agent's condition ids with the family's prefix, once.
function prefixConditionIds(
  raw: Record<string, unknown>,
  prefix: string | undefined,
): Record<string, unknown> {
  const conditions = raw['conditions'];
  if (prefix === undefined || !Array.isArray(conditions)) return raw;
  return {
    ...raw,
    conditions: conditions.map((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry;
      const condition = entry as Record<string, unknown>;
      const id = condition['id'];
      return typeof id === 'string' && !id.startsWith(prefix)
        ? { ...condition, id: `${prefix}${id}` }
        : condition;
    }),
  };
}

async function buildGateContext(
  input: GateContextInput,
  producer: string,
): Promise<DesignReviewGateContext> {
  const pathExists = await buildPathExistsOrNull(input.worktreePath);
  // The same derivation the reviewer's prompt lists (`promptBrief`), so the
  // ids it was told and the ids it is judged against are one list.
  const targets = designReviewTargets(input.priorOutputs, producer);
  return {
    // The producer cycle the reviewer was shown. The workflow tells us; a
    // reviewer that guessed its own revision could approve one design and
    // stamp the verdict on another.
    revisionId: readRevision(input.stepParameters),
    // Told by the gate, never inferred from the activity type (P7-D3). The
    // "yes, if" rule it once switched on at L2+ is retired (8.3: `toHold`).
    assuranceLevel: toldAssuranceLevel(input.stepParameters),
    // ONE id scheme for sections and questions: the review surface's
    // (`core/design-review`). A human's verdict posts the ids the surface
    // showed; a headless reviewer is told the same ids; the gate checks both
    // against the same list. Before Phase 12 the gate derived its own
    // (`design/design.md#Heading`, `q1`) and never ran on a human verdict —
    // the first time it did, every surface-posted id was "unknown".
    knownSections: targets.sections.map((section) => section.id),
    // The must-answer set an approval may not walk past (req §21) — exactly
    // the questions the surface puts in front of the reviewer.
    mustAnswerQuestionIds: targets.mustAnswer.map((question) => question.id),
    // The requester questions Rogo answered with the triage's assumption
    // (#13): listed in the prompt as answered, never asked of the review.
    adoptedQuestionIds: targets.adopted.map((entry) => entry.questionId),
    // The reviewer's own rows, if it files any — stamped, no longer owed (the obligation ledger,
    // design-review-convergence 7.2). pathExists is the TRI-STATE snapshot predicate.
    documents: {
      profile: input.documentProfile ?? null,
      pathExists,
      acceptedDecisionIds: await getDecisionMemory().allIds(input),
    },
    // The producers' stamped lists (and, for a record from before the ledger, their rows) shown
    // under the prior outputs, for attestation (audit-pipeline Phase 7; 7.4).
    attestation: attestationContextFor(input.priorOutputs, input.documentProfile, pathExists),
    ...(input.submittedBy !== undefined && { submittedBy: input.submittedBy }),
    ...(input.reviewProtocol !== undefined && { reviewProtocol: input.reviewProtocol }),
  };
}

// The gate's cycle IS the revision under review (Phase 12): the gate-cycle
// step seeds `cycle` on every validator and producer run it makes. Absent
// only for a step that runs outside a gate (a lone review) — that is its
// first and only revision.
function readRevision(stepParameters: Readonly<Record<string, unknown>>): number {
  const told = stepParameters['cycle'];
  return typeof told === 'number' && Number.isInteger(told) && told >= 1 ? told : 1;
}

function renderDocs(
  payload: DesignReviewVerdict,
  ctx: RenderContext,
  document: DesignReviewDocument,
): AgentArtifact[] {
  return renderDesignReviewDocs(
    {
      ...(ctx.completion === undefined ? {} : { completion: ctx.completion }),
      crNumber: ctx.crNumber,
      crSlug: ctx.crSlug,
      crTitle: ctx.crTitle,
      payload,
    },
    document,
  );
}

function toOutput(
  payload: DesignReviewVerdict,
  ctx: DesignReviewGateContext,
  delivery: DeliveryContract<DesignReviewVerdict, 'reviewer'>,
): StructuredOutput {
  const summary = renderVerdictSummary(payload);
  return writeReviewerVerdict(
    delivery,
    {
      summary: firstLine(summary),
      // The full verdict, where the review surface and the planning gate read it.
      payload,
      // For the generic gate interpreter — `inferVerdict` and `reviewDecisionOf` read exactly
      // these two and nothing else.
      decision: verdictDecision(payload.verdict),
      comments: summary,
      forWorkflow: {},
    },
    {
      identity: {},
      // What was claimed about the delivered documents, with what the rule actually checked
      // (audit-pipeline Phase 2) — copied into `gate.decided`.
      documentConformance: checkOf('obligation-ledger').stampAnswers(
        payload.documentConformance,
        ctx.documents,
      ),
      attestations: {
        // The reviewer's attestation of the producer's rows (Phase 7) — the ledger's fourth
        // column, copied into `gate.decided` too — each locator stamped with what the rule
        // checked of it (in-session-doer-validation 6.2).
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
