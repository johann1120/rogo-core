// Escaped findings (verified-review-cycle 5.7, principle 3: "checkpoint N is judged once"). From
// round 2 on, a reviewer reviews what changed since the delivery its last verdict judged. A NEW
// blocking finding on a part that did not change since then — nor did the code it cites — is a
// defect that round missed: it escaped. It is refused as blocking here, and kept as an escape
// (`escaped: true`, `@rogo/api-schemas` `findingEscapeShape`): it blocks nothing at this gate, is
// recorded on the reviewer's output with its target and `toHold` (`escapedFindings`, the reviewer
// failed entry shape), and is routed to a design correction once the design gates are through
// (7.2, `design-correction.ts`). Never dropped.
//
//   the basis     `escapeBasisOf`: the reviewer's last verdict's judged delivery (checkpoint N)
//                 and the gate's latest (N+1), compared part by part (`checkpoint.ts`). A part is
//                 unchanged when its digest is the same in both and no claim verdict it is read by
//                 moved (`ClaimVerdict.reads`, the verifier's digest of every file it read — the
//                 same "cited code changed" the checkpoint brief opens a part for). Nothing escapes
//                 where that cannot be told: round 1, a reviewer new to the gate, no delivery since
//                 its last verdict, two deliveries of different contracts, and a doer that writes the
//                 worktree (its delivered tree, `deliveredTree`: its cited code is the work itself —
//                 the developer's).
//   new           a finding whose concern (`concern-key.ts`: producer, obligation, target) is a row
//                 this reviewer owes (`owedRows`, 5.5) is a repeat, not an escape: it reached the
//                 doer, which left the part as it was — it keeps its blocking force. So is one on an
//                 obligation this reviewer disputed or a part its blocking finding targeted in any
//                 earlier round at the gate (`EscapeBasis.raised`; a thread-era record's findings
//                 name no obligation, only their part).
//   refused       `blocking_finding_escaped`: a blocking finding targets an unchanged part and is
//                 new. The reviewer keeps it with `escaped: true` and drops its dispute: the
//                 obligation stands at this gate as the earlier round judged it.
//                 `escaped_finding_not_escaped`: `escaped: true` on a finding that is no escape (its
//                 part changed, or nothing can escape here) — it is an ordinary finding.
//                 `escaped_finding_incomplete`: an escape that names no obligation or no `toHold`.
//
// Binding only where the reviewer's gate routes its escapes (`recordsEscapes`: the design reviews;
// never the plan or code review, whose schemas take no `escaped` and whose escapes no correction
// would take) and its findings bind to parts (`finding-target.ts` `boundDeliveryOf`). A person is
// exempt (`submittedBy: 'person'`). Registered beside the protocol's rule in `judgeGate`
// (`structured-contract/obligations.ts`).
//
// PURE.

