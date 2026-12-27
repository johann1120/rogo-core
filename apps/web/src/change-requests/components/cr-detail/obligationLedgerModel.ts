// The obligation ledger on the CR page (design-review-convergence 7.8) — the data behind
// `<ObligationLedger>`, read from stored payloads and the CR snapshot, never fetched.
//
// One list sits between a doer and every reviewer of it: the doer's output carries the list it
// answered (`obligationLedger`: digest + obligations) and its answers (`documentConformance`, one
// row per document, answered item by item); each reviewer's output carries its word per
// obligation (`upstreamConformance`, keyed by `obligationId` and the producer's activity type),
// the digest of every list it attested (`attestedLedgers`) and findings naming the obligation
// they are about (`obligationId`). A record stored before the ledger has no list: its rows are
// the per-document conformance rows, attested per document.
//
// Nothing here branches on an activity type or a contract: a doer is a record that carries a
// list or conformance rows, a reviewer is a record whose attestations name the doer's activity
// type, and the gate that pairs them is read off the workflow definition by its producer.
//
// Per obligation the row carries the whole chain (in-session-doer-validation 11.5): the doer's
// answer, what code checked of it (the per-item `verified` the gate stamped, and every refused
// submit that named it), the independent judge's call on the delivered answer with the doer's
// reply, and each reviewer's word — a panel's members beside their consolidator, whose word
// alone counts.
//
// What a revise and a re-check stamped (obligation-list-review-and-scoped-revision 3.2, 4.3,
// `lib/reviseStamps.ts`): a doer's answers its revise carried unchanged from its base name that
// base; a reviewer's confirms carried from an earlier round of its gate run are its word on the
// row, marked with the round and the record that made them. A record without the stamps reads as
// it did.

import {
  asFacts,
  correctionExecutionSchema,
  type DeliveryReference,
  type DocumentEvidence,
  documentConformanceSchema,
  documentEvidenceSchema,
  hasObligationEvidence,
  levelOwesAnswer,
  type Obligation,
  type ObligationLedger,
  obligationLedgerSchema,
  obligationProof,
  reviewedDeliveryFor,
  type UpstreamConformance,
  upstreamConformanceSchema,
} from '@rogo/api-schemas';
import { z } from 'zod';

import { doerPartsOf, levelRecordOf, verdictPartsOf } from '../../lib/delivery';
import { panelMemberKey, panelRunFor, stepRecords } from '../../lib/panel';
import {
  supersededRecordIds,
  type VerdictStanding,
  verdictStanding,
} from '../../lib/provisionalVerdict';
import { cycleOf } from '../../lib/recordCycle';
import { carriedAnswersOf, carriedConfirmsOf } from '../../lib/reviseStamps';
import { runTreeReader } from '../../lib/runTree';
import type {
  ActivityRecordRow,
  CrSnapshot,
  DeliveredJudgementWire,
  DeliveredValidationWire,
  JudgedEntryWire,
  ValidationRecordWire,
  WorkflowStepRow,
} from '../../lib/snapshotTypes';
import {
  deliveredValidationOf,
  type SubmitRefusal,
  submitRefusalsOf,
  validationRecordOf,
} from '../../lib/validationRecord';
import { obligationTextOf } from './obligationTitles';
import { asRecord, contractPayload, str } from './stepPanelKit';

// ── What the panel reads off one record ────────────────────────────────────────────────────

// What the gate's code checked of one answer (`verified`, stamped per item since 1.6): null on an
// item stored before.
export type CodeVerification = 'checked' | 'not_checked';

// A doer's answer row, as stored: the contract's row, plus what the gate stamped on it
// (`evidence`, `severity`, per item `verified`) when it had the document.
export interface LedgerAnswerRow {
  readonly documentId: string;
  readonly status: string;
  readonly locator?: string | undefined;
  readonly reason?: string | undefined;
  readonly decisionId?: string | undefined;
  readonly items: readonly {
    readonly n: number;
    readonly status: string;
    readonly locator?: string | undefined;
    // Further citations of the same answer (developer-loop-speed-and-judge-convergence 3.3).
    readonly locators?: readonly string[] | undefined;
    readonly reason?: string | undefined;
    // The doer's reply to the judge's call on this item (5.4).
    readonly judgeReply?: string | undefined;
    readonly verified: CodeVerification | null;
  }[];
  readonly evidence: DocumentEvidence | null;
  readonly severity: string | null;
}

export interface LedgerDoer {
  readonly activityType: string;
  // Null for a record stored before the ledger: its rows are the per-document answers.
  readonly ledger: ObligationLedger | null;
  readonly answers: readonly LedgerAnswerRow[];
  // The run's refused submits, in order (`submitRejections`); [] when none were recorded.
  readonly refusals: readonly SubmitRefusal[];
  // The delivery's merged view of the judge and the raw record of every round; null on a record
  // stored before them.
  readonly validation: DeliveredValidationWire | null;
  readonly validationRecord: ValidationRecordWire | null;
  // A revise's answers delivered exactly as its base gave them, and that base (3.2); null for any
  // other run or a record stored before.
  readonly carriedAnswers: {
    readonly from: string;
    readonly obligations: ReadonlySet<string>;
  } | null;
}

// A review finding that names an obligation (7.4).
export interface LedgerFinding {
  readonly id: string;
  readonly obligationId: string;
  // The contract's weight word: a review comment's `kind`, a code or final review's `severity`.
  readonly weight: string;
  readonly text: string;
}

