// The gate's deliveries and rounds (design-review-convergence 8.1; obligation-list-review 3.7) —
// what a gate's doer and reviewers delivered, read from the change request's activity records in
// the order they finished, through each record's own contract's adapter, and the round each
// belongs to. PURE: the records and the contract lookup are handed in.
//
// The reader the review threads were folded from, kept when they went (obligation-list-review-and-
// scoped-revision 5.4): it needs of a contract's adapter only its side and, for a reviewer, its
// findings and attestations (`DeliveryReader`); every adapter (`adapter.ts`) is one. A stored
// payload's `replies` and `closes` still parse, through its contract's stored schema, and are not
// read.
//
// A record counts when it succeeded, is not a panel member's (its consolidator's output is the
// type's), names a contract that declares the protocol, and its payload still reads with that
// contract's stored schema. The run being judged is left out by its record id: its submission is
// what the rules judge, never part of what it is judged against. So is a reviewer's provisional
// verdict a later re-run of it superseded (`supersedesRecordId`, 8.4) — a past CR's: the question
// round that wrote them is gone (obligation-list-review-and-scoped-revision 5.3).
//
// A panel member's record is no delivery, but its attestation rows are kept
// (in-session-doer-validation 7.2): on its consolidator's delivery, the members its
// `inputData.panel.memberRecordIds` names. A member counts only through a consolidator that
// delivered.

import type {
  Claim,
  FindingConfidence,
  FindingRelevance,
  ReviewCommentKind,
} from '@rogo/api-schemas';
import { SUPERSEDES_RECORD_PARAMETER } from '@rogo/api-schemas';

import { parseMemberStepId, parseStepKey } from '../deliverables/layout.js';
import { readDelivery } from '../doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { GatePosition } from '../gate-history/gate.js';
import { gatePositionOf } from '../gate-history/gate.js';

// Who delivered: the activity type, and its panel member key when a member's own run delivered it
// (null for a single reviewer, a consolidator and a doer).
export interface ReviewerRef {
  activityType: string;
  memberKey: string | null;
}

// One finding of a review, as its contract adapts it.
export interface ProtocolFinding {
  relevance?: FindingRelevance;
  reopens?: string;
  predecessor?: string;
  files?: readonly string[];
  // Its id in its own payload (`c1`, `f2`, `i3`).
  id: string;
  obligationId?: string;
  // The producer whose list carries `obligationId` — its activity type, as an attestation row
  // names it. Set where the reviewer named it; needed only where the id is on more than one list
  // it attests (a code review attests the design's, the plan's and the developer's).
  activityType?: string;
  // The comment's kind where its contract has one (a design or plan review's `must_fix`,
  // `question`, `suggestion` — obligation-list-review 1.2); absent where the contract weighs a
  // finding by severity instead (a code review, a final review).
  kind?: ReviewCommentKind;
  // Where it points, as written (`design#approach`, `P2`, `src/a.ts:14`); null when nowhere.
  anchor: string | null;
  // What it says, on one line.
  text: string;
  // Whether its contract counts it as blocking.
  blocking: boolean;
  toHold?: string;
  confidence?: FindingConfidence;
  outOfScope?: boolean;
  // The one part of the reviewed delivery it is about, as the reviewer wrote it (its `target`,
  // verified-review-cycle 5.2); resolved against that delivery's parts by `finding-target.ts`.
  // Absent: the reviewer named none — its anchor may still name one part.
  target?: string;
  // Kept as an escape (verified-review-cycle 5.7, `escape-rule.ts`): a finding refused as blocking
  // on a part that did not change since the reviewer's last verdict. Never blocking.
  escaped?: true;
}

// A reviewer's attestation of one obligation, as the conflict check reads it. Keyed by the
// producer AND the obligation (in-session-doer-validation 9.2): a code review attests the
// design's, the plan's and the developer's lists, and the design's `#9` is not the developer's.
export interface ProtocolAttestation {
  // The producer whose list carries the obligation — its prior-output key, as the row names it.
  activityType: string;
  obligationId: string;
  assessment: 'confirmed' | 'disputed';
}

