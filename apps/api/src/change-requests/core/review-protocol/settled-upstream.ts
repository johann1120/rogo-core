// Consistency across gates (verified-review-cycle 7.1, principle 1: truth is decided once). A
// later gate — the plan review — attests the obligation lists of the producers before it (the
// detailed design's), and used to re-judge every item its own gate had settled. Now it reads that
// gate's verdict record and the checkpoint the producer was approved at, and an item settled there
// is not judged again unless what it rests on changed.
//
//   settled   an obligation on an upstream producer's list (a producer with its own review gate
//             before this one) that
//               - is a `must` (a determinable rule, 4.5 — a `judgement` stays the later gate's to
//                 dispute, and its dispute is routed as an escape, 7.2);
//               - every reviewer of that gate's approving round confirmed — the round of its
//                 latest doer delivery, every verdict of it an approval — each reviewer type's
//                 latest word on it a stamped confirm (`recheck.ts` `carryCandidatesOf`: its
//                 answer's digest, its cited files' and its cited parts' digests);
//               - rests only on determinable evidence: the producer answered it `holds`, citing at
//                 least one place, each a repo file (structural) or a claim the one verifier found
//                 to hold (deterministic or by reading — its standing verdict on the producer's
//                 output);
//               - and nothing it rests on moved since: the very ticks a reviewer carries inside its
//                 own gate (`recheck.ts`), read as the upstream gate run stands
//                 (`carryCandidatesOf` with no run of its own) and compared by the carry's own
//                 comparison (`carriedConfirmsOf`) — one mechanism (design-levels-adoption 2.3): its
//                 obligation's own digest (2.4; stamped before it, the producer's list digest), its
//                 answer's digest, every cited file's content digest now (read by the caller),
//                 every cited part's digest in the producer's delivery now — the one the later
//                 gate's reviewer is shown — and the files its claims' verdicts read. A tick bound
//                 to its obligation also settles only at the level its upstream reviewer was told
//                 or below: an approval at L1 never stands in for an L3 reviewer's own judgement.
//             Reuse inside a gate and settlement by an approved upstream gate stay distinct: inside
//             a gate a reviewer carries only its own type's ticks; across gates only an approving
//             round's unanimous ticks on determinable evidence settle.
//   not owed  each settled item is carried on the reviewer's attestation context
//             (`AttestationGateContext.carried`, from the upstream review that confirmed it): the
//             missing-attestation rule owes no row for it, and the reviewer is shown it as settled
//             (`renderSettledUpstream`).
//   refused   a dispute of a settled item (`attestation_settled_upstream_dispute`,
//             `settledDisputeFindings`): its digests did not change, so its verdict stands. What
//             changed is not settled, and is judged as before.
//
// Who reads it (plan-review-on-the-shared-doer-reviewer-base 3.5): every reviewer of a level that
// builds on another — its frozen gate row names its level and that level's parent (`levelId`,
// `levelParent`): the detailed design's reviewers (the architect's gate upstream), the plan's (the
// architect's and the detailed design's) and code review (all three, from the phase's gate) — told
// its upstream by id, each upstream gate's round the one that delivered the accepted record. Not
// the architect's reviewers (a top level, nothing upstream). A run told no upstream (a legacy input)
// reads it only where its contract declares `readsUpstreamVerdicts` — the plan review, as before.
// What settles is still only what the reviewer attests: a producer whose list it is not shown is
// owed nothing, so nothing of it settles.
//
// The engine reads the history and the files (`structured-contract/settled-upstream-run.ts`);
// everything here is PURE.

import type { UpstreamConformance } from '@rogo/api-schemas';