export interface LedgerReviewer {
  // The reviewer's record id — one column per record.
  readonly key: string;
  readonly activityType: string;
  readonly label: string;
  // Its rows on THIS doer's list (the producer's activity type), in the order it wrote them.
  readonly attestations: readonly UpstreamConformance[];
  readonly findings: readonly LedgerFinding[];
  // The digest of the doer's list it attested (`attestedLedgers[doer]`), when it stamped one.
  readonly attestedDigest: string | null;
  // Whether its verdict stands: `provisional` while its questions to the doer are being answered,
  // `superseded` once its re-run replaced it (8.4) — the column says so rather than read as final.
  readonly standing: VerdictStanding;
  // A panel consolidator's members, each a narrow column beside it (11.5); [] for a single
  // agent's run. Their words are shown, never counted: the consolidator's speaks for the step.
  readonly members: readonly LedgerReviewer[];
  // Its confirms on THIS doer's list carried from an earlier round of its gate run and not
  // attested again (`carriedConfirms`, 4.3); [] when it carried none.
  readonly carried: readonly LedgerCarriedConfirm[];
}

// A confirm a reviewer carried (4.3): made on the record `fromRecordId` in cycle `round`, on the
// same answer and the same cited files as now. `reason` is the source row's, when that record is
// on the page.
export interface LedgerCarriedConfirm {
  readonly obligationId: string;
  readonly fromRecordId: string;
  readonly round: number;
  readonly reason: string | undefined;
}

// The record's answers and attestations through the delivery reader: the stamped rows, falling
// back to the payload's own for a field it never stamped (an interactive draft that was accepted
// but not finalized carries only `submitted`).
function answerRowsIn(record: ActivityRecordRow): readonly unknown[] {
  return levelRecordOf(record)?.documentConformance ?? [];
}

// The doer's ledger as stored, through the delivery reader; the panel's schema parses it.
function storedLedgerOf(record: ActivityRecordRow): unknown {
  return doerPartsOf(record)?.obligations.ledger ?? undefined;
}

function verificationOf(item: unknown): CodeVerification | null {
  const verified = asRecord(item)?.['verified'];
  return verified === 'checked' || verified === 'not_checked' ? verified : null;
}

function answerRowsOf(record: ActivityRecordRow): LedgerAnswerRow[] {
  return answerRowsIn(record).flatMap((entry: unknown) => {
    const parsed = documentConformanceSchema.safeParse(entry);
    if (!parsed.success) return [];
    const stamped = asRecord(entry);
    const evidence = documentEvidenceSchema.safeParse(stamped?.['evidence']);
    // The schema keeps the contract's fields; what the gate stamped per item is read off the
    // stored entry, item for item.
    const storedItems: unknown[] = Array.isArray(stamped?.['items']) ? stamped['items'] : [];
    return [
      {
        documentId: parsed.data.documentId,
        status: parsed.data.status,
        locator: parsed.data.locator,
        reason: parsed.data.reason,
        decisionId: parsed.data.decisionId,
        items: (parsed.data.items ?? []).map((item, i) => ({
          ...item,
          verified: verificationOf(storedItems.at(i)),
        })),
        evidence: evidence.success ? evidence.data : null,
        severity: str(stamped?.['severity']) === '' ? null : str(stamped?.['severity']),
      },
    ];
  });
}

/** The doer a record is, or null when it answered no list and filed no conformance rows. */
export function doerOf(record: ActivityRecordRow | null): LedgerDoer | null {
  if (record === null) return null;
  const parsed = obligationLedgerSchema.safeParse(storedLedgerOf(record));
  const ledger = parsed.success ? parsed.data : null;
  const answers = answerRowsOf(record);
  if (ledger === null && answers.length === 0) return null;
  const carried = carriedAnswersOf(record);
  return {
    activityType: record.activityType,
    ledger,
    answers,
    refusals: submitRefusalsOf(record),
    validation: deliveredValidationOf(record),
    validationRecord: validationRecordOf(record),
    carriedAnswers:
      carried === null ? null : { from: carried.from, obligations: new Set(carried.obligations) },
  };
}

