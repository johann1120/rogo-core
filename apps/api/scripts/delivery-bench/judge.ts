// The delivery bench's judging (_plans/design-review-rework/plan-review-on-the-shared-doer-reviewer-base.md,
// step 0.5): every level record of one change request in, one line per level out. No model, no I/O —
// `delivery-bench.ts` loads the records and prints the lines; this module judges them.
//
// A level is a `LEVELS` entry: its doer's records and its reviewers' records. Each record is judged
// twice:
//
//   read      it reads through the readers in `RECORD_READERS` — today's: the stored contract
//             payload, `projectStepOutput`, `unwrapPriorOutput` / `priorPayload`, `recordedChecksIn`,
//             the obligation ledger schema, the failed list, the attested ledgers; and the contract
//             reader (`readDoerDelivery` / `readReviewerVerdict`, 2.3), which reads every part of the
//             record as its side's, in either layout, or names the part it cannot;
//   hand-off  the read path a reviewer takes over the saved upstream ids gives what was saved:
//               - a doer's accepted opening (CR state's `deliveryRecordRef`) before a plan-review
//                 gate materialises as the plan review's capture does it
//                 (`materializeDesignDelivery`, the path that refused CR-16);
//               - a reviewer whose input carries its upstream by id — `upstream` / `reviewed`, or
//                 a legacy `reviewedDeliveries` — reads them through `exactDesignRunReferences` and
//                 `runUpstreamOf` (the one by-id read, the legacy converter included), and what it
//                 reads is the saved record;
//               - any other reviewer reads its declared `prior_output` doers by recency, as
//                 `PrismaPriorOutputReader.latestOutput` does, as of its own start;
//             and in both reviewer cases the ledger digests it attested (`attestedLedgers`) and the
//             delivery ids its failed list names are the records it reads — the reviewer's
//             attestations and failed list, and the upstream's ledger, read through the contract
//             reader.
//
// A level whose records all hold is `ok`; any that does not is `refused`, with every distinct reason.

import { obligationLedgerSchema, readDoerDelivery, readReviewerVerdict } from '@rogo/api-schemas';
import { errorMessage, isRecord } from '@rogo/api-schemas/primitives';
import { activityTypeDefinition } from '../../src/change-requests/core/activities/activity-types.js';
import {
  type LevelDefinition,
  reviewersOf,
} from '../../src/change-requests/core/doer-reviewer/level.js';
import { recordedChecksIn } from '../../src/change-requests/core/doer-reviewer/recorded-checks.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { hoistedAssuranceLevel } from '../../src/change-requests/core/domain/assurance-level.js';
import {
  type DefinitionSnapshot,
  hashDefinitions,
  type RecordedDefinition,
} from '../../src/change-requests/core/domain/definition-snapshot.js';
import {
  priorOutputsByUpstream,
  priorOutputTypeOf,
  unwrapPriorOutput,
} from '../../src/change-requests/core/domain/prior-output.js';
import {
  filterCurrentRun,
  runScopeOf,
} from '../../src/change-requests/core/domain/run-history-scope.js';
import { projectStepOutput } from '../../src/change-requests/core/domain/step-output-projection.js';
import { LEVELS } from '../../src/change-requests/core/levels/levels.js';
import { DesignCorrectionRefusedError } from '../../src/change-requests/core/review-protocol/design-correction.js';
import {
  exactDesignRunReferences,
  materializeDesignDelivery,
  reviewedDeliveriesIn,
  reviewedRefIn,
  upstreamRefsIn,
} from '../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import { failedListIn } from '../../src/change-requests/core/review-protocol/revise-run.js';
import { priorOutputDirectivesAt } from '../../src/change-requests/core/review-protocol/roster.js';
import {
  type RunUpstreamInput,
  runUpstreamOf,
  toldUpstream,
} from '../../src/change-requests/core/review-protocol/upstream-reads.js';
import { priorPayload } from '../../src/change-requests/core/structured-contract/prior-outputs.js';
import { protocolContractLookup } from '../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { getStructuredContract } from '../../src/change-requests/core/structured-contract/registry.js';
import { ledgerDigestOf } from '../../src/governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../src/shared/core/domain/content-digest.js';

