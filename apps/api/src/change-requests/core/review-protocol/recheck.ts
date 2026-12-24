// What a reviewer re-checks under `review-and-ship.recheckScope: failed` — the default since
// verified-review-cycle 5.6 (obligation-list-review-and-scoped-revision 4.3): the confirms an agent
// reviewer carries from earlier rounds of its gate run, so it owes a row only for the rest.
//
// A confirm is carried when THIS reviewer type made it, in THIS gate run, after the gate's last
// verify-only round, as its latest word on the obligation, and nothing it rested on moved since:
//
//   the list      the obligation itself is unchanged: on a change request frozen at
//                 `review-and-ship.tickLapse: obligation` (design-levels-adoption 2.4) the row is
//                 stamped with its obligation's own digest (`obligationDigest`, `extract.ts`: id,
//                 level, text) and the tick carries while the producer's list holds that very
//                 obligation — an added obligation unticks only itself; on one frozen before 2.4
//                 (no stamp), the producer's list digest is the one it attested (`attestedLedgers`)
//                 — an added obligation changes it, and every confirm of that producer lapses
//   the answer    the producer's answer has the digest stamped on the row (`answerDigest`,
//                 `validation-record.ts`: obligation, status, locator)
//   the parts     every part of the producer's own delivery the row and the answer cite has the
//                 digest stamped on the row (`citedParts`, `checkpoint.ts` `partDigest` — the
//                 checkpoint's own, verified-review-cycle 5.6). A locator into a document the
//                 reviewed delivery rendered (`ReviewedDelivery.documents`) names the parts its doer
//                 adapter says it names (`partsAt`, through `partsNamedBy`): `detailed-design.md#Side
//                 effects` rests on `narrative side-effects`, not on the whole document, so an edit
//                 of another part leaves it standing. A cited claim (verified-review-cycle 1.4) rests
//                 on its part, `claim <id>` — the reviewed delivery's, else the claim as its producer
//                 states it (`AttestedProducer.claims`) — and on the files its verdict read
//                 (`claimVerdicts`' `reads`), as cited files; a claim no producer states is never
//                 carried
//   the files     every other file cited — code, another producer's document, the producer's own
//                 document cited whole or at a place no part of it holds — has the content digest
//                 stamped on the row at attest time (`citedFiles`); a file that could not be read
//                 never matches
//   the bounds    the producer's revise touched no part outside its failed list that the
//                 obligation cites (`reowedObligationIds`, 3.4)
//
// An answer that cites nothing in the producer's own document rests on its files alone, as before
// 5.6. Without a reviewed delivery (none in the gate, a history not read) nothing is read as a
// part: every cite is its file. A row stamped before 5.6 carries no `citedParts`; its document is
// one of its `citedFiles`, compared whole, as it was stamped.
//
// "This gate run" is the gate's deliveries since its last restart: a delivery opens a new run
// when the run already holds one at a later cycle (a park resume and a redo restart the gate at
// cycle 1), or one of its own type at the same cycle or later (a park resume in cycle 1). A level
// change is a new reviewer type, which holds no confirms of its own; a tick bound to its obligation
// is also bound to the level its reviewer was told (`inputData.parameters.assuranceLevel`): it
// carries only at that level, and settles a later gate's item only at that level or below
// (`settled-upstream.ts`) — an L1 tick never stands in for an L3 review. A verify-only round — the
// reviewers were skipped because verification failed — shows on the raw records as a doer
// delivery whose execute input carried a verifier entry; no confirm made before it carries.
//
// Stamped at attest time on each confirm row of an agent reviewer built for `failed` (the engine
// reads the cited files; `withRecheckStamps` writes them); a row without the stamps — a person's,
// a run under `all`, a record from before — is never carried. What is carried is stamped on the
// reviewer's output as `carriedConfirms` (`carriedConfirmsField`, `obligations.ts` `outputOf`).
//
// PURE: the deliveries, the producers, the reviewed delivery and the file digests are handed in.
// Reads only the thread-free delivery reader (`deliveries.ts`).