import { DESIGN_REVIEW_VERDICT, failedEntrySchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { DesignReviewerVerdict } from '../doer-reviewer/contract.js';
import { readDelivery, readDoerDelivery, readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { AdaptedDelivery, ReviewedDelivery, ReviewProtocolAdapter } from './adapter.js';
import type { Checkpoint } from './checkpoint.js';
import { checkpointDiff, checkpointOf, claimPartOf } from './checkpoint.js';
import { lastVerdictViewOf } from './closed-rows.js';
import { concernKey } from './concern-key.js';
import type { EscapeBasis } from './cross-gate-types.js';
import type { ProtocolFinding, ReviewerRef } from './deliveries.js';
import { roundsOf } from './deliveries.js';
import type { FailedEntry } from './failed-list.js';
import { findingOrigin, validFindingOrigin } from './finding-projection.js';
import { boundDeliveryOf, findingTargetOf } from './finding-target.js';

// The output key a reviewer's recorded escapes are stamped under (`obligations.ts` `outputOf`).
export const ESCAPED_FINDINGS_KEY = 'escapedFindings';

export type { EscapeBasis } from './cross-gate-types.js';

/**
 * The escape basis of a reviewer's run in `round`: the parts of the gate's latest doer delivery
 * unchanged since the one its last verdict judged. Null where nothing can escape (see the header).
 */
export function escapeBasisOf(
  deliveries: readonly AdaptedDelivery[],
  run: ReviewerRef,
  round: number,
): EscapeBasis | null {
  if (round < 2) return null;
  const view = lastVerdictViewOf(deliveries, run, round);
  const judged = view?.judged ?? null;
  const latest = view?.since.at(-1);
  if (judged === null || latest === undefined) return null;
  const prev = judged.delivery;
  const next = latest.delivery;
  if (!comparable(prev, next)) return null;
  const before = checkpointOf(prev, { round: judged.round });
  const after = checkpointOf(next, { round: latest.round, previous: before });
  const diff = checkpointDiff(before, after);
  const moved = movedClaimParts(before, after);
  return {
    judged: { recordId: prev.record.id, round: judged.round },
    reviewedRecordId: next.record.id,
    unchanged: diff.unchanged.filter((part) => !moved.has(part)),
    raised:
      readReviewerVerdict(view?.last.delivery.record.outputData ?? {}).run.findingProtocol === 2
        ? []
        : raisedBefore(deliveries, run, round),
  };
}

// What this reviewer raised at the gate in the rounds before `round` (`EscapeBasis.raised`).
function raisedBefore(
  deliveries: readonly AdaptedDelivery[],
  run: ReviewerRef,
  round: number,
): string[] {
  const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
  const raised = new Set<string>();
  let judged: ReviewedDelivery | null = null;
  for (const [index, delivery] of deliveries.entries()) {
    const { entry } = delivery;
    if (entry.side === 'doer') judged = reviewedOf(delivery);
    else if (entry.author.activityType === run.activityType && (rounds.at(index) ?? 1) < round)
      for (const key of raisedBy(entry, judged)) raised.add(key);
  }
  return [...raised];
}

// One earlier verdict's keys: the obligations it disputed or named in a blocking finding, and the
// parts its blocking findings targeted on the delivery it judged.
function raisedBy(
  entry: Extract<AdaptedDelivery['entry'], { side: 'reviewer' }>,
  judged: ReviewedDelivery | null,
): string[] {
  const disputed = entry.attestations
    .filter((row) => row.assessment === 'disputed')
    .map((row) => obligationKeyOf(row.activityType, row.obligationId));
  const blocking = entry.findings.filter((finding) => finding.blocking);
  const named = blocking.flatMap((finding) =>
    finding.obligationId === undefined
      ? []
      : [obligationKeyOf(finding.activityType ?? judged?.activityType ?? '', finding.obligationId)],
  );
  const parts =
    judged === null
      ? []
      : blocking.flatMap((finding) => {
          const part = targetPartOf(finding, judged);
          return part === null ? [] : [partKeyOf(part)];
        });
  return [...disputed, ...named, ...parts];
}

function reviewedOf(delivery: AdaptedDelivery): ReviewedDelivery | null {
  const adapter = delivery.contract.reviewProtocol;
  return adapter.side === 'doer'
    ? {
        recordId: delivery.record.id,
        activityType: delivery.record.activityType,
        payload: delivery.payload,
        adapter,
      }
    : null;
}

function obligationKeyOf(producer: string, obligationId: string): string {
  return `obligation ${producer} ${obligationId}`;
}

function partKeyOf(part: string): string {
  return `part ${part}`;
}

// Two doer deliveries that compare part by part, of a doer that does not write the worktree.
function comparable(prev: AdaptedDelivery, next: AdaptedDelivery): boolean {
  if (prev.contract.reviewProtocol.side !== 'doer' || next.contract.reviewProtocol.side !== 'doer')
    return false;
  if (prev.record.activityType !== next.record.activityType) return false;
  if (contractIdOf(prev) !== contractIdOf(next)) return false;
  return !writesWorktree(prev) && !writesWorktree(next);
}

function contractIdOf(delivery: AdaptedDelivery): string | null {
  const output = delivery.record.outputData;
  return output === null ? null : readDelivery(output).contractId;
}

function writesWorktree(delivery: AdaptedDelivery): boolean {
  const output = delivery.record.outputData;
  const tree = output === null ? null : readDoerDelivery(output).delivered.deliveredTree;
  return tree !== null && tree !== '';
}

// A verdict's reads, path and digest, in path order — what two verdicts' reads are compared by.
function readsKey(list: readonly { path: string; digest: string | null }[]): string {
  return JSON.stringify(
    list
      .map((read) => [read.path, read.digest] as const)
      .toSorted((a, b) => a[0].localeCompare(b[0])),
  );
}

// The claim parts whose verdict read a file whose digest moved, or read another set of files.
function movedClaimParts(before: Checkpoint, after: Checkpoint): Set<string> {
  const earlier = new Map(before.claimVerdicts.map((verdict) => [verdict.claimId, verdict]));
  const moved = new Set<string>();
  for (const verdict of after.claimVerdicts) {
    const prev = earlier.get(verdict.claimId);
    if (prev === undefined || readsKey(prev.reads) !== readsKey(verdict.reads)) {
      moved.add(claimPartOf(verdict.claimId));
    }
  }
  return moved;
}

// ── the rule ────────────────────────────────────────────────────────────────

export interface EscapedOn {
  id: string;
  obligationId: string | null;
  target: string;
}

export interface NotEscaped {
  id: string;
  // The part it targets; null when it names none.
  target: string | null;
  why: 'changed' | 'nothing_escapes';
}

export type EscapeFinding =
  | { rule: 'blocking_finding_escaped'; findings: EscapedOn[]; judgedRound: number }
  | { rule: 'escaped_finding_not_escaped'; findings: NotEscaped[] }
  | { rule: 'escaped_finding_incomplete'; findingIds: string[] };

export interface EscapeRuleInput {
  findingProtocol?: 2;
  submittedBy: 'agent' | 'person';
  findings: readonly ProtocolFinding[];
  // The delivery its findings bind to; absent: they bind to none, and nothing escapes.
  reviewed?: ReviewedDelivery;
  basis?: EscapeBasis;
  // The concern keys of the rows it owes (5.5): repeats, never escapes.
  owed?: readonly {
    id?: string;
    producer: string;
    obligationId: string | null;
    target: string | null;
  }[];
}

function mayBlockUnchanged(
  input: EscapeRuleInput,
  reviewed: ReviewedDelivery,
  basis: EscapeBasis | undefined,
) {
  if (input.findingProtocol === 2) {
    const open = new Map(input.owed?.map((row) => [row.id, row]));
    return (finding: ProtocolFinding) => {
      if (finding.predecessor === undefined) return finding.relevance?.missedOriginal !== undefined;
      const previous = open.get(finding.predecessor);
      return (
        previous?.producer === (finding.activityType ?? reviewed.activityType) &&
        (previous.obligationId ?? undefined) === finding.obligationId
      );
    };
  }
  const owed = owedConcernsOf(input.owed);
  const raised = new Set(basis?.raised);
  return (finding: ProtocolFinding, target: string) =>
    isRepeat(finding, target, reviewed, owed, raised);
}

/** Every escape finding on one reviewer submission; `[]` to allow. */
export function escapeRuleFindings(input: EscapeRuleInput): EscapeFinding[] {
  if (input.submittedBy === 'person' || input.reviewed === undefined) return [];
  const { reviewed } = input;
  const basis = input.basis?.reviewedRecordId === reviewed.recordId ? input.basis : undefined;
  const unchanged = new Set(basis?.unchanged);
  const admitted = mayBlockUnchanged(input, reviewed, basis);
  const escapedOn: EscapedOn[] = [];
  const notEscaped: NotEscaped[] = [];
  const incomplete: string[] = [];
  for (const finding of input.findings) {
    const target = targetPartOf(finding, reviewed);
    const onUnchanged = target !== null && unchanged.has(target);
    if (finding.escaped === true) {
      if (!complete(finding)) incomplete.push(finding.id);
      if (!onUnchanged) notEscaped.push(notEscapedOf(finding.id, target, basis));
    } else if (finding.blocking && onUnchanged && !admitted(finding, target)) {
      escapedOn.push({ id: finding.id, obligationId: finding.obligationId ?? null, target });
    }
  }
  return findingsOf(escapedOn, notEscaped, incomplete, basis);
}

function findingsOf(
  escapedOn: EscapedOn[],
  notEscaped: NotEscaped[],
  incomplete: string[],
  basis: EscapeBasis | undefined,
): EscapeFinding[] {
  const findings: EscapeFinding[] = [];
  if (escapedOn.length > 0 && basis !== undefined)
    findings.push({
      rule: 'blocking_finding_escaped',
      findings: escapedOn,
      judgedRound: basis.judged.round,
    });
  if (notEscaped.length > 0)
    findings.push({ rule: 'escaped_finding_not_escaped', findings: notEscaped });
  if (incomplete.length > 0)
    findings.push({ rule: 'escaped_finding_incomplete', findingIds: incomplete });
  return findings;
}

function owedConcernsOf(owed: EscapeRuleInput['owed']): Set<string> {
  return new Set(
    (owed ?? []).map((row) =>
      concernKey(
        { producer: row.producer, obligationId: row.obligationId ?? 'defect' },
        row.target,
      ),
    ),
  );
}

// The one part a finding targets on the reviewed delivery; null when it names none, or several.
function targetPartOf(finding: ProtocolFinding, reviewed: ReviewedDelivery): string | null {
  const outcome = findingTargetOf(finding, reviewed);
  return 'part' in outcome ? outcome.part : null;
}

// An escape names the obligation it fails and what would make it hold.
function complete(finding: ProtocolFinding): boolean {
  return !blank(finding.obligationId) && !blank(finding.toHold);
}

function notEscapedOf(
  id: string,
  target: string | null,
  basis: EscapeBasis | undefined,
): NotEscaped {
  return { id, target, why: basis === undefined ? 'nothing_escapes' : 'changed' };
}

// A finding this reviewer raised before: a row it owes (it reached the doer), an obligation it
// disputed or named, or a part it targeted, in an earlier round at the gate.
function isRepeat(
  finding: ProtocolFinding,
  target: string,
  reviewed: ReviewedDelivery,
  owed: ReadonlySet<string>,
  raised: ReadonlySet<string>,
): boolean {
  if (raised.has(partKeyOf(target))) return true;
  if (finding.obligationId === undefined) return false;
  const producer = finding.activityType ?? reviewed.activityType;
  return (
    raised.has(obligationKeyOf(producer, finding.obligationId)) ||
    owed.has(concernKey({ producer, obligationId: finding.obligationId }, target))
  );
}

export function renderEscapeFinding(finding: EscapeFinding): string {
  switch (finding.rule) {
    case 'blocking_finding_escaped': {
      const list = finding.findings
        .map((entry) =>
          entry.obligationId === null
            ? `${entry.id} (on \`${entry.target}\`)`
            : `${entry.id} (\`${entry.obligationId}\` on \`${entry.target}\`)`,
        )
        .join(', ');
      return `Blocking finding(s) ${list} target a part that did not change since the round-${String(finding.judgedRound)} delivery you last judged, and neither did the code it cites. A defect there escaped that round: it does not block this one. Keep each finding — its obligationId, target and toHold — and set escaped: true on it; Rogo records it and routes it to a design correction. Drop its dispute: the obligation stands at this gate as that round judged it (leave its row out where it is carried; else confirm it, naming the escaped finding in your reason). Then re-submit.`;
    }
    case 'escaped_finding_not_escaped': {
      const list = finding.findings
        .map((entry) =>
          entry.target === null ? `${entry.id} (no part)` : `${entry.id} (\`${entry.target}\`)`,
        )
        .join(', ');
      return `Finding(s) ${list} are marked escaped: true, and are no escape: ${finding.findings.some((entry) => entry.why === 'changed') ? 'the part they target changed since the delivery you last judged, or the code it cites did' : 'nothing at this round can escape — you judge this delivery whole'}. Leave escaped out: a concern on it is an ordinary finding — blocking, with its dispute — then re-submit.`;
    }
    case 'escaped_finding_incomplete': {
      return `Escaped finding(s) ${finding.findingIds.join(', ')} do not name the obligation they fail (obligationId) or what would make it hold (toHold). An escape is routed to a correction by both: fill them in, then re-submit.`;
    }
  }
}

/**
 * The escape rule's findings on a payload, as gate findings (`{ code, reason }`); `[]` for a
 * contract without the capability or on its doer side, a reviewer whose gate records no escapes
 * (`recordsEscapes`), a run given no protocol context, or a reviewer whose findings bind to no part.
 */
export function escapeGateFindings<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  payload: TPayload,
  ctx: TGateCtx,
): { code: string; reason: string }[] {
  if (adapter?.side !== 'reviewer' || adapter.recordsEscapes !== true) return [];
  const context = adapter.contextOf(ctx);
  const reviewed = boundDeliveryOf(adapter, ctx);
  if (context === undefined || reviewed === undefined) return [];
  return escapeRuleFindings({
    ...(context.findingProtocol === 2 && { findingProtocol: 2 as const }),
    submittedBy: context.submittedBy,
    findings: adapter.findingsOf(payload),
    reviewed,
    ...(context.escapeBasis !== undefined && { basis: context.escapeBasis }),
    ...(context.owedRows !== undefined && { owed: context.owedRows }),
  }).map((finding) => ({
    code: finding.rule,
    reason:
      context.findingProtocol === 2 && finding.rule === 'blocking_finding_escaped'
        ? `Finding(s) ${finding.findings.map((item) => item.id).join(', ')} target unchanged work. Link an open predecessor or explain the missed defect in relevance.missedOriginal with evidence. Otherwise use escaped: true for a design correction or an out-of-scope follow-up.`
        : renderEscapeFinding(finding),
  }));
}

// ── the record ──────────────────────────────────────────────────────────────

/**
 * The escapes a reviewer's submission records (`escapedFindings` on its output): each finding it
 * kept with `escaped: true` on an unchanged part, as a reviewer failed entry — the reviewer, the
 * producer and obligation, the producer list digest it attested, the delivery it reviewed, its
 * text as the reason, its `toHold`, anchor, id and target. What a design correction hands the
 * producer (7.2). `[]` where it records none.
 */
export function escapedEntriesOf<TPayload, TGateCtx>(
  adapter: ReviewProtocolAdapter<TPayload, TGateCtx> | undefined,
  payload: TPayload,
  ctx: TGateCtx,
  run: { reviewer: string; attested: Readonly<Record<string, string>> },
): Extract<FailedEntry, { source: 'reviewer' }>[] {
  if (adapter?.side !== 'reviewer' || adapter.recordsEscapes !== true) return [];
  const context = adapter.contextOf(ctx);
  const reviewed = boundDeliveryOf(adapter, ctx);
  if (context === undefined || reviewed === undefined || context.submittedBy === 'person')
    return [];
  const basis = context.escapeBasis;
  if (basis?.reviewedRecordId !== reviewed.recordId) return [];
  const unchanged = new Set(basis.unchanged);
  return adapter.findingsOf(payload).flatMap((finding) => {
    if (finding.escaped !== true || finding.obligationId === undefined) return [];
    if (blank(finding.toHold)) return [];
    const outcome = findingTargetOf(finding, reviewed);
    if (!('part' in outcome) || !unchanged.has(outcome.part)) return [];
    const producer = finding.activityType ?? reviewed.activityType;
    return [
      {
        source: 'reviewer' as const,
        reviewer: run.reviewer,
        producer,
        obligationId: finding.obligationId,
        ledgerDigest: new Map(Object.entries(run.attested)).get(producer) ?? null,
        deliveryRecordId: reviewed.recordId,
        reason: finding.text,
        toHold: finding.toHold ?? null,
        anchor: finding.anchor,
        findingId: finding.id,
        ...(context.findingProtocol === 2 && {
          origin: findingOrigin(context.findingReviewId ?? '', finding.id),
          problem: finding.text,
          ...(finding.files !== undefined && { files: [...finding.files] }),
        }),
        target: outcome.part,
      },
    ];
  });
}

/** The escapes stamped on a stored reviewer output, each that reads as a reviewer entry. */
export function escapedEntriesIn(
  output: Readonly<Record<string, unknown>> | null,
): Extract<FailedEntry, { source: 'reviewer' }>[] {
  // The design reviews' extension part (`escapes`; `escapedFindings` in the legacy layout).
  const verdict: Pick<DesignReviewerVerdict, 'escapes' | 'run' | 'identity'> | null =
    output === null
      ? null
      : readReviewerVerdict(output, { extension: DESIGN_REVIEW_VERDICT, side: 'reviewer' });
  const raw: unknown = verdict?.escapes;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (verdict?.run.findingProtocol === 2) {
      const parsed = failedEntrySchema.parse(entry);
      if (
        parsed.source !== 'reviewer' ||
        parsed.origin === undefined ||
        !validFindingOrigin(parsed) ||
        parsed.origin.recordId !== verdict.identity.recordId
      )
        throw new Error('Escaped finding does not match the originating review');
      return [parsed];
    }
    if (!isRecord(entry) || entry['source'] !== 'reviewer') return [];
    const fields = new Map(Object.entries(entry));
    const text = (key: string): string | null => {
      const value = fields.get(key);
      return typeof value === 'string' ? value : null;
    };
    const reviewer = text('reviewer'),
      producer = text('producer'),
      obligationId = text('obligationId'),
      reason = text('reason');
    if (reviewer === null || producer === null || obligationId === null || reason === null)
      return [];
    const target = text('target');
    return [
      {
        source: 'reviewer' as const,
        reviewer,
        producer,
        obligationId,
        ledgerDigest: text('ledgerDigest'),
        deliveryRecordId: text('deliveryRecordId'),
        reason,
        toHold: text('toHold'),
        anchor: text('anchor'),
        findingId: text('findingId'),
        ...(target !== null && { target }),
      },
    ];
  });
}

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}