// What the reader needs of a contract's adapter: its side, and — a reviewer's — where its payload
// carries its findings and attestations. The adapters (`adapter.ts`) extend these.
// A doer's reader says its side, and the claims its delivery states: `TPayload` is what its
// adapter (`adapter.ts`) reads.
export interface DoerDeliveryReader<TPayload> {
  side: 'doer';
  // The claims its delivery states about what exists (verified-review-cycle 1.2): the typed
  // statements of current behaviour the verifier checks. Absent or `[]`: it states none — every
  // doer that has not adopted claims. Read through `claimsOf` (`adapter.ts`), never by a field.
  claimsOf?(payload: TPayload): readonly Claim[];
}

export interface ReviewerDeliveryReader<TPayload> {
  side: 'reviewer';
  findingsOf(payload: TPayload): readonly ProtocolFinding[];
  attestationsOf(payload: TPayload): readonly ProtocolAttestation[];
}

export type DeliveryReader<TPayload = unknown> =
  | DoerDeliveryReader<TPayload>
  | ReviewerDeliveryReader<TPayload>;

// One delivery of the gate, as its contract's adapter reads it.
export type ProtocolEntry =
  | { side: 'doer'; author: ReviewerRef }
  | {
      side: 'reviewer';
      author: ReviewerRef;
      findings: readonly ProtocolFinding[];
      attestations: readonly ProtocolAttestation[];
    };

// What the reader needs of a contract: how to read its stored payload, and its adapter.
export interface ProtocolContract<TReader extends DeliveryReader = DeliveryReader> {
  readPayload(payload: unknown, revision?: 2): unknown;
  reviewProtocol: TReader;
}

// A contract by its registered id; null for one that is unknown or declares no protocol.
export type ProtocolContractLookup<TReader extends DeliveryReader = DeliveryReader> = (
  contractId: string,
) => ProtocolContract<TReader> | null;

export type GateRecord = Pick<
  ActivityRecordRow,
  'id' | 'activityType' | 'status' | 'inputData' | 'outputData' | 'completedAt' | 'createdAt'
> & { phaseId?: string | null };

// One delivery of the gate with what it was read from: its record, its contract and its payload
// as that contract's stored schema reads it — what a reader needs beyond the entry (the doer's
// decisions, what changed between two of its deliveries, the list it answered).
export interface GateDelivery<TReader extends DeliveryReader = DeliveryReader> {
  record: GateRecord;
  contract: ProtocolContract<TReader>;
  payload: unknown;
  entry: ProtocolEntry;
  // A consolidator's: its members' attestation rows, in the panel's order. Empty for any other.
  members: PanelMemberRows[];
}

// One panel member's attestation rows, as its contract's adapter reads them.
export interface PanelMemberRows {
  // The member: its activity type and its key (`memberKey` set).
  author: ReviewerRef;
  attestations: ProtocolAttestation[];
}

/** The gate step this run sits in, or null when it sits in none that cycles. */
export function protocolPositionOf(
  stepKey: string,
  activityType: string,
  definition?: DefinitionSnapshot | null,
): GatePosition | null {
  return gatePositionOf(stepKey, activityType, definition);
}

/** The run's reviewer identity: its activity type, and its member key on a member's own run. */
export function runRefOf(stepKey: string, activityType: string): ReviewerRef {
  const key = parseStepKey(stepKey);
  const member = key === null ? null : parseMemberStepId(key.stepId);
  return { activityType, memberKey: member?.key ?? null };
}