import type { ObligationAnswer, UpstreamConformance } from '@rogo/api-schemas';
import { readReviewerVerdict } from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type {
  AttestationGateContext,
  AttestedProducer,
  CarriedConfirm,
  ConfirmCitation,
  ProducerAnswer,
} from '../../../governance/core/obligation-ledger/attestation-rule.js';
import {
  confirmCitations,
  owedAttestations,
  producerAnswerOf,
  reowedObligationIds,
} from '../../../governance/core/obligation-ledger/attestation-rule.js';
import { parseStepKey } from '../deliverables/layout.js';
import type { StructuredOutput } from '../domain/activity-output.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import { toldAssuranceLevel } from '../domain/assurance-level.js';
import { answerDigest, excerptDigest } from '../structured-contract/validation-record.js';
import type { ReviewedDelivery } from './adapter.js';
import {
  CARRIED_CONFIRMS_KEY,
  claimOfPart,
  claimPartOf,
  deliveredPartsOf,
  partDigest,
} from './checkpoint.js';
import { closedRowsIn } from './closed-row-read.js';
import type { GateDelivery } from './deliveries.js';
import type { FailedEntry } from './failed-list.js';
import { outstandingFindings } from './finding-decisions.js';
import { partsNamedBy, targetsBind } from './finding-target.js';
import { failedListIn } from './revise-run.js';

export type { CarriedConfirm } from '../../../governance/core/obligation-ledger/attestation-rule.js';

// One file a confirm rests on, and its content digest when the row was stamped; null when it
// could not be read then — such a row is never carried.
export interface CitedFileDigest {
  path: string;
  digest: string | null;
}

// One part of a producer's delivery a confirm rests on (verified-review-cycle 5.6), and its digest
// when the row was stamped (`partDigest`); null when the delivery had no such part then.
export interface CitedPartDigest {
  producer: string;
  part: string;
  digest: string | null;
}

// What a confirm row is stamped with at attest time. `citedParts` absent: it rests on no part.
// `obligationDigest` (design-levels-adoption 2.4): the obligation's own digest on its producer's
// list then — stamped for a change request frozen at `review-and-ship.tickLapse: obligation`
// only; absent, the tick is bound to the producer's list digest instead.
export interface RecheckStamp {
  answerDigest: string;
  citedFiles: CitedFileDigest[];
  citedParts?: CitedPartDigest[];
  obligationDigest?: string;
}

// How a confirm is bound when it is stamped: `obligation` — to its obligation's own digest (the
// contract's `tickLapse`, 2.4). Absent: to its producer's list digest.
export interface StampBinding {
  tickLapse?: 'obligation' | undefined;
}

// What a tick is compared with besides what it rests on (2.3): the level the run now was told —
// a tick bound to its obligation carries at that level only — and, for an upstream gate's tick,
// that it settles a later gate's item (at that level or below). Ticks bound to the list digest
// keep the rule before 2.4: no level is compared.
export interface TickBinding {
  level?: AssuranceLevel | null | undefined;
  upstream?: boolean;
}

// What the parts a confirm rests on are read from: the doer delivery the reviewer reviews
// (`ReviewProtocolGateContext.reviewed`). Absent: no part is read — every cite is its file.
export interface PartSources {
  reviewed?: ReviewedDelivery | undefined;
}

// The producers and what a confirm's parts are read through.
type RestingContext = Pick<AttestationGateContext, 'producers'>;

/** The content digest a cited file is compared by (`excerptDigest`); null for bytes not read. */
export function fileDigestOf(content: string | null | undefined): string | null {
  return typeof content === 'string' ? excerptDigest(content) : null;
}

// ── at attest time ──────────────────────────────────────────────────────────

/**
 * The files the rows' confirms rest on, each once — what the engine reads to stamp them. A cite
 * resolved to a part of the reviewed delivery is no file to read (`sources`).
 */
export function recheckReadsOf(
  rows: readonly UpstreamConformance[],
  ctx: RestingContext,
  sources: PartSources = {},
): string[] {
  const producers = byType(ctx.producers);
  const paths = new Set<string>();
  for (const row of rows) {
    for (const path of restingOf(row, producers, sources)?.paths ?? []) paths.add(path);
  }
  return [...paths];
}

/**
 * A reviewer's stamped attestation rows — `attestations.upstreamConformance` through the reader,
 * either layout — or null when it stamped none (rows only its payload holds are no stamped rows).
 */
export function stampedAttestationRowsOf(output: unknown): readonly unknown[] | null {
  return stampedRowsOf(readReviewerVerdict(output));
}