/** One change request as the bench judges it: what the loader read, nothing derived. */
export interface BenchCr {
  // `CR-16`, or `CR-1 (rogo-admin)` where the number is not unique across repositories.
  readonly label: string;
  readonly id: string;
  // `change_requests.definition_snapshot` with its hash; null before start.
  readonly definition: RecordedDefinition | null;
  readonly currentRunId: string | null;
  // The change request has had a run (`cr_runs`).
  readonly hasRuns: boolean;
  // The progress (`cr.doc.progress.state.steps`, one-cr-store 8.6): each step's status and accepted delivery; null when there is no state.
  readonly steps: Readonly<Record<string, unknown>> | null;
  // Every activity record of the change request, any run, `createdAt` order.
  readonly records: readonly ActivityRecordRow[];
}

export type Side = 'doer' | 'reviewer';

export interface BenchLine {
  readonly cr: string;
  readonly level: string;
  readonly verdict: 'ok' | 'refused';
  // ok: the counts judged; refused: every distinct reason, each with the records it names.
  readonly detail: string;
}

/** A reader a level record must read through: its refusal, or null when the record reads. */
export interface RecordReader {
  readonly name: string;
  read(record: ActivityRecordRow, side: Side): string | null;
}

// ── Today's readers ─────────────────────────────────────────────────────────

const storedPayload: RecordReader = {
  name: 'stored contract payload',
  read(record) {
    const output = record.outputData;
    if (output === null) return 'record has no output';
    if (output['shape'] !== 'structured') return 'output is not a structured delivery';
    const contractId = output['contractId'];
    if (typeof contractId !== 'string') return 'output names no contract';
    try {
      getStructuredContract(contractId);
    } catch {
      return `contract ${contractId} is not registered`;
    }
    const lookup = protocolContractLookup(contractId);
    if (lookup === null) return `contract ${contractId} declares no review protocol`;
    return lookup.readPayload(output['payload']) === null
      ? `payload does not read through ${contractId}'s stored schema`
      : null;
  },
};

const stepProjection: RecordReader = {
  name: 'projectStepOutput',
  read(record) {
    const projected = projectStepOutput(record.outputData);
    if (projected === null) return 'projectStepOutput reads nothing';
    if ('assuranceLevel' in projected && hoistedAssuranceLevel(record.outputData) === null)
      return `hoisted assuranceLevel ${JSON.stringify(projected.assuranceLevel)} is not a level`;
    return null;
  },
};

const priorOutputRead: RecordReader = {
  name: 'unwrapPriorOutput / priorPayload',
  read(record) {
    const output = record.outputData;
    if (output === null) return 'record has no output';
    const read = priorPayload(
      { [record.activityType]: unwrapPriorOutput(output) },
      record.activityType,
    );
    return payloadDigest(read) === payloadDigest(output['payload'] ?? output['submitted'] ?? {})
      ? null
      : 'priorPayload does not read the saved payload';
  },
};

const recordedChecks: RecordReader = {
  name: 'recordedChecksIn',
  read(record) {
    const raw = record.outputData?.['checks'];
    if (raw === undefined) return null;
    if (!Array.isArray(raw)) return 'checks is not a list';
    return recordedChecksIn(record.outputData).length === raw.length
      ? null
      : 'a recorded check does not read through recordedChecksIn';
  },
};

const obligationLedger: RecordReader = {
  name: 'obligation ledger schema',
  read(record, side) {
    const raw = record.outputData?.['obligationLedger'];
    if (side !== 'doer' || raw == null) return null;
    const parsed = obligationLedgerSchema.safeParse(raw);
    if (!parsed.success) return 'obligation ledger does not parse';
    return ledgerDigestOf(parsed.data.obligations) === parsed.data.digest
      ? null
      : 'obligation ledger digest is not the digest of its saved items';
  },
};

const FAILED_LIST_KEYS = ['failedList', 'gateFailedList', 'reviseFailedList'] as const;

const failedLists: RecordReader = {
  name: 'failed list',
  read(record) {
    const lists: [string, unknown][] = [
      ['inputData.failedList', record.inputData?.['failedList']],
      ...FAILED_LIST_KEYS.map((key): [string, unknown] => [
        key,
        Reflect.get(record.outputData ?? {}, key),
      ]),
    ];
    for (const [where, list] of lists) {
      if (list === undefined || list === null) continue;
      if (!Array.isArray(list)) return `${where} is not a list`;
      if (failedListIn({ failedList: list }).length !== list.length)
        return `an entry of ${where} does not read through failedListIn`;
    }
    return null;
  },
};