/** The gate's deliveries, in the order they finished, `excludeRecordId` left out. */
export function gateDeliveriesOf<TReader extends DeliveryReader>(
  records: readonly GateRecord[],
  position: GatePosition,
  lookup: ProtocolContractLookup<TReader>,
  excludeRecordId: string | null,
): GateDelivery<TReader>[] {
  const steps = gateStepIds(position);
  // Past records only: the questions round is retired, so no verdict is provisional any more. A
  // CR recorded before then may hold a reviewer's verdict given before its questions were
  // answered; the re-run that was given the answers named it (8.4), and only the re-run counts.
  const superseded = supersededRecordIds(records);
  const byId = new Map(records.map((record) => [record.id, record]));
  return records
    .filter((record) => record.id !== excludeRecordId && record.status === 'success')
    .filter((record) => !superseded.has(record.id))
    .filter((record) => !isMember(record) && steps.has(stepIdOf(record) ?? ''))
    .toSorted(byFinish)
    .flatMap((record) => {
      const delivery = deliveryOf(record, lookup);
      if (delivery === null) return [];
      return [{ ...delivery, members: panelMembersOf(record, byId, lookup, excludeRecordId) }];
    });
}

/**
 * Every accepted delivery of one doer on the change request — any step, any phase — in the order
 * they finished, `excludeRecordId` left out: what a revise at change-request scope reads its base
 * from when its own gate holds none (final-review-sends-fixes-to-developer 2.2). A record counts as
 * a gate delivery does (`gateDeliveriesOf`): it succeeded, is not superseded nor a panel member's,
 * and its payload still reads with its own contract's stored schema — and reads as a doer's.
 */
export function doerDeliveriesOf<TReader extends DeliveryReader>(
  records: readonly GateRecord[],
  activityType: string,
  lookup: ProtocolContractLookup<TReader>,
  excludeRecordId: string | null,
): GateDelivery<TReader>[] {
  const superseded = supersededRecordIds(records);
  return records
    .filter((record) => record.id !== excludeRecordId && record.status === 'success')
    .filter((record) => record.activityType === activityType && !superseded.has(record.id))
    .filter((record) => !isMember(record))
    .toSorted(byFinish)
    .flatMap((record) => {
      const delivery = deliveryOf(record, lookup);
      return delivery?.entry.side === 'doer' ? [{ ...delivery, members: [] }] : [];
    });
}

/**
 * One record as a gate delivery, read through its own contract's adapter, as `gateDeliveriesOf`
 * reads each (no panel members): null when it holds no output, or its payload does not read with
 * its contract's stored schema. Its status and step are the caller's to check.
 */
export function adaptedDeliveryOf<TReader extends DeliveryReader>(
  record: GateRecord,
  lookup: ProtocolContractLookup<TReader>,
): GateDelivery<TReader> | null {
  const delivery = deliveryOf(record, lookup);
  return delivery === null ? null : { ...delivery, members: [] };
}

/** One accepted submission as the reader reads it, through its contract's adapter. */
export function protocolEntryOf<TPayload>(
  adapter: DeliveryReader<TPayload>,
  payload: TPayload,
  author: ReviewerRef,
): ProtocolEntry {
  if (adapter.side === 'doer') return { side: 'doer', author };
  return {
    side: 'reviewer',
    author,
    findings: adapter.findingsOf(payload),
    attestations: adapter.attestationsOf(payload),
  };
}

/** The round of each entry: a doer delivery opens the next, a verdict belongs to the open one. */
export function roundsOf(entries: readonly ProtocolEntry[]): number[] {
  let round = 0;
  return entries.map((entry) => {
    round = entry.side === 'doer' ? round + 1 : Math.max(round, 1);
    return round;
  });
}

/** The round a NEXT entry from `side` would belong to. */
export function nextRound(entries: readonly ProtocolEntry[], side: 'doer' | 'reviewer'): number {
  const last = roundsOf(entries).at(-1) ?? 0;
  return side === 'doer' ? last + 1 : Math.max(last, 1);
}

/**
 * The records a later record supersedes: every id named by a record's
 * `inputData.parameters.supersedesRecordId`. The reader leaves them out — a past record's
 * provisional verdict, given before the retired questions round answered it, was never part of
 * the gate's history. No record written now names one.
 */