function stampedRowsOf(verdict: ReturnType<typeof readReviewerVerdict>): readonly unknown[] | null {
  return verdict.read.upstreamConformanceSource === 'stamped'
    ? verdict.attestations.upstreamConformance
    : null;
}

/**
 * The output with each confirm row of its `upstreamConformance` stamped with what a later round
 * compares (`answerDigest`, `citedFiles`, `citedParts`), the files' digests from `digests` (path →
 * digest, null when not read), the parts' from the reviewed delivery (`sources`). A dispute, a row
 * of a producer without a list, or a confirm resting on a place that cannot be named is left as it
 * was. No rows: the output itself. Bound to the obligation (`binding.tickLapse`, 2.4): each
 * stamp also holds the obligation's own digest (`obligationDigest`). For a flat output (a record
 * in the delivery layout takes `recheckStampedRows` through its writer, `recheck-run.ts`).
 */
export function withRecheckStamps(
  output: StructuredOutput,
  ctx: RestingContext,
  digests: ReadonlyMap<string, string | null>,
  sources: PartSources = {},
  binding: StampBinding = {},
): StructuredOutput {
  const rows = stampedAttestationRowsOf(output);
  if (rows === null) return output;
  return {
    ...output,
    upstreamConformance: recheckStampedRows(rows, ctx, digests, sources, binding),
  };
}

/** Each confirm row of `rows` stamped as `withRecheckStamps` stamps it; every other row as it is. */
export function recheckStampedRows(
  rows: readonly unknown[],
  ctx: RestingContext,
  digests: ReadonlyMap<string, string | null>,
  sources: PartSources = {},
  binding: StampBinding = {},
): unknown[] {
  const producers = byType(ctx.producers);
  return rows.map((row: unknown) => {
    const parsed = attestationRowOf(row);
    const resting = parsed === null ? null : restingOf(parsed, producers, sources);
    if (resting === null) return row;
    const stamp: RecheckStamp = {
      answerDigest: resting.answerDigest,
      citedFiles: resting.paths.map((path) => ({ path, digest: digests.get(path) ?? null })),
      ...(resting.parts.length > 0 && {
        citedParts: resting.parts.map((ref) => ({
          ...ref,
          digest: partDigestNow(ref, producers, sources),
        })),
      }),
      ...(binding.tickLapse === 'obligation' && { obligationDigest: resting.obligationDigest }),
    };
    return { ...(row as Record<string, unknown>), ...stamp };
  });
}

// ── at the next round ───────────────────────────────────────────────────────

export interface CarryInput {
  findingProtocol?: 2;
  // This run: its reviewer type and its step key (`<gate>--<type>/cycle-<n>`). No step key: the
  // ticks of that reviewer type as the gate run stands — what a later gate reads of an upstream
  // gate (`settled-upstream.ts`), which this run does not restart.
  activityType: string;
  stepKey?: string;
  // The gate's deliveries before this run, in finish order (`gateDeliveriesOf`).
  deliveries: readonly Pick<GateDelivery, 'record' | 'entry'>[];
}

// A confirm that may carry: the latest word of this reviewer type on the obligation in this gate
// run, a confirm, stamped.
export interface CarryCandidate extends RecheckStamp {
  citedParts: CitedPartDigest[];
  producer: string;
  obligationId: string;
  fromRecordId: string;
  round: number;
  // The producer list digest the confirm's review attested; null when it attested none (a tick
  // bound to its obligation needs none).
  ledgerDigest: string | null;
  // The level the confirm's reviewer was told; null when it was told none.
  assuranceLevel: AssuranceLevel | null;
}