import type {
  AttestationGateContext,
  AttestedProducer,
  CarriedConfirm,
} from '../../../governance/core/obligation-ledger/attestation-rule.js';
import {
  confirmCitations,
  producerAnswerOf,
} from '../../../governance/core/obligation-ledger/attestation-rule.js';
import { latestVerdictOf } from '../../../shared/core/domain/citation/index.js';
import { activityStepId, parsePhaseStepId, stepKey } from '../deliverables/layout.js';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../domain/workflow.js';
import type { GatePosition } from '../gate-history/gate.js';
import { buildDefaultDefinition } from '../pipeline/CodeWorkflowDefinitionService.js';
import type { AdaptedDelivery, ReviewedDelivery, ReviewProtocolAdapter } from './adapter.js';
import type { SettledUpstreamItem } from './cross-gate-types.js';
import type { GateRecord, ProtocolContractLookup } from './deliveries.js';
import { gateDeliveriesOf, protocolPositionOf, roundsOf } from './deliveries.js';
import { reviewedDeliveryOf } from './history.js';
import type { CarryCandidate } from './recheck.js';
import { carriedConfirmsOf, carryCandidatesOf, carryReadsOf } from './recheck.js';

export type { SettledUpstreamItem } from './cross-gate-types.js';

export interface SettledReaderInput {
  // The reviewer's run.
  stepKey: string;
  activityType: string;
  definition?: DefinitionSnapshot | null;
  // The run was told its upstream by id (an `upstream` input, or a legacy one converted to it).
  toldUpstream: boolean;
  // The contract's `readsUpstreamVerdicts`: the answer for a run told none.
  declared: boolean;
}

/**
 * Whether a reviewer's run reads the upstream gates' verdict record (3.5): told its upstream, when
 * the gate it reviews under is a level's whose frozen row names a parent level; told none, only
 * where its contract declares it (`readsUpstreamVerdicts`). False for a run outside a gate, at no
 * level's gate (a row frozen before the rows carried their level, the final review's), or at a top
 * level's.
 */
export function readsSettledUpstream(input: SettledReaderInput): boolean {
  if (input.toldUpstream && levelBuildsOnAnother(input)) return true;
  return input.declared;
}

// The run's gate is a level's own, and that level has a parent (its frozen row says so).
function levelBuildsOnAnother(
  input: Pick<SettledReaderInput, 'stepKey' | 'activityType' | 'definition'>,
): boolean {
  const own = protocolPositionOf(input.stepKey, input.activityType, input.definition);
  if (own?.role !== 'reviewer') return false;
  const gate = ownGateOf(own, input.definition);
  return gate?.config.levelId !== undefined && gate.config.levelParent != null;
}

// The run's own gate row, in the table its position is in (the phase template's for a phase gate);
// undefined when the definition is unavailable or holds no such gate.
function ownGateOf(
  own: GatePosition,
  definition: DefinitionSnapshot | null | undefined,
): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> | undefined {
  if (definition === null) return undefined;
  const phase = parsePhaseStepId(own.gateStepId);
  const id = phase === null ? own.gateStepId : phase.stepId;
  const recorded = phase === null ? definition?.cr : definition?.phase;
  const steps = (recorded ?? buildDefaultDefinition(phase === null ? 'cr' : 'phase')).steps;
  const gate = steps.find((step) => step.id === id);
  return gate?.kind === 'gate_cycle' ? gate : undefined;
}

// What the upstream gates hold for one later reviewer: the candidates per producer, before what
// they rest on is compared with now, and the producer delivery each is compared against.
export interface SettledCandidates {
  upstream: UpstreamGate[];
}

export interface UpstreamGate {
  producer: string;
  gateStepId: string;
  round: number;
  // The producer's delivery the approving round judged — what its parts are compared with now.
  reviewed: ReviewedDelivery;
  // One candidate per obligation every reviewer of the approving round confirmed.
  candidates: CarryCandidate[];
}

export interface SettledCandidatesInput {
  // The later reviewer's run.
  stepKey: string;
  activityType: string;
  definition?: DefinitionSnapshot | null;
  records: readonly GateRecord[];
  lookup: ProtocolContractLookup<ReviewProtocolAdapter<unknown, unknown>>;
  // The producers the reviewer attests (`AttestationGateContext.producers`).
  producers: readonly Pick<AttestedProducer, 'activityType'>[];
  // Each upstream producer's accepted delivery, by the record id the run was told
  // (plan-review-on-the-shared-doer-reviewer-base 3.2, 3.5): the approving round is the round that
  // delivered it — never merely the gate's latest. Absent: a run told none; the latest round.
  accepted?: ReadonlyMap<string, string>;
}

