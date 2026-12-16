// RecordViewBuilder (_plans/cr-retro/run-analysis-service.md, 5.3): a record's `json` parts into
// a typed RecordView, read once per call. The one place a rule check's input touches the store.

import { readCompletionSourceReceipt, readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { PartRef } from '../../run-record/domain/manifest.js';
import type { StoredPart } from '../../run-record/domain/part.js';
import type { JsonRow } from '../../run-record/domain/sources.js';
import type { RunRecordReader } from '../../run-record/ports/RunRecordReader.port.js';
import type { AttemptView, RecordView } from './record-view.js';

function rowOf(value: unknown): JsonRow | null {
  return isRecord(value) ? value : null;
}

function rowsOf(value: unknown): JsonRow[] {
  return Array.isArray(value)
    ? value.flatMap((item) => (rowOf(item) === null ? [] : [item as JsonRow]))
    : [];
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function field(row: JsonRow | null, key: string): unknown {
  return row === null ? undefined : new Map(Object.entries(row)).get(key);
}

function attemptOf(ref: PartRef, json: JsonRow, roles: readonly string[]): AttemptView {
  const key = ref.role.slice('attempts/'.length);
  const [activityRecordId = key, attempt = '1'] = key.split('#');
  const record = rowOf(json['record']);
  const input = rowOf(field(record, 'inputData'));
  const transcriptPrefix = `transcripts/${key}/`;
  return {
    key,
    activityRecordId,
    attemptNumber: Number(attempt),
    activityType: stringOf(field(record, 'activityType')) ?? 'unknown',
    status: stringOf(field(record, 'status')) ?? 'unknown',
    phaseId: stringOf(field(record, 'phaseId')),
    stepKey: stringOf(field(input, 'stepKey')),
    startedAt: stringOf(field(record, 'startedAt')),
    completedAt: stringOf(field(record, 'completedAt')),
    errorMessage: stringOf(field(record, 'errorMessage')),
    headAtStart: stringOf(field(record, 'headAtStart')),
    deliveredSha: stringOf(field(record, 'deliveredSha')),
    deploySha: stringOf(field(record, 'deploySha')),
    timing: rowOf(field(record, 'timing')),
    caps: rowOf(field(record, 'caps')),
    trigger: rowOf(field(record, 'trigger')),
    documentsDelivered: rowOf(field(record, 'documentsDelivered')),
    submitAttempts: numberOf(field(record, 'submitAttempts')),
    submitRejections: Array.isArray(field(record, 'submitRejections'))
      ? (field(record, 'submitRejections') as unknown[])
      : null,
    inputData: input,
    outputData: rowOf(field(record, 'outputData')),
    sessions: rowsOf(json['sessions']),
    modelRequests: rowsOf(json['modelRequests']),
    turns: rowsOf(json['turns']),
    comments: rowsOf(json['comments']),
    tickets: rowsOf(json['tickets']).map((ticket) => ({
      row: rowOf(ticket['row']) ?? {},
      events: rowsOf(ticket['events']),
    })),
    transcriptRoles: roles.filter((role) => role.startsWith(transcriptPrefix)),
    codeRole: roles.includes(`code/${key}`) ? `code/${key}` : null,
  };
}

function addCompletionReferences(attempts: AttemptView[]): void {
  // Resolve a captured receipt by its exact record id AND selected source digest. Order and
  // timestamps never select it; genuinely ambiguous captures remain unavailable.
  const outputs = new Map<string, unknown[]>();
  for (const attempt of attempts) {
    const captured = outputs.get(attempt.activityRecordId) ?? [];
    captured.push(attempt.outputData);
    outputs.set(attempt.activityRecordId, captured);
  }
  for (const attempt of attempts) {
    const references = new Map<string, unknown>();
    const ambiguous = new Set<string>();
    const refs = readDelivery(attempt.outputData).completion?.externalSourceAssessments ?? [];
    if (refs.length === 0) continue;
    for (const ref of refs) {
      const matching = (outputs.get(ref.recordId) ?? []).filter((output) => {
        const receipt = readCompletionSourceReceipt(output, ref.source);
        return receipt.outcome === 'saved' && receipt.assessment.inputDigest === ref.inputDigest;
      });
      if (matching.length !== 1) continue;
      const selected = matching[0];
      if (references.has(ref.recordId) && references.get(ref.recordId) !== selected)
        ambiguous.add(ref.recordId);
      references.set(ref.recordId, selected);
    }
    for (const id of ambiguous) references.delete(id);
    attempt.completionReferences = references;
  }
}

export class RecordViewBuilder {
  constructor(private readonly reader: RunRecordReader) {}

  async build(recordId: string): Promise<RecordView | null> {
    const record = await this.reader.record(recordId);
    if (record === null) return null;
    const { manifest } = record;
    const jsonRefs = manifest.parts.filter((ref) => !GZIP_KINDS.has(ref.kind));
    const stored = await this.reader.parts(jsonRefs.map((ref) => ref.digest));
    const parts = new Map<string, StoredPart>(stored.map((part) => [part.digest, part]));
    const json = (role: string): JsonRow | null => {
      const ref = manifest.parts.find((p) => p.role === role);
      return ref === undefined ? null : rowOf(parts.get(ref.digest)?.json ?? null);
    };
    const roles = manifest.parts.map((ref) => ref.role);
    const attempts = manifest.parts
      .filter((ref) => ref.role.startsWith('attempts/'))
      .flatMap((ref) => {
        const body = rowOf(parts.get(ref.digest)?.json ?? null);
        return body === null ? [] : [attemptOf(ref, body, roles)];
      })
      .toSorted((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
    addCompletionReferences(attempts);
    const cr = json('cr');
    const redos = json('redos');
    const reviews = json('review-threads');
    return {
      recordId: record.id,
      changeRequestId: record.changeRequestId,
      crNumber: record.crNumber,
      kind: record.kind,
      asOf: manifest.asOf,
      crStatus: record.crStatus,
      customerId: record.customerId,
      repositoryId: record.repositoryId,
      cr: rowOf(field(cr, 'row')),
      org: rowOf(field(cr, 'org')),
      requirements: stringOf(field(cr, 'requirements')),
      attempts,
      phases: rowsOf(field(json('phases'), 'phases')),
      redos: rowsOf(field(redos, 'requests')),
      redoHeads: manifest.codeRefs.redoHeads,
      events: rowsOf(field(json('events'), 'events')),
      intake: json('intake'),
      work: json('work'),
      asked: rowsOf(field(json('asked'), 'asked')),
      reviews:
        reviews === null
          ? null
          : {
              threads: rowsOf(field(reviews, 'threads')),
              followUps: rowsOf(field(reviews, 'followUps')),
            },
      stepIns: rowsOf(field(json('step-ins'), 'stepIns')),
      functionalAreaList: rowsOf(field(json('functional-area-list'), 'revisions')),
      gaps: manifest.gaps,
      codeRefs: manifest.codeRefs,
      partRoles: roles,
    };
  }
}

// The kinds whose bytes a view never holds.
const GZIP_KINDS = new Set(['transcript', 'code', 'redo_bundle', 'workflow_history', 'logs']);