const attestedLedgers: RecordReader = {
  name: 'attested ledgers',
  read(record, side) {
    const raw = record.outputData?.['attestedLedgers'];
    if (side !== 'reviewer' || raw === undefined) return null;
    return isRecord(raw) && Object.values(raw).every((digest) => typeof digest === 'string')
      ? null
      : 'attestedLedgers is not a producer → digest map';
  },
};

// The contract reader (2.3): the record read as its side's delivery, every part its schema refuses
// named — one refusal per record, the parts in the order the reader met them.
const contractReader: RecordReader = {
  name: 'contract reader',
  read(record, side) {
    const read =
      side === 'doer'
        ? readDoerDelivery(record.outputData)
        : readReviewerVerdict(record.outputData);
    const parts = [...new Set(read.read.problems.map((problem) => problem.part))];
    return parts.length === 0
      ? null
      : `the contract reader cannot read its ${parts.join(', ')} as a ${side}'s`;
  },
};

/** The readers that hold today, in the order a refusal is reported. */
export const TODAY_READERS: readonly RecordReader[] = [
  storedPayload,
  stepProjection,
  priorOutputRead,
  recordedChecks,
  obligationLedger,
  failedLists,
  attestedLedgers,
];

/**
 * Every reader a level record is judged by: today's, and the contract reader of Phase 2 (2.3, the
 * pure reader in `@rogo/api-schemas`) as one more `RecordReader`.
 */
export const RECORD_READERS: readonly RecordReader[] = [...TODAY_READERS, contractReader];

// ── Judging ─────────────────────────────────────────────────────────────────

interface Refusal {
  readonly reason: string;
  readonly recordId: string;
  readonly where: string;
}

function reasonOf(error: unknown): string {
  return error instanceof DesignCorrectionRefusedError ? error.reason : errorMessage(error);
}

function short(id: string): string {
  return id.slice(0, 8);
}

function levelRecordsOf(cr: BenchCr, level: LevelDefinition) {
  const reviewers = new Set(reviewersOf(level));
  const judged = cr.records.filter((record) => record.status === 'success');
  return {
    doer: judged.filter((record) => record.activityType === level.doer),
    reviewer: judged.filter((record) => reviewers.has(record.activityType)),
  };
}

function readRefusals(
  records: readonly ActivityRecordRow[],
  side: Side,
  readers: readonly RecordReader[],
): Refusal[] {
  return records.flatMap((record) =>
    readers.flatMap((reader) => {
      const reason = reader.read(record, side);
      return reason === null ? [] : [{ reason, recordId: record.id, where: `${side} read` }];
    }),
  );
}

// The definition the hand-off reads, refusing as `readGateDefinition` does on a damaged snapshot.
function definitionOf(cr: BenchCr): DefinitionSnapshot | null {
  if (cr.definition === null) return null;
  const snapshot = { cr: cr.definition.cr, phase: cr.definition.phase };
  if (hashDefinitions(snapshot) !== cr.definition.hash)
    throw new Error('the recorded workflow definition does not match its hash');
  return snapshot;
}

// The records a run read as "the current run's" (`currentRunRecordsOf`'s rule) for a given run.
function recordsOfRun(cr: BenchCr, runId: string | null): ActivityRecordRow[] {
  return filterCurrentRun(cr.records, runScopeOf(runId, cr.hasRuns));
}

function isPanelMember(record: ActivityRecordRow): boolean {
  const panel = record.inputData?.['panel'];
  return isRecord(panel) && panel['role'] === 'member';
}

function stepAt(cr: BenchCr, stepKey: string): Record<string, unknown> | null {
  const step = cr.steps === null ? undefined : Object.getOwnPropertyDescriptor(cr.steps, stepKey);
  const value: unknown = step?.value;
  return isRecord(value) ? value : null;
}

/**
 * The plan review's capture (`reviewedDesignDeliveries` → `captureAcceptedDesignDeliveries`), for
 * every opening of this level's doer before a plan-review gate whose step CR state accepted: the
 * accepted record materialised through `materializeDesignDelivery`, as the workflow hands it on.
 */
