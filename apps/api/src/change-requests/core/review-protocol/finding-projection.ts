import {
  CLOSED_ROWS_MAX,
  type CompletionReviewReason,
  type FailedEntryRecord,
} from '@rogo/api-schemas';
export interface FailedListAttestation {
  activityType: string;
  obligationId?: string | undefined;
  assessment: 'confirmed' | 'disputed';
  reason?: string | undefined;
}

export interface FailedListFinding {
  reopens?: string;
  text?: string | undefined;
  predecessor?: string | undefined;
  id: string;
  blocking: boolean;
  obligationId?: string | undefined;
  activityType?: string | undefined;
  toHold?: string | undefined;
  anchor?: string | null | undefined;
  files?: readonly string[] | undefined;
  target?: string | undefined;
  relevance?: { basis: 'obligation' | 'requirement' | 'regression' } | undefined;
}

export interface FailedListProducer {
  producer: string;
  digest: string | null;
  obligationIds: readonly string[];
}

export interface ReviewerFailedInput {
  findingReviewId?: string;
  defectProducer?: string;
  owedRows?: readonly { id: string; producer: string; obligationId: string | null }[];
  completionReasons?: readonly CompletionReviewReason[];
  reviewer: string;
  attestations: readonly FailedListAttestation[];
  findings: readonly FailedListFinding[];
  producers: readonly FailedListProducer[];
  deliveryRecordIds?: Readonly<Record<string, string>>;
  sendBackReasons?: readonly FailedListSendBackReason[];
}

export interface FailedListSendBackReason {
  obligationId: string;
  producer: string;
  reason: string;
  files: readonly string[];
}

type ReviewerEntry = Extract<FailedEntryRecord, { source: 'reviewer' }>;
type Origin = NonNullable<ReviewerEntry['origin']>;

export class FindingHandoffError extends Error {}

function referenceId(recordId: string, findingId: string) {
  return `finding:${encodeURIComponent(recordId)}:${encodeURIComponent(findingId)}`;
}

export function findingOrigin(recordId: string, findingId: string): Origin {
  const id = referenceId(recordId, findingId);
  if (!recordId.trim() || !findingId.trim() || id.length > 400)
    throw new FindingHandoffError(
      'A finding requires a record and a local id that fit its response.',
    );
  return { protocol: 2, recordId, findingId, id };
}

export function validFindingOrigin(entry: ReviewerEntry): boolean {
  const origin = entry.origin;
  return (
    origin?.protocol === 2 &&
    typeof origin.recordId === 'string' &&
    typeof origin.findingId === 'string' &&
    origin.findingId === entry.findingId &&
    origin.recordId.trim() !== '' &&
    origin.findingId.trim() !== '' &&
    typeof origin.id === 'string' &&
    origin.id.length <= 400 &&
    origin.id === referenceId(origin.recordId, origin.findingId)
  );
}

interface FindingSource {
  producer: string;
  digest: string | null;
  obligationId: string | null;
  reason: string;
  files: readonly string[];
  basis?: 'requirement' | 'regression';
}

function defectSource(input: ReviewerFailedInput, finding: FailedListFinding): FindingSource {
  const basis = finding.relevance?.basis;
  const problem = finding.text?.trim();
  if (
    input.defectProducer === undefined ||
    (basis !== 'requirement' && basis !== 'regression') ||
    !problem ||
    !finding.toHold?.trim()
  )
    throw new FindingHandoffError(
      `Finding ${finding.id} needs an obligation, or its own requirement or regression basis, and an acceptance condition.`,
    );
  return {
    producer: input.defectProducer,
    digest: null,
    obligationId: null,
    reason: problem,
    files: [],
    basis,
  };
}