/**
 * The upstream gates' settled candidates for a reviewer at a later gate: for each producer it
 * attests that has its own change-request gate before this one, the approving round's unanimous,
 * stamped confirms. Empty for a reviewer outside a gate, a gate with no upstream producer, or an
 * upstream gate whose latest round did not approve.
 */
export function settledCandidatesOf(input: SettledCandidatesInput): SettledCandidates {
  const own = protocolPositionOf(input.stepKey, input.activityType, input.definition);
  if (own?.role !== 'reviewer') return { upstream: [] };
  const upstream: UpstreamGate[] = [];
  for (const { activityType: producer } of input.producers) {
    if (producer === own.producer) continue;
    const position = upstreamGateOf(producer, own, input.definition);
    if (position === null) continue;
    const gate = approvedGateOf(position, input);
    if (gate !== null) upstream.push(gate);
  }
  return { upstream };
}

/** Every file the candidates rest on, each once — what the caller reads now. */
export function settledReadsOf(settled: SettledCandidates): string[] {
  return [...new Set(settled.upstream.flatMap((gate) => carryReadsOf(gate.candidates)))];
}

/**
 * The settled items: the candidates whose obligation is a `must`, answered on determinable
 * evidence, and on which nothing moved since (`digests`: path → its digest now, null when it could
 * not be read), as `ctx` — the later reviewer's attestation context — owes them; a tick bound to
 * its obligation only where its reviewer was told `level` or above (`level`: the later reviewer's,
 * null when it was told none).
 */
export function settledUpstreamOf(
  settled: SettledCandidates,
  ctx: AttestationGateContext,
  digests: ReadonlyMap<string, string | null>,
  level: AssuranceLevel | null = null,
): SettledUpstreamItem[] {
  const producers = new Map(ctx.producers.map((producer) => [producer.activityType, producer]));
  return settled.upstream.flatMap((gate) => {
    const producer = producers.get(gate.producer);
    if (producer?.ledger == null) return [];
    const determinable = gate.candidates.filter((candidate) =>
      determinableAnswer(producer, candidate.obligationId),
    );
    return carriedConfirmsOf(
      determinable,
      ctx,
      digests,
      { reviewed: gate.reviewed },
      { level, upstream: true },
    ).map((carried) => ({
      producer: carried.producer,
      obligationId: carried.obligationId,
      gateStepId: gate.gateStepId,
      round: gate.round,
      fromRecordId: carried.fromRecordId,
    }));
  });
}

/** The settled items as the confirms a reviewer carries: owed no row (`missingRule`). */
export function settledAsCarried(items: readonly SettledUpstreamItem[]): CarriedConfirm[] {
  return items.map((item) => ({
    producer: item.producer,
    obligationId: item.obligationId,
    fromRecordId: item.fromRecordId,
    round: item.round,
  }));
}

// ── the rule ────────────────────────────────────────────────────────────────

export interface SettledDispute {
  activityType: string;
  obligationId: string;
  gateStepId: string;
  round: number;
}

export interface SettledFinding {
  rule: 'attestation_settled_upstream_dispute';
  rows: SettledDispute[];
}

/** The disputes of settled items among a reviewer's rows; `[]` to allow. A person is exempt. */
export function settledDisputeFindings(
  rows: readonly Pick<UpstreamConformance, 'activityType' | 'obligationId' | 'assessment'>[],
  settled: readonly SettledUpstreamItem[] | undefined,
  submittedBy: 'agent' | 'person',
): SettledFinding[] {
  if (submittedBy === 'person' || settled === undefined || settled.length === 0) return [];
  const byKey = new Map(settled.map((item) => [keyOf(item.producer, item.obligationId), item]));
  const disputes = rows.flatMap((row): SettledDispute[] => {
    if (row.assessment !== 'disputed' || row.obligationId === undefined) return [];
    const item = byKey.get(keyOf(row.activityType, row.obligationId));
    return item === undefined
      ? []
      : [
          {
            activityType: row.activityType,
            obligationId: row.obligationId,
            gateStepId: item.gateStepId,
            round: item.round,
          },
        ];
  });
  return disputes.length === 0
    ? []
    : [{ rule: 'attestation_settled_upstream_dispute', rows: disputes }];
}