function attestationsOf(record: ActivityRecordRow): UpstreamConformance[] {
  const raw = verdictPartsOf(record)?.attestations.upstreamConformance ?? [];
  return raw.flatMap((entry: unknown) => {
    const parsed = upstreamConformanceSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

function attestedLedgersOf(record: ActivityRecordRow): ReadonlyMap<string, string> {
  const raw = verdictPartsOf(record)?.attestations.attestedLedgers ?? {};
  return new Map(
    Object.entries(raw).flatMap(([type, digest]) =>
      typeof digest === 'string' ? [[type, digest] as const] : [],
    ),
  );
}

// Where each review contract keeps its findings and what it calls their weight and text: a
// design or plan review's `comments` (`kind`, `comment`), a code review's `findings`
// (`severity`, `finding`), a final review's `issues` (`severity`, `description`, numbered
// `i1`, `i2`, … by position when stored without ids). Read by shape — a payload carries one.
interface FindingList {
  readonly list: (payload: Record<string, unknown>) => unknown;
  readonly weight: (row: Record<string, unknown>) => unknown;
  readonly text: (row: Record<string, unknown>) => unknown;
  readonly idPrefix: string;
}

const FINDING_LISTS: readonly FindingList[] = [
  {
    list: (p) => p['comments'],
    weight: (r) => r['kind'],
    text: (r) => r['comment'],
    idPrefix: 'c',
  },
  {
    list: (p) => p['findings'],
    weight: (r) => r['severity'],
    text: (r) => r['finding'],
    idPrefix: 'f',
  },
  {
    list: (p) => p['issues'],
    weight: (r) => r['severity'],
    text: (r) => r['description'],
    idPrefix: 'i',
  },
];

function findingsOf(record: ActivityRecordRow): LedgerFinding[] {
  const payload = contractPayload(record);
  if (payload === null) return [];
  return FINDING_LISTS.flatMap(({ list, weight, text, idPrefix }) => {
    const entries = list(payload);
    if (!Array.isArray(entries)) return [];
    return entries.flatMap((entry: unknown, i) => {
      const row = asRecord(entry);
      const obligationId = str(row?.['obligationId']);
      if (row === null || obligationId === '') return [];
      return [
        {
          id: str(row['id'], `${idPrefix}${String(i + 1)}`),
          obligationId,
          weight: str(weight(row)),
          text: asFacts(text(row))[0] ?? '',
        },
      ];
    });
  });
}

// The confirms a reviewer record carried on one producer's list, each with its source row's
// reason when the source record is among `sources`.
function carriedOn(
  record: ActivityRecordRow,
  producerActivityType: string,
  sources: readonly ActivityRecordRow[],
): LedgerCarriedConfirm[] {
  return carriedConfirmsOf(record)
    .filter((entry) => entry.producer === producerActivityType)
    .map((entry) => {
      const source = sources.find((r) => r.id === entry.fromRecordId);
      const row =
        source === undefined
          ? undefined
          : attestationsOf(source).findLast(
              (a) =>
                a.activityType === producerActivityType &&
                a.obligationId === entry.obligationId &&
                a.assessment === 'confirmed',
            );
      return {
        obligationId: entry.obligationId,
        fromRecordId: entry.fromRecordId,
        round: entry.round,
        reason: row?.reason,
      };
    });
}

/**
 * A reviewer record's column on one producer's list. `sources`: the records a carried confirm's
 * source is looked up in, for its reason.
 */
export function reviewerOf(
  record: ActivityRecordRow,
  producerActivityType: string,
  label: string,
  superseded: ReadonlySet<string> = new Set(),
  sources: readonly ActivityRecordRow[] = [],
): LedgerReviewer {
  return {
    key: record.id,
    activityType: record.activityType,
    label,
    attestations: attestationsOf(record).filter((a) => a.activityType === producerActivityType),
    findings: findingsOf(record),
    attestedDigest: attestedLedgersOf(record).get(producerActivityType) ?? null,
    standing: verdictStanding(record, superseded),
    members: [],
    carried: carriedOn(record, producerActivityType, sources),
  };
}

// Whether a record attested anything on a producer's list — the only test of "reviewer of": a
// gate's validator that attests nothing (a verification check) is no column.
function attests(record: ActivityRecordRow, producerActivityType: string): boolean {
  return (
    attestedLedgersOf(record).has(producerActivityType) ||
    attestationsOf(record).some((a) => a.activityType === producerActivityType) ||
    carriedConfirmsOf(record).some((c) => c.producer === producerActivityType)
  );
}

/** The activity types whose lists a review record attested, in first-seen order. */
export function producersAttestedBy(record: ActivityRecordRow): string[] {
  const types = [
    ...attestedLedgersOf(record).keys(),
    ...attestationsOf(record).map((a) => a.activityType),
    ...carriedConfirmsOf(record).map((c) => c.producer),
  ];
  return [...new Set(types)];
}

// ── Pairing doer and reviewers on the snapshot ────────────────────────────────────────────────

function gateStepsOf(snapshot: CrSnapshot): WorkflowStepRow[] {
  return [...snapshot.workflowDefinition.steps, ...snapshot.phaseWorkflowDefinition.steps];
}

// Every validator a gate with this producer might run, across levels.
function validatorTypesFor(snapshot: CrSnapshot, producerActivityType: string): Set<string> {
  const types = new Set<string>();
  for (const step of gateStepsOf(snapshot)) {
    if (step.kind !== 'gate_cycle') continue;
    if (step.config.producerActivityType !== producerActivityType) continue;
    for (const type of step.config.validatorActivityTypes) types.add(type);
    for (const list of Object.values(step.config.validatorsByLevel ?? {})) {
      for (const type of list) types.add(type);
    }
  }
  return types;
}

// The current run's records of one scope (`runTree.ts`): a phase's, or the CR's own. An earlier
// run's delivery or review never answers for this run's; an exact id still names its record.
function scopeRecords(snapshot: CrSnapshot, phaseId: string | null): readonly ActivityRecordRow[] {
  return runTreeReader(snapshot).currentRunRecords(phaseId);
}

function allRecords(snapshot: CrSnapshot): readonly ActivityRecordRow[] {
  return runTreeReader(snapshot).currentRunRecords();
}

// A record's gate cycle: its stored round's in the current run, else what it was told.
function cycleIn(snapshot: CrSnapshot, record: ActivityRecordRow): number | null {
  return cycleOf(record, runTreeReader(snapshot));
}

// A reviewer column with its panel's members beside it: each member run of the consolidator's
// panel that attested this producer's list, by key. A single agent's column is returned as is.
function withPanelMembers(
  reviewer: LedgerReviewer,
  record: ActivityRecordRow,
  scope: readonly ActivityRecordRow[],
  producer: string,
  superseded: ReadonlySet<string>,
): LedgerReviewer {
  const run = panelRunFor(record, scope);
  if (run === null) return reviewer;
  const members = run.members
    .filter((member) => attests(member, producer))
    .map((member) => reviewerOf(member, producer, panelMemberKey(member) ?? 'member', superseded));
  return members.length === 0 ? reviewer : { ...reviewer, members };
}

/** The CR's records a later record superseded — a reviewer's provisional verdicts (8.4). */
export function supersededInSnapshot(snapshot: CrSnapshot): ReadonlySet<string> {
  return supersededRecordIds(allRecords(snapshot));
}

function ledgerDigestOf(record: ActivityRecordRow): string | null {
  const parsed = obligationLedgerSchema.safeParse(storedLedgerOf(record));
  return parsed.success ? parsed.data.digest : null;
}

function attestsSameLedger(
  review: ActivityRecordRow,
  record: ActivityRecordRow,
  producer: string,
): boolean {
  const digest = ledgerDigestOf(record);
  return digest !== null && attestedLedgersOf(review).get(producer) === digest;
}

const correctionOperationKeySchema = z.tuple([
  z.number().int().nonnegative(),
  z.string().min(1),
  z.number().int().positive(),
  z.array(z.string().min(1)).min(1),
]);

function exactDeliveryRecord(
  review: ActivityRecordRow,
  producer: string,
  ref: DeliveryReference,
  snapshot: CrSnapshot,
  checkReviewDigest = true,
): ActivityRecordRow | null {
  const record = allRecords(snapshot).find((candidate) => candidate.id === ref.recordId);
  const digest = attestedLedgersOf(review).get(producer);
  const opening = snapshot.workflowDefinition.steps.find((step) => `cr/${step.id}` === ref.stepKey);
  return record?.changeRequestId === snapshot.changeRequest.id &&
    record.changeRequestId === review.changeRequestId &&
    record.phaseId === review.phaseId &&
    record.activityType === producer &&
    ref.activityType === producer &&
    opening?.kind === 'activity' &&
    opening.activityType === producer &&
    ledgerDigestOf(record) === ref.ledgerDigest &&
    (!checkReviewDigest || digest === undefined || digest === ref.ledgerDigest)
    ? record
    : null;
}

// Undefined alone means legacy evidence: an explicit invalid reference never falls back to a digest.
function exactProducerForReview(
  review: ActivityRecordRow,
  producer: string,
  snapshot: CrSnapshot,
): ActivityRecordRow | null | undefined {
  const ref = reviewedDeliveryFor(review.inputData, producer);
  if (ref !== undefined)
    return ref === null ? null : exactDeliveryRecord(review, producer, ref, snapshot);
  const state = snapshot.projection.state;
  const operation = state.designCorrection;
  const targets = Object.entries(operation?.progress ?? {}).filter(([, target]) => {
    if (target.reviewRefs?.some((ref) => ref.id === review.id)) return true;
    const gate = snapshot.workflowDefinition.steps.find(
      (step) => `cr/${step.id}` === target.reviewGateKey,
    );
    return (
      gate?.kind === 'gate_cycle' &&
      gate.config.producerActivityType === producer &&
      gate.config.validatorActivityTypes.includes(review.activityType) &&
      (cycleIn(snapshot, review) ?? 0) >= target.minimumReviewCycle
    );
  });
  if (targets.length === 0) return undefined;
  const target = targets[0];
  if (operation === undefined || targets.length !== 1 || target === undefined) return null;
  const [openingKey, progress] = target;
  const record = allRecords(snapshot).find(
    (candidate) => candidate.id === progress.deliveryRef?.id,
  );
  const correction = correctionExecutionSchema.safeParse(record?.inputData?.['designCorrection']);
  if (!correction.success) return null;
  let operationKey: unknown;
  try {
    operationKey = JSON.parse(correction.data.operationKey);
  } catch {
    return null;
  }
  const key = correctionOperationKeySchema.safeParse(operationKey);
  const gate = snapshot.workflowDefinition.steps.find(
    (step) => `cr/${step.id}` === progress.reviewGateKey,
  );
  if (
    !key.success ||
    key.data[0] !== state.generation ||
    key.data[1] !== operation.originGateKey ||
    operation.generation !== state.generation ||
    operation.executionEpoch !== state.executionEpoch ||
    progress.stage !== 'resolved' ||
    progress.deliveryRef?.kind !== 'activity_record' ||
    !progress.reviewRefs?.some((ref) => ref.id === review.id) ||
    !progress.reviewRefs.every((ref) => ref.kind === 'activity_record') ||
    progress.minimumReviewCycle > (cycleIn(snapshot, review) ?? 0) ||
    gate?.kind !== 'gate_cycle' ||
    gate.config.producerActivityType !== producer ||
    !gate.config.validatorActivityTypes.includes(review.activityType) ||
    review.status !== 'success' ||
    verdictPartsOf(review)?.decision !== 'approved' ||
    correction.data.base.stepKey !== openingKey ||
    exactDeliveryRecord(review, producer, correction.data.base, snapshot, false) === null ||
    record?.activityType !== producer ||
    record.changeRequestId !== review.changeRequestId ||
    record.phaseId !== review.phaseId ||
    !attestsSameLedger(review, record, producer)
  )
    return null;
  return record;
}

// The latest record per (scope, activity type) — a retried reviewer is one column, its last run.
function latestPerType(records: readonly ActivityRecordRow[]): ActivityRecordRow[] {
  const latest = new Map<string, ActivityRecordRow>();
  for (const record of records)
    latest.set(`${record.phaseId ?? ''}|${record.activityType}`, record);
  return [...latest.values()];
}

/**
 * The CR's doers, grouped by activity type in first-seen order: each group the latest record per
 * scope (the CR's own, then one per phase), so a developer is one list per phase. A doer is a
 * record that carries a list or conformance rows and attested no one's list.
 */
export function doerRecordsByType(
  snapshot: CrSnapshot,
): ReadonlyMap<string, readonly ActivityRecordRow[]> {
  const groups = new Map<string, ActivityRecordRow[]>();
  for (const record of latestPerType(allRecords(snapshot))) {
    if (doerOf(record) === null || producersAttestedBy(record).length > 0) continue;
    const group = groups.get(record.activityType) ?? [];
    group.push(record);
    groups.set(record.activityType, group);
  }
  return groups;
}

/**
 * The reviewers of one doer record, one per column:
 *   - its gate's validators (the gate whose producer is the doer's activity type) in the same
 *     scope and cycle, that attested the doer's list — the reviewers who judged THIS revision;
 *   - any other record that attested exactly this list (`attestedLedgers[doer] === digest`): a
 *     later gate attesting an earlier doer's list (plan review the design, the final review
 *     every doer).
 * A panel member is no column of its own (its consolidator's record speaks for the step): it sits
 * beside its consolidator, in `members`. A retried reviewer is its latest run.
 */
export function reviewersFor(
  record: ActivityRecordRow,
  snapshot: CrSnapshot,
  labelOf: (activityType: string) => string,
): LedgerReviewer[] {
  const producer = record.activityType;
  const validators = validatorTypesFor(snapshot, producer);
  const scope = stepRecords(scopeRecords(snapshot, record.phaseId));
  // The round that judged this revision. A revise turn is stamped with the round it feeds; the
  // producer's FIRST run is the plain step before the gate loop and carries no cycle at all
  // (`runActivity` in the workflow's `shared-steps.ts`), yet cycle 1's reviewers judged it —
  // the ones recorded after it and before the producer's next run (in-session-doer-validation
  // 11.7). Matched on `null`, the first design's ledger had no reviewer column.
  const stamped = cycleIn(snapshot, record);
  const cycle = stamped ?? 1;
  const at = scope.findIndex((r) => r.id === record.id);
  const next = scope.findIndex((r, i) => i > at && r.activityType === producer);
  const judgedThisRun = (i: number): boolean =>
    stamped !== null || (at !== -1 && i > at && (next === -1 || i < next));
  const inGate = scope.filter((r, i) => {
    if (!validators.has(r.activityType) || !attests(r, producer)) return false;
    const exact = exactProducerForReview(r, producer, snapshot);
    if (exact !== undefined) return exact?.id === record.id;
    return (
      r.id !== record.id &&
      record.inputData?.['designCorrection'] === undefined &&
      cycleIn(snapshot, r) === cycle &&
      judgedThisRun(i)
    );
  });
  const digest = ledgerDigestOf(record);
  const inGateIds = new Set(inGate.map((r) => r.id));
  const elsewhere =
    digest === null
      ? []
      : stepRecords(allRecords(snapshot)).filter((r) => {
          if (
            r.id === record.id ||
            inGateIds.has(r.id) ||
            (validators.has(r.activityType) && r.phaseId === record.phaseId)
          )
            return false;
          const exact = exactProducerForReview(r, producer, snapshot);
          return exact === undefined
            ? attestedLedgersOf(r).get(producer) === digest
            : exact?.id === record.id;
        });
  const superseded = supersededInSnapshot(snapshot);
  const records = allRecords(snapshot);
  return [...latestPerType(inGate), ...latestPerType(elsewhere)].map((r) =>
    withPanelMembers(
      reviewerOf(r, producer, labelOf(r.activityType), superseded, records),
      r,
      records.filter((other) => other.phaseId === r.phaseId),
      producer,
      superseded,
    ),
  );
}

/**
 * The producer record a review attested, for one producer activity type:
 *   - when the review is its gate's validator, in that gate's scope: the producer run its round
 *     followed — the producer's last run recorded before the review at the review's cycle, the
 *     producer's FIRST run (unstamped: the plain step before the gate loop) standing for cycle 1
 *     (in-session-doer-validation 11.7, bounded as `reviewersFor` pairs them). Every revision of
 *     a design owes the same list, so its digest names no revision: matched on the digest alone, a
 *     lens's cycle-1 card showed the LATEST design's answers. A digest the run does not carry
 *     (the list itself changed) falls through to the rules below;
 *   - with a digest (`attestedLedgers`): the record whose list has that digest — in the review's
 *     own scope and cycle first, else the latest anywhere;
 *   - without one (stored before the ledger): the review's own gate's producer in its scope and
 *     cycle when it is that gate's validator, else the latest of that type in its scope, else
 *     anywhere.
 */
export function producerRecordFor(
  review: ActivityRecordRow,
  producerActivityType: string,
  snapshot: CrSnapshot,
): ActivityRecordRow | null {
  const exact = exactProducerForReview(review, producerActivityType, snapshot);
  if (exact !== undefined) return exact;
  const named = turnReviewedRecord(review, producerActivityType, snapshot);
  if (named !== null) return named;
  const scope = stepRecords(scopeRecords(snapshot, review.phaseId)).filter(
    (r) => r.activityType === producerActivityType,
  );
  const everywhere = stepRecords(allRecords(snapshot)).filter(
    (r) => r.activityType === producerActivityType,
  );
  const cycle = cycleIn(snapshot, review);
  const digest = attestedLedgersOf(review).get(producerActivityType);
  const isValidator = validatorTypesFor(snapshot, producerActivityType).has(review.activityType);
  const reviewed = isValidator ? reviewedRunOf(review, producerActivityType, snapshot) : null;
  if (reviewed !== null && (digest === undefined || ledgerDigestOf(reviewed) === digest)) {
    return reviewed;
  }
  if (digest !== undefined) {
    const matching = (r: ActivityRecordRow) => ledgerDigestOf(r) === digest;
    return (
      scope.findLast((r) => matching(r) && cycleIn(snapshot, r) === cycle) ??
      everywhere.findLast((r) => matching(r)) ??
      null
    );
  }
  if (isValidator) {
    const sameCycle = scope.findLast((r) => cycleIn(snapshot, r) === cycle);
    if (sameCycle !== undefined) return sameCycle;
  }
  return scope.at(-1) ?? everywhere.at(-1) ?? null;
}

function turnReviewedRecord(
  review: ActivityRecordRow,
  producerActivityType: string,
  snapshot: CrSnapshot,
): ActivityRecordRow | null {
  if (review.reviewTurn === undefined) return null;
  const id = asRecord(review.inputData?.['reviewed'])?.['recordId'];
  if (typeof id !== 'string') return null;
  const record = allRecords(snapshot).find((candidate) => candidate.id === id);
  return record?.activityType === producerActivityType ? record : null;
}

// The producer run a gate validator's round followed: the producer's last step record before the
// review in its scope, at the review's cycle — or, for cycle 1, the unstamped first run. Null when
// the review is not in its scope's records (a record handed in on its own), names no cycle, or no
// such run precedes it.
function reviewedRunOf(
  review: ActivityRecordRow,
  producerActivityType: string,
  snapshot: CrSnapshot,
): ActivityRecordRow | null {
  const cycle = cycleIn(snapshot, review);
  if (cycle === null) return null;
  const records = scopeRecords(snapshot, review.phaseId);
  const at = records.findIndex((r) => r.id === review.id);
  if (at === -1) return null;
  return (
    stepRecords(records.slice(0, at)).findLast((r) => {
      if (r.activityType !== producerActivityType) return false;
      const ran = cycleIn(snapshot, r);
      return ran === cycle || (cycle === 1 && ran === null);
    }) ?? null
  );
}

// ── The rows ─────────────────────────────────────────────────────────────────────────────────

// The doer's answer to one row: an item's own, or its document's when the document row covers
// its items (`waived`, `not_applicable`) or a single-obligation document answered by its row.
export interface LedgerAnswer {
  readonly status: string;
  readonly locator?: string | undefined;
  // An item's further citations, beside its locator (3.3); absent on a document's row.
  readonly locators?: readonly string[] | undefined;
  readonly reason?: string | undefined;
  readonly decisionId?: string | undefined;
  // True when the answer is the document's row, standing for the item.
  readonly fromDocument: boolean;
  // What the gate's code checked of the item; null for a document's row standing for it, or an
  // item stored before 1.6.
  readonly verified: CodeVerification | null;
  // The doer's reply to the judge on this item.
  readonly judgeReply?: string | undefined;
}

export interface LedgerVerdict {
  readonly assessment: 'confirmed' | 'disputed';
  readonly reason?: string | undefined;
  // A confirm carried from an earlier round (4.3): the record that made it and its cycle. Its
  // reason is that record's row's, when the record is on the page.
  readonly carried?: { readonly fromRecordId: string; readonly round: number } | undefined;
}

/**
 * A confirm that gives no reason — the one word on a row a reader has to check (6.1). A carried
 * confirm is its source round's word, flagged there if it gave none.
 */
export function isReasonlessConfirm(verdict: LedgerVerdict): boolean {
  return (
    verdict.assessment === 'confirmed' &&
    verdict.carried === undefined &&
    (verdict.reason === undefined || verdict.reason.trim() === '')
  );
}

// What code checked of one obligation's answer, beside the refusals on the way.
export interface LedgerCodeCheck {
  // The accepted answer's per-item `verified`; null when none was stamped.
  readonly verified: CodeVerification | null;
  // The refused submits (their numbers) whose gate refusal named this obligation.
  readonly refusedIn: readonly number[];
}

// What the independent judge made of one obligation's answer (5.6).
export interface LedgerJudge {
  // Its latest call on the DELIVERED answer, the doer's reply on it; null when the delivery
  // reports none on this obligation.
  readonly delivered: DeliveredJudgementWire | null;
  // Its contradicts / unsupported calls (told or dropped) on an earlier answer — what the doer
  // fixed, or answered, before it delivered.
  readonly earlier: readonly JudgedEntryWire[];
}

export interface LedgerRow {
  // The obligation id (`<documentId>#<n>`), or the document id for a pre-ledger row.
  readonly id: string;
  readonly documentId: string;
  readonly obligation: Obligation | null;
  // The plain line the row is listed by, and the rule's text behind it as Markdown, shown when the
  // row is opened (obligation-readability 2.1); both null for a pre-ledger row.
  readonly title: string | null;
  readonly body: string | null;
  // A pre-ledger row's document severity, when the gate stamped it.
  readonly severity: string | null;
  readonly evidence: DocumentEvidence | null;
  readonly answer: LedgerAnswer | null;
  // Per reviewer key; absent: that reviewer did not attest this row.
  readonly verdicts: ReadonlyMap<string, LedgerVerdict>;
  // Per panel member key (`LedgerReviewer.members[].key`): shown beside the consolidator, never
  // counted in `disputed` / `confirmed`.
  readonly memberVerdicts: ReadonlyMap<string, LedgerVerdict>;
  readonly findings: ReadonlyMap<string, readonly LedgerFinding[]>;
  // Null for a row stored before the ledger.
  readonly codeCheck: LedgerCodeCheck | null;
  readonly judge: LedgerJudge | null;
  // The base record a revise carried this answer from unchanged (3.2); null for a fresh answer.
  readonly answerCarriedFrom: string | null;
  readonly disputed: boolean;
  readonly confirmed: boolean;
}

const COVERING = new Set(['waived', 'not_applicable']);

/**
 * An obligation's title and body (obligation-readability 2.1): the title it was stamped with, or —
 * on a record stored before titles — its text split as the extractor splits it. A rule's, or an
 * empty list's `#1`'s, title is its document's: its whole text is the body.
 */
export function obligationTitle(obligation: Obligation): { title: string; body: string } {
  return obligationTextOf(obligation);
}

function answerFor(
  obligation: Obligation,
  row: LedgerAnswerRow | undefined,
  onlyObligation: boolean,
): LedgerAnswer | null {
  if (row === undefined) return null;
  if (COVERING.has(row.status)) {
    return {
      status: row.status,
      locator: row.locator,
      reason: row.reason,
      decisionId: row.decisionId,
      fromDocument: true,
      verified: null,
    };
  }
  const item = row.items.find((i) => i.n === obligation.n);
  if (item !== undefined) {
    return {
      status: item.status,
      locator: item.locator,
      ...(item.locators !== undefined && { locators: item.locators }),
      reason: item.reason,
      fromDocument: false,
      verified: item.verified,
      judgeReply: item.judgeReply,
    };
  }
  // A document whose only obligation is `#1` may be answered by its row alone (7.6).
  if (onlyObligation) {
    return {
      status: row.status,
      locator: row.locator,
      reason: row.reason,
      fromDocument: true,
      verified: null,
    };
  }
  return null;
}

// Each reviewer's word on a row: its own attestation; else, for an obligation, a confirm it
// carried from an earlier round (4.3).
function verdictsFor(
  reviewers: readonly LedgerReviewer[],
  matches: (a: UpstreamConformance) => boolean,
  obligationId: string | null = null,
): Map<string, LedgerVerdict> {
  const verdicts = new Map<string, LedgerVerdict>();
  for (const reviewer of reviewers) {
    const row = reviewer.attestations.findLast((a) => matches(a));
    if (row !== undefined) {
      verdicts.set(reviewer.key, { assessment: row.assessment, reason: row.reason });
      continue;
    }
    const carried =
      obligationId === null
        ? undefined
        : reviewer.carried.find((c) => c.obligationId === obligationId);
    if (carried !== undefined) {
      verdicts.set(reviewer.key, {
        assessment: 'confirmed',
        reason: carried.reason,
        carried: { fromRecordId: carried.fromRecordId, round: carried.round },
      });
    }
  }
  return verdicts;
}

function findingsFor(
  reviewers: readonly LedgerReviewer[],
  id: string,
): Map<string, LedgerFinding[]> {
  const findings = new Map<string, LedgerFinding[]>();
  for (const reviewer of reviewers) {
    const mine = reviewer.findings.filter((f) => f.obligationId === id);
    if (mine.length > 0) findings.set(reviewer.key, mine);
  }
  return findings;
}

function memberVerdictsFor(
  reviewers: readonly LedgerReviewer[],
  matches: (a: UpstreamConformance) => boolean,
): Map<string, LedgerVerdict> {
  return verdictsFor(
    reviewers.flatMap((reviewer) => reviewer.members),
    matches,
  );
}

const PROBLEM: ReadonlySet<string> = new Set(['contradicts', 'unsupported']);

/** A call the doer was, or would have been, told about: a contradicts or unsupported. */
export function isProblemCall(entry: Pick<JudgedEntryWire, 'result' | 'call'>): boolean {
  return (
    PROBLEM.has(entry.result) ||
    (entry.result === 'dropped' && entry.call !== undefined && PROBLEM.has(entry.call))
  );
}

function codeCheckFor(doer: LedgerDoer, id: string, answer: LedgerAnswer | null): LedgerCodeCheck {
  return {
    verified: answer?.verified ?? null,
    refusedIn: doer.refusals.filter((r) => r.obligationIds.includes(id)).map((r) => r.n),
  };
}

function judgeFor(doer: LedgerDoer, id: string): LedgerJudge | null {
  const delivered =
    doer.validation?.judge?.answers.find((answer) => answer.obligationId === id) ?? null;
  const earlier = (doer.validationRecord?.judge.results ?? []).filter(
    (entry) =>
      entry.obligationId === id &&
      isProblemCall(entry) &&
      // Every problem call but the delivered one — a fix under the same locator keeps its digest.
      (entry.workDigest !== delivered?.workDigest || entry.round !== delivered.round),
  );
  return delivered === null && earlier.length === 0 ? null : { delivered, earlier };
}

function rowOf(base: Omit<LedgerRow, 'disputed' | 'confirmed'>): LedgerRow {
  const assessments = [...base.verdicts.values()].map((v) => v.assessment);
  const disputed = assessments.includes('disputed');
  return { ...base, disputed, confirmed: !disputed && assessments.length > 0 };
}

/**
 * One row per obligation on the doer's list — or, for a doer stored before the ledger, one per
 * document it answered — disputed rows first, each group in list order.
 */
export function ledgerRows(doer: LedgerDoer, reviewers: readonly LedgerReviewer[]): LedgerRow[] {
  const byDocument = new Map(doer.answers.map((row) => [row.documentId, row]));
  const rows: LedgerRow[] =
    doer.ledger === null
      ? doer.answers.map((answer) =>
          rowOf({
            id: answer.documentId,
            documentId: answer.documentId,
            obligation: null,
            title: null,
            body: null,
            severity: answer.severity,
            evidence: answer.evidence,
            answer: {
              status: answer.status,
              locator: answer.locator,
              reason: answer.reason,
              decisionId: answer.decisionId,
              fromDocument: true,
              verified: null,
            },
            verdicts: verdictsFor(
              reviewers,
              (a) => a.documentId === answer.documentId && a.obligationId === undefined,
            ),
            memberVerdicts: memberVerdictsFor(
              reviewers,
              (a) => a.documentId === answer.documentId && a.obligationId === undefined,
            ),
            findings: new Map(),
            codeCheck: null,
            judge: null,
            answerCarriedFrom: null,
          }),
        )
      : doer.ledger.obligations.map((obligation) => {
          const ofDocument = doer.ledger?.obligations.filter(
            (o) => o.documentId === obligation.documentId,
          );
          const answer = answerFor(
            obligation,
            byDocument.get(obligation.documentId),
            ofDocument?.length === 1 && obligation.n === 1,
          );
          return rowOf({
            id: obligation.id,
            documentId: obligation.documentId,
            obligation,
            ...obligationTitle(obligation),
            severity: null,
            evidence: obligation.evidence,
            answer,
            verdicts: verdictsFor(
              reviewers,
              (a) => a.obligationId === obligation.id,
              obligation.id,
            ),
            memberVerdicts: memberVerdictsFor(reviewers, (a) => a.obligationId === obligation.id),
            findings: findingsFor(reviewers, obligation.id),
            codeCheck: codeCheckFor(doer, obligation.id, answer),
            judge: judgeFor(doer, obligation.id),
            answerCarriedFrom:
              answer !== null && doer.carriedAnswers?.obligations.has(obligation.id) === true
                ? doer.carriedAnswers.from
                : null,
          });
        });
  return [...rows.filter((r) => r.disputed), ...rows.filter((r) => !r.disputed)];
}

export interface LedgerCounts {
  readonly items: number;
  readonly confirmed: number;
  readonly disputed: number;
  // `must` / `explain` obligations the doer gave no answer to; always 0 before the ledger.
  readonly unanswered: number;
  // Reviewers' confirms that gave no reason, one per reviewer and row (members not counted).
  readonly noReason: number;
}

export function proofCounts(rows: readonly LedgerRow[]) {
  const proof = rows.flatMap((row) =>
    row.obligation
      ? [
          obligationProof({
            level: row.obligation.level,
            answer: row.answer?.status ?? null,
            evidence: hasObligationEvidence(row.answer),
            evidenceKind: row.obligation.evidence,
            assessments: [...row.verdicts.values()].map((entry) => entry.assessment),
          }),
        ]
      : [],
  );
  const answers = proof.filter((item) => item.answerOwed);
  const citations = proof.filter((item) => item.evidenceOwed);
  const reviews = proof.filter((item) => item.reviewOwed);
  return [
    ['Answers', answers.filter((item) => item.answered).length, answers.length],
    ['Citations', citations.filter((item) => item.evidenceSupplied).length, citations.length],
    ['Assessed', reviews.filter((item) => item.assessment !== null).length, reviews.length],
  ] as const;
}

/** An obligation the doer owes an answer (any level but `guideline`) and gave none; never a pre-ledger row. */
export function isUnanswered(row: LedgerRow): boolean {
  return row.obligation !== null && levelOwesAnswer(row.obligation.level) && row.answer === null;
}

export function ledgerCounts(rows: readonly LedgerRow[]): LedgerCounts {
  return {
    items: rows.length,
    confirmed: rows.filter((r) => r.confirmed).length,
    disputed: rows.filter((r) => r.disputed).length,
    unanswered: rows.filter((r) => isUnanswered(r)).length,
    noReason: rows.reduce(
      (sum, r) => sum + [...r.verdicts.values()].filter((v) => isReasonlessConfirm(v)).length,
      0,
    ),
  };
}

/** Whether any row carries what code checked of it — the ledger's code-check column. */
export function hasCodeChecks(rows: readonly LedgerRow[]): boolean {
  return rows.some(
    (r) =>
      r.codeCheck !== null && (r.codeCheck.verified !== null || r.codeCheck.refusedIn.length > 0),
  );
}

/** Whether the judge read this doer's answers — the ledger's judge column. */
export function hasJudge(doer: LedgerDoer): boolean {
  return (
    doer.validation?.judge !== undefined || (doer.validationRecord?.judge.results.length ?? 0) > 0
  );
}

// ── What the ledger shows (obligation-readability 2.3–2.5) ──────────────────────────────────

/** Which rows the ledger shows: the applicable ones (its default), the not applicable, or all. */
export type ApplicabilityFilter = 'applicable' | 'not_applicable' | 'all';

/**
 * Answered not applicable: its own answer, or its document's row standing for it. A waiver is
 * applicable (the rule applied and was set aside); so is an unanswered row and a guideline nothing
 * is owed on.
 */
export function isNotApplicable(row: LedgerRow): boolean {
  return row.answer?.status === 'not_applicable';
}

/**
 * A row a person has to look at, open on first render: disputed, on the round's failed list
 * (`failed`: the ids the list marks), or unanswered.
 */
export function needsAttention(row: LedgerRow, failed: ReadonlySet<string>): boolean {
  return row.disputed || failed.has(row.id) || isUnanswered(row);
}

// Disputed or on the failed list: shown under every filter, never folded away.
function pinned(row: LedgerRow, failed: ReadonlySet<string>): boolean {
  return row.disputed || failed.has(row.id);
}

export interface ApplicabilityCounts {
  readonly applicable: number;
  readonly notApplicable: number;
  readonly all: number;
}

/** How many rows are applicable and not applicable — over the whole list, whatever is shown. */
export function applicabilityCounts(rows: readonly LedgerRow[]): ApplicabilityCounts {
  const notApplicable = rows.filter((r) => isNotApplicable(r)).length;
  return { applicable: rows.length - notApplicable, notApplicable, all: rows.length };
}

/** The rows one filter shows, in order: a disputed or failed row under every filter. */
export function filterRows(
  rows: readonly LedgerRow[],
  filter: ApplicabilityFilter,
  failed: ReadonlySet<string>,
): LedgerRow[] {
  if (filter === 'all') return [...rows];
  const wanted = filter === 'not_applicable';
  return rows.filter((r) => isNotApplicable(r) === wanted || pinned(r, failed));
}

/** One line of the ledger: a row, or a document answered not applicable as a whole, folded. */
export type LedgerLine =
  | { readonly kind: 'row'; readonly row: LedgerRow }
  | {
      readonly kind: 'fold';
      readonly documentId: string;
      // The document's title as its obligations carry it; null on a record stored before.
      readonly documentTitle: string | null;
      // The document's file as its obligations carry it (conversation-windows-and-detail-level
      // 5.3); a row reads its own as `row.obligation?.documentPath`. Null on an older record.
      readonly documentPath: string | null;
      // Its rows, in list order: each item's id and title, listed when the line is opened.
      readonly rows: readonly LedgerRow[];
      // The document row's reason, said once.
      readonly reason: string | undefined;
    };

// Answered `not_applicable` by its document's row — the row covering every item. Keyed on the
// status: `fromDocument` alone is also a waiver, and a one-obligation document's row.
function documentNotApplicable(row: LedgerRow): boolean {
  return row.obligation !== null && row.answer?.fromDocument === true && isNotApplicable(row);
}

/**
 * The rows as lines, in their order: a document answered not applicable as a whole folds to one
 * line where its first row stood. A disputed or failed item of it stays a row of its own; a
 * document with only one item left to fold keeps it as a row — one line either way.
 */
export function ledgerLines(rows: readonly LedgerRow[], failed: ReadonlySet<string>): LedgerLine[] {
  const folding = new Map<string, LedgerRow[]>();
  for (const row of rows) {
    if (!documentNotApplicable(row) || pinned(row, failed)) continue;
    folding.set(row.documentId, [...(folding.get(row.documentId) ?? []), row]);
  }
  const lines: LedgerLine[] = [];
  const placed = new Set<string>();
  for (const row of rows) {
    const fold = folding.get(row.documentId);
    if (fold === undefined || fold.length < 2 || !fold.includes(row)) {
      lines.push({ kind: 'row', row });
      continue;
    }
    if (placed.has(row.documentId)) continue;
    placed.add(row.documentId);
    const byList = fold.toSorted((a, b) => (a.obligation?.n ?? 0) - (b.obligation?.n ?? 0));
    lines.push({
      kind: 'fold',
      documentId: row.documentId,
      documentTitle:
        fold.find((r) => r.obligation?.documentTitle)?.obligation?.documentTitle ?? null,
      documentPath: fold.find((r) => r.obligation?.documentPath)?.obligation?.documentPath ?? null,
      rows: byList,
      reason: fold[0]?.answer?.reason,
    });
  }
  return lines;
}