/** The confirms this run may carry, before what they rest on is compared with now. */
export function carryCandidatesOf(input: CarryInput): CarryCandidate[] {
  const run = gateRunOf(input);
  const cutoff =
    input.findingProtocol === 2
      ? -1
      : run.findLastIndex(
          (delivery) =>
            delivery.entry.side === 'doer' &&
            failedListIn(delivery.record.inputData).some((entry) => entry.source === 'verifier'),
        );
  const latest = new Map<string, CarryCandidate | null>();
  let outstanding: FailedEntry[] = [];
  for (const delivery of run.slice(cutoff + 1)) {
    if (delivery.entry.side !== 'reviewer') {
      outstanding = outstandingFindings(outstanding, failedListIn(delivery.record.inputData), []);
      continue;
    }
    if (delivery.record.activityType !== input.activityType) continue;
    // Its stamped rows and the digests it attested, through the reader: a record in the delivery
    // layout keeps them under `attestations` (plan-review-on-the-shared-doer-reviewer-base 2.6),
    // one from before at the top level.
    const verdict = readReviewerVerdict(delivery.record.outputData ?? {});
    outstanding = outstandingFindings(outstanding, verdict.failedList ?? [], [
      { reviewer: input.activityType, rows: closedRowsIn(verdict.read.payloads.verdictFirst) },
    ]);
    const made: TickMade = {
      recordId: delivery.record.id,
      round: cycleOf(delivery.record.inputData) ?? 0,
      ledgers: verdict.attestations.attestedLedgers,
      assuranceLevel: toldLevelOf(delivery.record.inputData),
    };
    for (const raw of stampedRowsOf(verdict) ?? []) {
      const row = attestationRowOf(raw);
      if (row?.obligationId === undefined) continue;
      latest.set(
        keyOf(row.activityType, row.obligationId),
        tickOf(row, row.obligationId, raw, made),
      );
    }
  }
  for (const finding of outstanding)
    if (
      finding.source === 'reviewer' &&
      finding.reviewer === input.activityType &&
      finding.obligationId !== null
    )
      latest.delete(keyOf(finding.producer, finding.obligationId));
  return [...latest.values()].filter((entry): entry is CarryCandidate => entry !== null);
}

// Where a reviewer's rows were made: its delivery, its round, the list digests it attested and
// the level it was told.
interface TickMade {
  recordId: string;
  round: number;
  ledgers: Record<string, unknown> | null;
  assuranceLevel: AssuranceLevel | null;
}

// A row as a tick: a stamped confirm bound to its obligation's digest or to its producer's list
// digest; null for a dispute, an unstamped row, or one bound to neither.
function tickOf(
  row: UpstreamConformance,
  obligationId: string,
  raw: unknown,
  made: TickMade,
): CarryCandidate | null {
  const stamp = stampOf(raw);
  if (row.assessment !== 'confirmed' || stamp === null) return null;
  const listDigest = made.ledgers?.[row.activityType];
  const ledgerDigest = typeof listDigest === 'string' ? listDigest : null;
  if (stamp.obligationDigest === undefined && ledgerDigest === null) return null;
  return {
    producer: row.activityType,
    obligationId,
    fromRecordId: made.recordId,
    round: made.round,
    ledgerDigest,
    assuranceLevel: made.assuranceLevel,
    ...stamp,
  };
}

/** Every file the candidates rest on, each once — what the engine reads now. */
export function carryReadsOf(candidates: readonly CarryCandidate[]): string[] {
  return [...new Set(candidates.flatMap((entry) => entry.citedFiles.map((file) => file.path)))];
}

/**
 * The candidates that carry: on the obligation (or, stamped before 2.4, the list) and the answer
 * they were made on, owed by this reviewer now, inside the producer's failed bounds, every cited
 * file unchanged (`digests`: path → its digest now, null when it could not be read), every cited
 * part unchanged in the delivery reviewed now (`sources`) and — bound to its obligation — at the
 * level `binding` says.
 */
export function carriedConfirmsOf(
  candidates: readonly CarryCandidate[],
  ctx: AttestationGateContext,
  digests: ReadonlyMap<string, string | null>,
  sources: PartSources = {},
  binding: TickBinding = {},
): CarriedConfirm[] {
  const producers = byType(ctx.producers);
  const owed = new Set(owedAttestations(ctx).map((item) => keyOf(item.activityType, item.id)));
  const reowed = new Map(
    ctx.producers.map((producer) => [
      producer.activityType,
      new Set(reowedObligationIds(producer)),
    ]),
  );
  return candidates.flatMap((entry): CarriedConfirm[] => {
    const producer = producers.get(entry.producer);
    if (producer === undefined || !onTheList(entry, producer)) return [];
    if (!atTheLevel(entry, binding)) return [];
    if (!owed.has(keyOf(entry.producer, entry.obligationId))) return [];
    if (reowed.get(entry.producer)?.has(entry.obligationId) === true) return [];
    const answer = producerAnswerOf(producer, {
      activityType: entry.producer,
      obligationId: entry.obligationId,
      documentId: documentIdOf(entry.obligationId),
      assessment: 'confirmed',
    });
    if (answer?.status == null) return [];
    if (digestOfAnswer(entry.obligationId, answer) !== entry.answerDigest) return [];
    const filesUnchanged = entry.citedFiles.every(
      (file) => file.digest !== null && digests.get(file.path) === file.digest,
    );
    if (!filesUnchanged) return [];
    const partsUnchanged = entry.citedParts.every(
      (part) => part.digest !== null && partDigestNow(part, producers, sources) === part.digest,
    );
    if (!partsUnchanged) return [];
    return [
      {
        producer: entry.producer,
        obligationId: entry.obligationId,
        fromRecordId: entry.fromRecordId,
        round: entry.round,
      },
    ];
  });
}