export function renderSettledFinding(finding: SettledFinding): string {
  const list = finding.rows
    .map(
      (row) =>
        `\`${row.obligationId}\` (${row.activityType}, settled at \`${row.gateStepId}\` round ${String(row.round)})`,
    )
    .join(', ');
  return `upstreamConformance disputes ${list}. Each was settled at its own gate: every reviewer of the round that approved it confirmed it, on files and on claims the one verifier found to hold, and nothing it rests on changed since — so its verdict stands and it is not judged again here. Drop those rows and any finding that names them. A defect you see there that is about this work belongs to an obligation of this work's own list. Then re-submit.`;
}

/**
 * The settled-dispute rule on a payload, as gate findings (`{ code, reason, obligationIds }`); `[]`
 * for a contract that attests nothing, a run given no protocol context, or one with nothing
 * settled.
 */
export function settledGateFindings<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  reviewer: { attestationsOf(payload: TPayload): readonly UpstreamConformance[] } | undefined,
  payload: TPayload,
  ctx: TGateCtx,
): { code: string; reason: string; obligationIds: string[] }[] {
  if (adapter?.side !== 'reviewer' || reviewer === undefined) return [];
  const context = adapter.contextOf(ctx);
  if (context === undefined) return [];
  return settledDisputeFindings(
    reviewer.attestationsOf(payload),
    context.settledUpstream,
    context.submittedBy,
  ).map((finding) => ({
    code: finding.rule,
    reason: renderSettledFinding(finding),
    obligationIds: [...new Set(finding.rows.map((row) => row.obligationId))],
  }));
}

// ── what the reviewer is shown ──────────────────────────────────────────────

// The most settled items a brief names one by one.
const SHOWN = 80;

/** The reviewer's "settled upstream" section, or null when nothing is settled. */
export function renderSettledUpstream(items: readonly SettledUpstreamItem[]): string | null {
  if (items.length === 0) return null;
  const shown = items.slice(0, SHOWN);
  return [
    '## Settled at an earlier gate',
    '',
    'These obligations were settled where their producer was reviewed: every reviewer of the round that approved it confirmed each, on files and on claims the one verifier found to hold, and nothing they rest on changed since. They are not owed a row here and are not judged again — a dispute of one is refused. Judge everything else on the lists as usual.',
    '',
    ...shown.map(
      (item) =>
        `- \`${item.obligationId}\` (${item.producer}) — settled at \`${item.gateStepId}\`, round ${String(item.round)}`,
    ),
    ...(items.length > shown.length
      ? [`- … and ${String(items.length - shown.length)} more, settled the same way`]
      : []),
  ].join('\n');
}

// ── readers ─────────────────────────────────────────────────────────────────

// The change-request gate that reviews `producer`, before the later gate; null when there is none,
// or more than one. A later gate of the phase template (code review) sits where the change
// request's table runs its phases: every change-request gate before that row is before it.
function upstreamGateOf(
  producer: string,
  own: GatePosition,
  definition: DefinitionSnapshot | null | undefined,
): GatePosition | null {
  if (definition === null) return null;
  const steps = (definition === undefined ? buildDefaultDefinition('cr') : definition.cr).steps;
  const before = crStepIndexOf(own, steps);
  if (before === null) return null;
  const gates = steps.filter(
    (step) =>
      step.kind === 'gate_cycle' &&
      step.config.producerActivityType === producer &&
      step.stepIndex < before,
  );
  const [gate] = gates;
  if (gates.length !== 1 || gate === undefined) return null;
  return protocolPositionOf(stepKey(activityStepId(gate.id, producer), 1), producer, definition);
}

