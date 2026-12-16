// The captured records (`records.ts`) as each reader of today is handed them
// (plan-review-on-the-shared-doer-reviewer-base 0.4): the run audit's RecordView (as
// `RecordViewBuilder` builds it from a sealed record), `cr:timing`'s source (as `PrismaCrTiming`
// reads it — no turns, sessions or model requests: the baseline pins what the rows of
// `activity_records` say), the bench's records (as `prismaBenchEvidence` reads them), and a value
// as a pinned JSON file holds it. Nothing here reads a record part itself: each reader does.

import type {
  TimingRecordSource,
  TimingSource,
} from '../../../../src/change-requests/core/timing/timing-report.js';
import type { BenchRecord } from '../../../../src/run-insights/core/bench/framework/domain.js';
import type {
  AttemptView,
  RecordView,
} from '../../../../src/run-insights/core/run-analysis/checks/record-view.js';
import type { CapturedCr, CapturedRecord } from './records.js';

type Json = Record<string, unknown>;

function stepKeyOf(record: CapturedRecord): string | null {
  const stepKey = record.inputData?.['stepKey'];
  return typeof stepKey === 'string' ? stepKey : null;
}

// The record's order as the readers see it: by start, then creation.
function byStart(a: CapturedRecord, b: CapturedRecord): number {
  return (
    (a.startedAt ?? '').localeCompare(b.startedAt ?? '') || a.createdAt.localeCompare(b.createdAt)
  );
}

/** One record as the run audit's attempt view of it (`view-builder.ts` `attemptOf`). */
export function attemptViewOf(record: CapturedRecord): AttemptView {
  return {
    key: `${record.id}#${String(record.attemptNumber)}`,
    activityRecordId: record.id,
    attemptNumber: record.attemptNumber,
    activityType: record.activityType,
    status: record.status,
    phaseId: record.phaseId,
    stepKey: stepKeyOf(record),
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    errorMessage: record.errorMessage,
    headAtStart: record.headAtStart,
    deliveredSha: record.deliveredSha,
    deploySha: record.deploySha,
    timing: record.timing,
    caps: record.caps,
    trigger: record.trigger,
    documentsDelivered: record.documentsDelivered,
    submitAttempts: record.submitAttempts,
    submitRejections: record.submitRejections,
    inputData: record.inputData,
    outputData: record.outputData,
    sessions: [],
    modelRequests: [],
    turns: [],
    comments: [],
    tickets: [],
    transcriptRoles: [],
    codeRole: null,
  };
}

/** The captured CR as one sealed record's view: its captured attempts, in the order they started. */
export function recordViewOf(cr: CapturedCr): RecordView {
  const attempts = cr.records.toSorted(byStart).map((record) => attemptViewOf(record));
  const last = cr.records
    .map((record) => record.completedAt ?? record.createdAt)
    .toSorted((a, b) => a.localeCompare(b));
  return {
    recordId: `baseline-cr-${String(cr.crNumber)}`,
    changeRequestId: cr.changeRequest.id,
    crNumber: cr.crNumber,
    kind: 'final',
    asOf: last.at(-1) ?? '1970-01-01T00:00:00.000Z',
    crStatus: cr.changeRequest.status,
    customerId: null,
    repositoryId: null,
    cr: { id: cr.changeRequest.id, crNumber: cr.crNumber, status: cr.changeRequest.status },
    org: null,
    requirements: null,
    attempts,
    phases: cr.phases.map((phase) => ({ ...phase })),
    redos: [],
    redoHeads: [],
    events: [],
    intake: null,
    work: null,
    asked: [],
    reviews: null,
    stepIns: [],
    gaps: [],
    codeRefs: { base: null, attempts: [], finalHead: null, redoHeads: [], prUrl: null },
    partRoles: [],
  };
}

function dateOf(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

/** The captured CR as `PrismaCrTiming` reads it, without turns, sessions or requests. */
export function timingSourceOf(cr: CapturedCr): TimingSource {
  const runNumber = new Map(cr.runs.map((run) => [run.id, run.number]));
  const records: TimingRecordSource[] = cr.records.toSorted(byStart).map((record) => {
    const agent = record.agentId === null ? undefined : cr.agents[record.agentId];
    return {
      id: record.id,
      activityType: record.activityType,
      run: record.runId === null ? null : (runNumber.get(record.runId) ?? null),
      phaseId: record.phaseId,
      status: record.status,
      attemptNumber: record.attemptNumber,
      inputData: record.inputData,
      outputData: record.outputData,
      errorMessage: record.errorMessage,
      submitAttempts: record.submitAttempts,
      lastRejection: record.lastRejection,
      submitRejections: record.submitRejections,
      sessionPath: record.sessionPath,
      timing: record.timing,
      trigger: record.trigger,
      deploySha: record.deploySha,
      captureReadyAt: dateOf(record.captureReadyAt),
      startedAt: dateOf(record.startedAt),
      completedAt: dateOf(record.completedAt),
      agentId: record.agentId,
      agent:
        agent === undefined
          ? null
          : {
              taskBudgetTokens: agent.taskBudgetTokens,
              maxBudgetUsd: agent.maxBudgetUsd === null ? null : Number(agent.maxBudgetUsd),
            },
    };
  });
  return {
    cr: {
      id: cr.changeRequest.id,
      crNumber: cr.crNumber,
      title: cr.changeRequest.title,
      status: cr.changeRequest.status,
    },
    records,
    phases: cr.phases.map((phase) => ({ id: phase.id, phaseNumber: phase.phaseNumber })),
    turns: [],
    sessions: [],
    ownRequests: [],
    routeRequests: [],
    panelAgents: new Map(),
    toolStats: new Map(),
    lastRejections: new Map(),
  };
}

function text(fields: Json, key: string): string | null {
  const value: unknown = Reflect.get(fields, key);
  return typeof value === 'string' ? value : null;
}

/** The captured CR's records as `prismaBenchEvidence` reads them (agent names not resolved). */
export function benchRecordsOf(cr: CapturedCr): BenchRecord[] {
  return cr.records.map((record) => {
    const execution = record.inputData?.['execution'];
    const fields =
      execution !== null && typeof execution === 'object' && !Array.isArray(execution)
        ? (execution as Json)
        : null;
    return {
      activityType: record.activityType,
      status: record.status,
      createdAt: record.createdAt,
      outputData: record.outputData,
      execution:
        fields === null
          ? null
          : {
              agentId: text(fields, 'agentId'),
              agentName: null,
              harness: text(fields, 'harness'),
              model: text(fields, 'model'),
              effort: text(fields, 'effort'),
            },
    };
  });
}

/**
 * A reader's answer as a pinned file holds it: a Map as its entries' object (string keys) or
 * pairs, a Set as its values, a Date as its ISO string, `undefined` left out.
 */
export function plain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Map) {
    const entries = [...value.entries()];
    return entries.every(([key]) => typeof key === 'string')
      ? Object.fromEntries(entries.map(([key, item]) => [key, plain(item)]))
      : entries.map(([key, item]) => [plain(key), plain(item)]);
  }
  if (value instanceof Set) return [...value].map((item) => plain(item));
  if (Array.isArray(value)) return value.map((item) => plain(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) =>
        item === undefined ? [] : [[key, plain(item)]],
      ),
    );
  }
  return value;
}