/**
 * `carriedConfirms` for a reviewer's output: the confirms it carried and did not attest again in
 * its own rows. Absent (`{}`) when it carried none.
 */
export function carriedConfirmsField(
  carried: readonly CarriedConfirm[] | undefined,
  rows: readonly UpstreamConformance[],
): { carriedConfirms?: CarriedConfirm[] } {
  if (carried === undefined || carried.length === 0) return {};
  const attested = new Set(
    rows.flatMap((row) =>
      row.obligationId === undefined ? [] : [keyOf(row.activityType, row.obligationId)],
    ),
  );
  return {
    [CARRIED_CONFIRMS_KEY]: carried.filter(
      (entry) => !attested.has(keyOf(entry.producer, entry.obligationId)),
    ),
  };
}

// ── the gate run ────────────────────────────────────────────────────────────

/**
 * The deliveries of this run's gate run: those after the gate's last restart, the run itself
 * counted as the next delivery (a run that restarts the gate carries nothing). No step key: the
 * gate run as it stands, no run counted.
 */
export function gateRunOf<T extends Pick<GateDelivery, 'record'>>(input: {
  activityType: string;
  stepKey?: string;
  deliveries: readonly T[];
}): T[] {
  let start = 0;
  let seen: { type: string; cycle: number }[] = [];
  const at = (type: string, cycle: number | null, index: number): void => {
    if (cycle === null) return;
    const restarts = seen.some(
      (earlier) => earlier.cycle > cycle || (earlier.type === type && earlier.cycle >= cycle),
    );
    if (restarts) {
      start = index;
      seen = [];
    }
    seen.push({ type, cycle });
  };
  input.deliveries.forEach((delivery, index) => {
    at(delivery.record.activityType, cycleOf(delivery.record.inputData), index);
  });
  if (input.stepKey !== undefined) {
    at(input.activityType, parseStepKey(input.stepKey)?.cycle ?? null, input.deliveries.length);
  }
  return input.deliveries.slice(start);
}

// ── helpers ─────────────────────────────────────────────────────────────────

// Whether what a tick is bound to on its producer's list is unchanged: its obligation's own digest
// (2.4), else — stamped before 2.4 — the whole list's.
function onTheList(entry: CarryCandidate, producer: AttestedProducer): boolean {
  if (entry.obligationDigest === undefined) {
    return entry.ledgerDigest !== null && producer.ledger?.digest === entry.ledgerDigest;
  }
  const obligation = producer.ledger?.obligations.find((item) => item.id === entry.obligationId);
  return obligation?.digest === entry.obligationDigest;
}

// Whether a tick bound to its obligation stands at the level the run was told: the same level
// within its gate, that level or above for an upstream gate's. A level either side was not told
// is no difference; a tick bound to the list digest compares none (the rule before 2.4).
function atTheLevel(entry: CarryCandidate, binding: TickBinding): boolean {
  if (entry.obligationDigest === undefined) return true;
  const level = binding.level ?? null;
  if (level === null || entry.assuranceLevel === null) return true;
  return binding.upstream === true ? entry.assuranceLevel >= level : entry.assuranceLevel === level;
}

// The level a record's run was told (`inputData.parameters.assuranceLevel`); null when none.
function toldLevelOf(inputData: Readonly<Record<string, unknown>> | null): AssuranceLevel | null {
  const parameters = recordOf(inputData?.['parameters']);
  return parameters === null ? null : toldAssuranceLevel(parameters);
}

// One part of a producer's delivery.
interface PartRef {
  producer: string;
  part: string;
}