// Where the later gate sits in the change request's table: its own index at a change-request gate;
// at a phase gate, the index of the row that runs the phases (null when the table has not exactly
// one).
function crStepIndexOf(own: GatePosition, steps: readonly WorkflowStepRow[]): number | null {
  if (parsePhaseStepId(own.gateStepId) === null) return own.stepIndex;
  const phases = steps.filter(
    (step) => step.kind === 'child_workflow' && step.config.workflowKind === 'phase',
  );
  const [row] = phases;
  return phases.length === 1 && row !== undefined ? row.stepIndex : null;
}

// The upstream gate's approving round and its unanimous stamped confirms; null when its round did
// not approve, or holds no delivery of the producer. The round is the one that delivered the
// accepted record the run was told (3.5: keyed on the accepted upstream id); for a run told none,
// the gate's latest.
function approvedGateOf(
  position: GatePosition,
  input: Pick<SettledCandidatesInput, 'records' | 'lookup' | 'definition' | 'accepted'>,
): UpstreamGate | null {
  const deliveries = gateDeliveriesOf(input.records, position, input.lookup, null);
  const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
  const last = roundOfAccepted(deliveries, rounds, input.accepted?.get(position.producer));
  if (last === undefined) return null;
  const inRound = deliveries.filter((_, index) => rounds.at(index) === last);
  const doer = inRound.find((delivery) => delivery.entry.side === 'doer');
  const reviews = inRound.filter((delivery) => delivery.entry.side === 'reviewer');
  if (doer?.record.activityType !== position.producer || reviews.length === 0) return null;
  if (!reviews.every((review) => approves(review))) return null;
  const reviewed = reviewedDeliveryOf(deliveries, position);
  if (reviewed?.recordId !== doer.record.id) return null;
  const types = [...new Set(reviews.map((review) => review.record.activityType))];
  // Each reviewer type's ticks as the gate run stands — the same ticks it carries inside the gate.
  const perType = types.map((type) => carryCandidatesOf({ activityType: type, deliveries }));
  const [first, ...rest] = perType;
  if (first === undefined) return null;
  const confirmedByAll = first.filter((candidate) =>
    rest.every((others) =>
      others.some(
        (other) =>
          other.producer === candidate.producer && other.obligationId === candidate.obligationId,
      ),
    ),
  );
  return {
    producer: position.producer,
    gateStepId: position.gateStepId,
    round: last,
    reviewed,
    candidates: confirmedByAll.filter((candidate) => candidate.producer === position.producer),
  };
}

// The round of the producer's accepted delivery: the round its record was delivered in. Undefined
// when the gate holds no such delivery — nothing settles on a record it never judged. With no
// accepted id, the gate's latest round.
function roundOfAccepted(
  deliveries: readonly { record: { id: string }; entry: { side: string } }[],
  rounds: readonly number[],
  accepted: string | undefined,
): number | undefined {
  if (accepted === undefined) return rounds.at(-1);
  const at = deliveries.findIndex(
    (delivery) => delivery.entry.side === 'doer' && delivery.record.id === accepted,
  );
  return at === -1 ? undefined : rounds.at(at);
}

// A review's verdict lets the work through: the gate interpreter's `decision`.
function approves(review: AdaptedDelivery): boolean {
  const output = review.record.outputData;
  return output !== null && readReviewerVerdict(output).decision === 'approved';
}

// The producer answered it `holds` at least one place, each a file or a claim its standing verdict
// holds — and it is a `must`.
function determinableAnswer(producer: AttestedProducer, obligationId: string): boolean {
  const obligation = producer.ledger?.obligations.find((entry) => entry.id === obligationId);
  if (obligation?.level !== 'must') return false;
  const row: UpstreamConformance = {
    activityType: producer.activityType,
    documentId: obligation.documentId,
    obligationId,
    assessment: 'confirmed',
  };
  const answer = producerAnswerOf(producer, row);
  if (answer?.status !== 'holds') return false;
  const citations = confirmCitations(row, answer);
  if (citations === null || citations.length === 0) return false;
  return citations.every(
    (citation) =>
      citation.kind === 'file' ||
      (citation.producer === producer.activityType &&
        latestVerdictOf(producer.claimVerdicts ?? [], citation.claimId)?.verdict === 'holds'),
  );
}

function keyOf(producer: string, obligationId: string): string {
  return `${producer}/${obligationId}`;
}