function sourceFor(input: ReviewerFailedInput, finding: FailedListFinding): FindingSource {
  const obligationId = finding.obligationId;
  if (!obligationId && input.defectProducer !== undefined) return defectSource(input, finding);
  if (!obligationId || !finding.toHold?.trim())
    throw new FindingHandoffError(
      `Finding ${finding.id} needs an obligation and an acceptance condition.`,
    );
  const candidates = input.producers.filter(
    (row) =>
      row.obligationIds.includes(obligationId) &&
      (finding.activityType === undefined || row.producer === finding.activityType),
  );
  const reasons = (input.sendBackReasons ?? []).filter(
    (row) =>
      row.obligationId === obligationId &&
      (finding.activityType === undefined || row.producer === finding.activityType),
  );
  if (candidates.length + reasons.length !== 1)
    throw new FindingHandoffError(
      `Finding ${finding.id} must identify exactly one producer of ${obligationId}.`,
    );
  const gate = reasons.at(0);
  if (gate !== undefined) return { ...gate, digest: null };
  const producer = candidates.at(0);
  const disputes = input.attestations.filter(
    (row) =>
      row.assessment === 'disputed' &&
      row.obligationId === obligationId &&
      row.activityType === producer?.producer,
  );
  if (producer === undefined || disputes.length !== 1)
    throw new FindingHandoffError(
      `Finding ${finding.id} needs exactly one matching dispute of ${obligationId}.`,
    );
  return {
    producer: producer.producer,
    digest: producer.digest,
    obligationId,
    reason: disputes.at(0)?.reason ?? 'disputed without a reason',
    files: [],
  };
}

function projectFinding(
  input: ReviewerFailedInput,
  recordId: string,
  finding: FailedListFinding,
): ReviewerEntry {
  const source = sourceFor(input, finding);
  const origin = findingOrigin(recordId, finding.id);
  if (finding.reopens !== undefined) origin.reopens = finding.reopens;
  if (finding.predecessor !== undefined) {
    const previous = input.owedRows?.find((row) => row.id === finding.predecessor);
    if (previous?.producer !== source.producer || previous.obligationId !== source.obligationId)
      throw new FindingHandoffError(`Finding ${finding.id} names a foreign predecessor.`);
    origin.predecessor = finding.predecessor;
  }
  const files = [
    ...new Set(
      [...source.files, ...(finding.files ?? [])].map((file) => file.trim()).filter(Boolean),
    ),
  ];
  return {
    source: 'reviewer',
    reviewer: input.reviewer,
    producer: source.producer,
    obligationId: source.obligationId,
    ledgerDigest: source.digest,
    deliveryRecordId: input.deliveryRecordIds?.[source.producer] ?? null,
    reason: source.reason,
    problem: finding.text?.trim() ?? source.reason,
    anchor: finding.anchor?.trim() ?? null,
    findingId: finding.id,
    origin,
    toHold: finding.toHold?.trim() ?? null,
    ...(source.basis !== undefined && { basis: source.basis }),
    ...(finding.target?.trim() && { target: finding.target.trim() }),
    ...(files.length > 0 && { files }),
  };
}

export function projectReviewerFindings(
  input: ReviewerFailedInput,
  recordId: string,
): ReviewerEntry[] {
  const ids = new Set(input.findings.map((finding) => finding.id));
  if (ids.size !== input.findings.length)
    throw new FindingHandoffError('Each local finding id must be unique within its verdict.');
  const blocking = input.findings.filter((finding) => finding.blocking);
  if (blocking.length > CLOSED_ROWS_MAX)
    throw new FindingHandoffError(
      `At most ${String(CLOSED_ROWS_MAX)} blockers can be answered per verdict.`,
    );
  const entries = blocking.map((finding) => projectFinding(input, recordId, finding));
  const raised = new Set(
    entries.map((entry) => `${entry.producer}\u0000${entry.obligationId ?? ''}`),
  );
  const unmatched = input.attestations.find(
    (row) =>
      row.assessment === 'disputed' &&
      row.obligationId !== undefined &&
      !raised.has(`${row.activityType}\u0000${row.obligationId}`),
  );
  if (unmatched !== undefined)
    throw new FindingHandoffError(
      `Missing blocking finding for ${unmatched.activityType}:${unmatched.obligationId ?? ''}.`,
    );
  for (const reason of input.sendBackReasons ?? []) {
    if (
      !entries.some(
        (entry) => entry.producer === reason.producer && entry.obligationId === reason.obligationId,
      )
    )
      entries.push({
        source: 'reviewer',
        reviewer: input.reviewer,
        producer: reason.producer,
        obligationId: reason.obligationId,
        ledgerDigest: null,
        deliveryRecordId: input.deliveryRecordIds?.[reason.producer] ?? null,
        reason: reason.reason,
        toHold: null,
        anchor: null,
        findingId: null,
        files: [...reason.files],
      });
  }
  return entries;
}