function captureRefusals(
  cr: BenchCr,
  level: LevelDefinition,
): { count: number; refusals: Refusal[] } {
  const definition = definitionOf(cr);
  if (definition === null || cr.steps === null) return { count: 0, refusals: [] };
  const planGates = definition.cr.steps.filter(
    (step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'release_planner',
  );
  const lastPlanGate = Math.max(-1, ...planGates.map((gate) => gate.stepIndex));
  const openings = definition.cr.steps.filter(
    (step) =>
      step.kind === 'activity' && step.activityType === level.doer && step.stepIndex < lastPlanGate,
  );
  const records = recordsOfRun(cr, cr.currentRunId);
  let count = 0;
  const refusals: Refusal[] = [];
  for (const opening of openings) {
    const stepKey = `cr/${opening.id}`;
    const step = stepAt(cr, stepKey);
    const ref = isRecord(step?.['deliveryRecordRef']) ? step['deliveryRecordRef'] : null;
    if (step?.['status'] !== 'success' || ref?.['kind'] !== 'activity_record') continue;
    const recordId = String(ref['id']);
    count += 1;
    try {
      materializeDesignDelivery(
        { stepKey, activityType: level.doer, recordId },
        { changeRequestId: cr.id, definition, records },
      );
    } catch (error) {
      refusals.push({ reason: reasonOf(error), recordId, where: `hand-off ${level.doer}` });
    }
  }
  return { count, refusals };
}

// `PrismaPriorOutputReader.latestOutput`'s rule, as of a moment: the latest successful record of
// the type in the run, never a panel member's, `completedAt` then `createdAt` descending — limited
// to what had completed when the reviewer started.
function latestAsOf(
  records: readonly ActivityRecordRow[],
  activityType: string,
  at: Date,
): ActivityRecordRow | null {
  const candidates = records.filter(
    (record) =>
      record.activityType === activityType &&
      record.status === 'success' &&
      !isPanelMember(record) &&
      record.completedAt !== null &&
      record.completedAt.getTime() <= at.getTime(),
  );
  const ordered = candidates.toSorted(
    (a, b) =>
      (b.completedAt?.getTime() ?? 0) - (a.completedAt?.getTime() ?? 0) ||
      b.createdAt.getTime() - a.createdAt.getTime(),
  );
  return ordered[0] ?? null;
}

const LEVEL_DOERS: ReadonlySet<string> = new Set(LEVELS.map((level) => level.doer));

/**
 * The doers a reviewer declares as `prior_output`, with whether each is required — a directive on a
 * side of its gate (`of`) read off the default tables' gate, as a definitionless roster reads it.
 */
function declaredUpstream(activityType: string): { type: string; required: boolean }[] {
  const definition = activityTypeDefinition(activityType);
  return (definition?.contextRequirements ?? []).flatMap((requirement) =>
    requirement.kind === 'prior_output' &&
    requirement.per_phase !== true &&
    requirement.cr_level !== true
      ? priorOutputDirectivesAt(
          { ...requirement, required: requirement.required !== false },
          activityType,
        ).flatMap((named) =>
          LEVEL_DOERS.has(named.activity_type)
            ? [{ type: named.activity_type, required: named.required }]
            : [],
        )
      : [],
  );
}

const SAVED_VS_READ = 'hand-off saved vs read';
const REVIEWER_READ = 'hand-off reviewer read';

function ledgerDigestIn(record: ActivityRecordRow | null): string | null {
  if (record === null) return null;
  // The ledger as stored: a digest the schema refuses is still the one it reads.
  const ledger = readDoerDelivery(record.outputData).obligations.storedLedger;
  return isRecord(ledger) && typeof ledger['digest'] === 'string' ? ledger['digest'] : null;
}

function savedVsRead(reviewer: ActivityRecordRow, reason: string): Refusal {
  return { reason, recordId: reviewer.id, where: SAVED_VS_READ };
}

/** Each producer list digest a reviewer attested, against the ledger of the record it reads. */
function attestedAgainstRead(
  reviewer: ActivityRecordRow,
  read: ReadonlyMap<string, ActivityRecordRow | null>,
): Refusal[] {
  const attested = readReviewerVerdict(reviewer.outputData).attestations.attestedLedgers;
  return Object.entries(attested).flatMap(([key, digest]): Refusal[] => {
    if (key.includes('@'))
      return [savedVsRead(reviewer, `attests a scoped producer key ${key} the bench cannot place`)];
    if (!read.has(key)) return [];
    const upstream = read.get(key) ?? null;
    const readDigest = ledgerDigestIn(upstream);
    if (readDigest === digest) return [];
    const from = upstream === null ? '' : ` (record ${short(upstream.id)})`;
    return [
      savedVsRead(
        reviewer,
        `attested ${key} ledger ${digest} but reads ${readDigest ?? 'none'}${from}`,
      ),
    ];
  });
}

/** Each producer delivery a reviewer's failed list names, against the record it reads. */
function failedListAgainstRead(
  reviewer: ActivityRecordRow,
  read: ReadonlyMap<string, ActivityRecordRow | null>,
): Refusal[] {
  const named = new Map<string, string>();
  const { failedList } = readReviewerVerdict(reviewer.outputData);
  for (const entry of failedListIn({ failedList })) {
    if (entry.source !== 'reviewer' || entry.deliveryRecordId === null) continue;
    const type = priorOutputTypeOf(entry.producer);
    if (read.has(type)) named.set(`${type}:${entry.deliveryRecordId}`, type);
  }
  return [...named.entries()].flatMap(([pair, type]): Refusal[] => {
    const deliveryId = pair.slice(type.length + 1);
    const upstream = read.get(type) ?? null;
    if (upstream?.id === deliveryId) return [];
    const reads = upstream === null ? 'none' : short(upstream.id);
    return [
      {
        reason: `failed list names ${type} delivery ${short(deliveryId)} but reads ${reads}`,
        recordId: reviewer.id,
        where: SAVED_VS_READ,
      },
    ];
  });
}

/** What a reviewer saved of the upstream it judged, against the records it reads. */
function savedAgainstRead(
  reviewer: ActivityRecordRow,
  read: ReadonlyMap<string, ActivityRecordRow | null>,
): Refusal[] {
  return [...attestedAgainstRead(reviewer, read), ...failedListAgainstRead(reviewer, read)];
}

// The saved record as a prior output, its payload read through its contract's stored schema — what
// a reviewer handed exactly that record reads. Null when the record or its payload does not read.
function savedAsReadToday(saved: ActivityRecordRow | null): Record<string, unknown> | null {
  const output = saved?.outputData;
  const contractId = output?.['contractId'];
  if (output == null || typeof contractId !== 'string') return null;
  const payload = protocolContractLookup(contractId)?.readPayload(output['payload']) ?? null;
  return payload === null ? null : unwrapPriorOutput({ ...output, payload });
}

/**
 * A reviewer's read of its saved upstream ids — `upstream` / `reviewed`, or a legacy
 * `reviewedDeliveries`: its own run's ownership (`exactDesignRunReferences`), the exact records
 * (`runUpstreamOf`, the one by-id read), and each one read is the saved record — as its stored
 * schema reads it on the legacy path (the captured read), as stored on the patched one.
 */
function exactHandOff(
  cr: BenchCr,
  reviewer: ActivityRecordRow,
  records: readonly ActivityRecordRow[],
  told: RunUpstreamInput,
): Refusal[] {
  const stepKey = reviewer.inputData?.['stepKey'];
  exactDesignRunReferences(
    {
      activityRecordId: reviewer.id,
      changeRequestId: cr.id,
      phaseId: reviewer.phaseId,
      activityType: reviewer.activityType,
      stepKey: typeof stepKey === 'string' ? stepKey : '',
    },
    records,
  );
  const run = runUpstreamOf(told, {
    changeRequestId: cr.id,
    definition: definitionOf(cr),
    records,
  });
  if (run === undefined) return [];
  const read = new Map(Object.entries(priorOutputsByUpstream({}, run.reads)));
  const legacy = told.upstream === undefined && told.reviewed === undefined;
  const readRecords = new Map<string, ActivityRecordRow | null>();
  const refusals: Refusal[] = [];
  for (const [activityType, delivery] of run.reads.deliveries) {
    const saved = cr.records.find((record) => record.id === delivery.recordId) ?? null;
    readRecords.set(activityType, saved);
    const asSaved = legacy ? savedAsReadToday(saved) : savedAsStored(saved);
    if (asSaved === null || payloadDigest(read.get(activityType)) !== payloadDigest(asSaved))
      refusals.push({
        reason: `reads ${activityType} other than its saved record ${short(delivery.recordId)}`,
        recordId: reviewer.id,
        where: REVIEWER_READ,
      });
  }
  return [...refusals, ...savedAgainstRead(reviewer, readRecords)];
}

// The saved record as a prior output, as stored — what a reviewer handed it by id reads.
function savedAsStored(saved: ActivityRecordRow | null): Record<string, unknown> | null {
  const output = saved?.outputData;
  return output == null ? null : unwrapPriorOutput(output);
}

/** Any other reviewer's read: each declared upstream doer by recency, as of the reviewer's start. */
function recencyHandOff(
  reviewer: ActivityRecordRow,
  records: readonly ActivityRecordRow[],
): Refusal[] {
  const at = reviewer.startedAt ?? reviewer.createdAt;
  const readRecords = new Map<string, ActivityRecordRow | null>();
  const refusals: Refusal[] = [];
  for (const upstream of declaredUpstream(reviewer.activityType)) {
    const latest = latestAsOf(records, upstream.type, at);
    readRecords.set(upstream.type, latest);
    if (latest === null && upstream.required)
      refusals.push({
        reason: `reads no ${upstream.type} delivery it requires`,
        recordId: reviewer.id,
        where: REVIEWER_READ,
      });
  }
  return [...refusals, ...savedAgainstRead(reviewer, readRecords)];
}

/** The reviewer's read path over its saved upstream, and what it reads against what was saved. */
function reviewerHandOff(cr: BenchCr, reviewer: ActivityRecordRow): Refusal[] {
  const records = recordsOfRun(cr, reviewer.runId ?? null);
  try {
    const told: RunUpstreamInput = {
      upstream: upstreamRefsIn(reviewer.inputData?.['upstream']),
      reviewed: reviewedRefIn(reviewer.inputData?.['reviewed']),
      reviewedDeliveries: reviewedDeliveriesIn(reviewer.inputData?.['reviewedDeliveries']),
    };
    return toldUpstream(told)
      ? exactHandOff(cr, reviewer, records, told)
      : recencyHandOff(reviewer, records);
  } catch (error) {
    return [{ reason: reasonOf(error), recordId: reviewer.id, where: REVIEWER_READ }];
  }
}

function refusedDetail(refusals: readonly Refusal[]): string {
  const byReason = new Map<string, { where: string; records: string[] }>();
  for (const refusal of refusals) {
    const key = `${refusal.where}: ${refusal.reason}`;
    const entry = byReason.get(key) ?? { where: refusal.where, records: [] };
    if (!entry.records.includes(short(refusal.recordId)))
      entry.records.push(short(refusal.recordId));
    byReason.set(key, entry);
  }
  return [...byReason.entries()]
    .map(([key, entry]) => `${key} [record ${entry.records.join(', ')}]`)
    .join('; ');
}

/** One line per declared level of the change request, in `LEVELS` order. */
export function judgeCr(
  cr: BenchCr,
  readers: readonly RecordReader[] = RECORD_READERS,
): BenchLine[] {
  return LEVELS.map((level) => {
    const { doer, reviewer } = levelRecordsOf(cr, level);
    let capture: { count: number; refusals: Refusal[] };
    try {
      capture = captureRefusals(cr, level);
    } catch (error) {
      capture = {
        count: 0,
        refusals: [{ reason: reasonOf(error), recordId: cr.id, where: 'definition' }],
      };
    }
    const refusals = [
      ...readRefusals(doer, 'doer', readers),
      ...readRefusals(reviewer, 'reviewer', readers),
      ...capture.refusals,
      ...reviewer.flatMap((record) => reviewerHandOff(cr, record)),
    ];
    if (refusals.length > 0)
      return { cr: cr.label, level: level.id, verdict: 'refused', detail: refusedDetail(refusals) };
    const detail =
      doer.length + reviewer.length + capture.count === 0
        ? 'no records'
        : `doer ${String(doer.length)}, reviewer ${String(reviewer.length)}, hand-off ${String(capture.count + reviewer.length)}`;
    return { cr: cr.label, level: level.id, verdict: 'ok', detail };
  });
}

/** `CR-16 architect ok (doer 4, reviewer 1, hand-off 2)` / `CR-16 planner refused <reasons>`. */
export function renderLine(line: BenchLine): string {
  return line.verdict === 'ok'
    ? `${line.cr} ${line.level} ok (${line.detail})`
    : `${line.cr} ${line.level} refused ${line.detail}`;
}

/** The closing count line; the bench exits 1 when it names any refusal. */
export function renderSummary(lines: readonly BenchLine[]): string {
  const refused = lines.filter((line) => line.verdict === 'refused').length;
  return `delivery-bench: ${String(lines.length)} lines, ok ${String(lines.length - refused)}, refused ${String(refused)}`;
}