// What a confirm rests on now: the digest of the producer's answer, the files it cites and the
// parts of the producer's own delivery it cites. Null for a dispute, a row naming no obligation of
// a producer with a list, an answer not given, a place that cannot be named, or a claim no
// producer states.
function restingOf(
  row: UpstreamConformance,
  producers: ReadonlyMap<string, AttestedProducer>,
  sources: PartSources,
): { answerDigest: string; obligationDigest: string; paths: string[]; parts: PartRef[] } | null {
  if (row.assessment !== 'confirmed' || row.obligationId === undefined) return null;
  const producer = producers.get(row.activityType);
  if (producer?.ledger == null) return null;
  const obligation = producer.ledger.obligations.find((item) => item.id === row.obligationId);
  if (obligation === undefined) return null;
  const answer = producerAnswerOf(producer, row);
  if (answer?.status == null) return null;
  const citations = confirmCitations(row, answer);
  if (citations === null) return null;
  const resting: RestingOn = { paths: new Set(), parts: new Map() };
  for (const citation of citations) {
    if (!restOn(resting, citation, row.activityType, producers, sources)) return null;
  }
  return {
    answerDigest: digestOfAnswer(row.obligationId, answer),
    obligationDigest: obligation.digest,
    paths: [...resting.paths].toSorted((a, b) => a.localeCompare(b)),
    parts: [...resting.parts.values()].toSorted((a, b) => partKeyOf(a).localeCompare(partKeyOf(b))),
  };
}

// What a confirm rests on, gathered citation by citation: files by path, parts by key.
interface RestingOn {
  paths: Set<string>;
  parts: Map<string, PartRef>;
}

// Adds what one citation rests on; false for a claim no producer states.
function restOn(
  resting: RestingOn,
  citation: ConfirmCitation,
  producer: string,
  producers: ReadonlyMap<string, AttestedProducer>,
  sources: PartSources,
): boolean {
  const addPart = (ref: PartRef): void => {
    resting.parts.set(partKeyOf(ref), ref);
  };
  if (citation.kind === 'claim') {
    const ref = { producer: citation.producer, part: claimPartOf(citation.claimId) };
    if (partValueOf(ref, producers, sources) === undefined) return false;
    addPart(ref);
    for (const path of verdictReadsOf(producers.get(citation.producer), citation.claimId)) {
      resting.paths.add(path);
    }
    return true;
  }
  const named = ownPartsAt(citation, producer, sources.reviewed);
  if (named.length === 0) resting.paths.add(citation.path);
  for (const part of named) addPart({ producer, part });
  return true;
}

// The parts of `producer`'s own delivery a cited file names: a locator into a document the reviewed
// delivery rendered, resolved by its doer adapter. `[]` — read as the file — for another producer,
// a document it did not render (code, another producer's), a doer that names no parts, or a place
// no part of it holds (the document cited whole).
function ownPartsAt(
  citation: Extract<ConfirmCitation, { kind: 'file' }>,
  producer: string,
  reviewed: ReviewedDelivery | undefined,
): string[] {
  if (reviewed?.activityType !== producer || !targetsBind(reviewed)) return [];
  const path = repoPathOf(citation.path);
  if (!(reviewed.documents ?? []).some((document) => repoPathOf(document) === path)) return [];
  return partsNamedBy(citation.locator, reviewed);
}

// A part's value now: the reviewed delivery's part when it is that producer's (its doer adapter
// naming its parts); else, for a claim, the claim as its producer states it. Undefined: no such
// part.
function partValueOf(
  ref: PartRef,
  producers: ReadonlyMap<string, AttestedProducer>,
  sources: PartSources,
): { value: unknown } | undefined {
  const { reviewed } = sources;
  if (reviewed?.activityType === ref.producer && targetsBind(reviewed)) {
    const found = deliveredPartsOf(reviewed.adapter, reviewed.payload).parts.find(
      (delivered) => delivered.part === ref.part,
    );
    return found === undefined ? undefined : { value: found.value };
  }
  const claimId = claimOfPart(ref.part);
  if (claimId === null) return undefined;
  const claim = producers
    .get(ref.producer)
    ?.claims?.find((stated) => stated.id.toLowerCase() === claimId);
  return claim === undefined ? undefined : { value: claim };
}

// A part's digest now; null when the delivery has no such part.
function partDigestNow(
  ref: PartRef,
  producers: ReadonlyMap<string, AttestedProducer>,
  sources: PartSources,
): string | null {
  const found = partValueOf(ref, producers, sources);
  return found === undefined ? null : partDigest(found.value);
}