export function supersededRecordIds(
  records: readonly { inputData: Record<string, unknown> | null }[],
): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    const parameters = record.inputData?.['parameters'];
    if (parameters === null || typeof parameters !== 'object') continue;
    // eslint-disable-next-line security/detect-object-injection -- a module-constant key
    const id = (parameters as Record<string, unknown>)[SUPERSEDES_RECORD_PARAMETER];
    if (typeof id === 'string' && id !== '') ids.add(id);
  }
  return ids;
}

// The step ids of a gate's deliveries: the doer's opening step, and the gate step under the
// producer and every validator.
function gateStepIds(position: GatePosition): Set<string> {
  const ids = [position.producer, ...position.validators].map(
    (type) => `${position.gateStepId}--${type}`,
  );
  return new Set(position.openingStepId === null ? ids : [position.openingStepId, ...ids]);
}

function stepIdOf(record: GateRecord): string | null {
  const stepKey = record.inputData?.['stepKey'];
  if (typeof stepKey !== 'string') return null;
  return parseStepKey(stepKey)?.stepId ?? null;
}

function isMember(record: GateRecord): boolean {
  return panelOf(record)?.['role'] === 'member';
}

function panelOf(record: GateRecord): Record<string, unknown> | null {
  const panel = record.inputData?.['panel'];
  return panel !== null && typeof panel === 'object' ? (panel as Record<string, unknown>) : null;
}

// A consolidator's members, in the order its `memberRecordIds` names them: each a member's record
// of the same type under the same step, that succeeded and whose payload reads as a review's.
// Anything else names no member: the consolidator's own rows are the step's either way.
function panelMembersOf<TReader extends DeliveryReader>(
  consolidator: GateRecord,
  byId: ReadonlyMap<string, GateRecord>,
  lookup: ProtocolContractLookup<TReader>,
  excludeRecordId: string | null,
): PanelMemberRows[] {
  const panel = panelOf(consolidator);
  if (panel?.['role'] !== 'consolidator') return [];
  const ids = panel['memberRecordIds'];
  if (!Array.isArray(ids)) return [];
  const stepId = stepIdOf(consolidator);
  return ids.flatMap((id): PanelMemberRows[] => {
    const record = typeof id === 'string' && id !== excludeRecordId ? byId.get(id) : undefined;
    if (record?.status !== 'success' || !isMember(record)) return [];
    if (record.activityType !== consolidator.activityType) return [];
    const memberStep = parseMemberStepId(stepIdOf(record) ?? '');
    if (stepId === null || memberStep?.stepId !== stepId) return [];
    const key = panelOf(record)?.['key'];
    const delivery = deliveryOf(record, lookup);
    if (delivery?.entry.side !== 'reviewer') return [];
    return [
      {
        author: {
          activityType: record.activityType,
          memberKey: typeof key === 'string' && key !== '' ? key : memberStep.key,
        },
        attestations: [...delivery.entry.attestations],
      },
    ];
  });
}

function byFinish(a: GateRecord, b: GateRecord): number {
  const at = (record: GateRecord) => (record.completedAt ?? record.createdAt).getTime();
  return at(a) - at(b) || a.id.localeCompare(b.id);
}

function deliveryOf<TReader extends DeliveryReader>(
  record: GateRecord,
  lookup: ProtocolContractLookup<TReader>,
): Omit<GateDelivery<TReader>, 'members'> | null {
  const output = record.outputData;
  if (output === null) return null;
  const stored = readDelivery(output);
  const { contractId } = stored;
  const payload = stored.read.payloads.stored;
  if (contractId === null || payload === null || typeof payload !== 'object') {
    return null;
  }
  const contract = lookup(contractId);
  if (contract === null) return null;
  const read = contract.readPayload(payload, stored.run.findingProtocol);
  if (read === null) return null;
  const entry = protocolEntryOf(contract.reviewProtocol, read, {
    activityType: record.activityType,
    memberKey: null,
  });
  return { record, contract, payload: read, entry };
}