// The files the producer's latest verdict on a claim read (`claimVerdicts`' `reads`), each once;
// none without a verdict.
function verdictReadsOf(producer: AttestedProducer | undefined, claimId: string): string[] {
  const verdict = producer?.claimVerdicts?.findLast(
    (candidate) => candidate.claimId.toLowerCase() === claimId,
  );
  return [...new Set((verdict?.reads ?? []).map((read) => repoPathOf(read.path)))];
}

function partKeyOf(ref: PartRef): string {
  return `${ref.producer}\u0000${ref.part}`;
}

function repoPathOf(path: string): string {
  return normalizeRepoPath(path) ?? path.trim();
}

// The answer's digest as the judge's record keys it (`answerDigest`: obligation, status, locator,
// and any further `locators`). A row answered whole may say `waived`, a status no item takes; the
// digest reads it the same.
function digestOfAnswer(obligationId: string, answer: ProducerAnswer): string {
  const item = {
    n: 1,
    status: answer.status as ObligationAnswer['status'],
    ...(answer.locator !== null && { locator: answer.locator }),
    ...(answer.locators !== undefined && { locators: answer.locators }),
  };
  return answerDigest(obligationId, item);
}

// A row's stamp; null when it carries none, or one that does not read whole. `citedParts` absent
// (a stamp from before 5.6, or one resting on no part): none.
function stampOf(raw: unknown): (RecheckStamp & { citedParts: CitedPartDigest[] }) | null {
  const fields = recordOf(raw);
  const digest = fields?.['answerDigest'];
  const files = fields?.['citedFiles'];
  const parts = fields?.['citedParts'] ?? [];
  if (typeof digest !== 'string' || !Array.isArray(files) || !Array.isArray(parts)) return null;
  const citedFiles = files.flatMap((file: unknown): CitedFileDigest[] => {
    const entry = recordOf(file);
    const path = entry?.['path'];
    const fileDigest = entry?.['digest'];
    return typeof path === 'string' && (typeof fileDigest === 'string' || fileDigest === null)
      ? [{ path, digest: fileDigest }]
      : [];
  });
  const citedParts = parts.flatMap((part: unknown): CitedPartDigest[] => {
    const entry = recordOf(part);
    const producer = entry?.['producer'];
    const name = entry?.['part'];
    const partDigestThen = entry?.['digest'];
    return typeof producer === 'string' &&
      typeof name === 'string' &&
      (typeof partDigestThen === 'string' || partDigestThen === null)
      ? [{ producer, part: name, digest: partDigestThen }]
      : [];
  });
  const obligationDigest = fields?.['obligationDigest'];
  if (obligationDigest !== undefined && typeof obligationDigest !== 'string') return null;
  return citedFiles.length === files.length && citedParts.length === parts.length
    ? {
        answerDigest: digest,
        citedFiles,
        citedParts,
        ...(obligationDigest !== undefined && { obligationDigest }),
      }
    : null;
}

// A stored or hoisted attestation row, read loosely; null when it is not one.
function attestationRowOf(raw: unknown): UpstreamConformance | null {
  const fields = recordOf(raw);
  if (fields === null) return null;
  const { activityType, documentId, obligationId, assessment, locator } = fields;
  if (typeof activityType !== 'string' || typeof documentId !== 'string') return null;
  if (assessment !== 'confirmed' && assessment !== 'disputed') return null;
  return {
    activityType,
    documentId,
    assessment,
    ...(typeof obligationId === 'string' && { obligationId }),
    ...(typeof locator === 'string' && { locator }),
  };
}

function cycleOf(inputData: Readonly<Record<string, unknown>> | null): number | null {
  const stepKey = inputData?.['stepKey'];
  return typeof stepKey === 'string' ? (parseStepKey(stepKey)?.cycle ?? null) : null;
}

function documentIdOf(obligationId: string): string {
  const hash = obligationId.lastIndexOf('#');
  return hash === -1 ? obligationId : obligationId.slice(0, hash);
}

function byType(producers: readonly AttestedProducer[]): Map<string, AttestedProducer> {
  return new Map(producers.map((producer) => [producer.activityType, producer]));
}

function keyOf(producer: string, obligationId: string): string {
  return `${producer}/${obligationId}`;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
