// Row ↔ domain for the run-record tables of `run_insights` (_plans/cr-retro/run-analysis-service.md, phase 3).

import type {
  RunRecord,
  RunRecordAttemptCapture,
  RunRecordCrIdentity,
  RunRecordPart,
} from '@prisma/client';

import type {
  Gap,
  Manifest,
  PartRef,
  RecordKind,
} from '../../../../core/run-record/domain/manifest.js';
import type { PartEncoding, StoredPart } from '../../../../core/run-record/domain/part.js';
import type {
  AttemptCapture,
  CaptureState,
  CrIdentity,
  RecordSummary,
  StoredRecord,
} from '../../../../core/run-record/domain/records.js';

export function partOf(row: RunRecordPart): StoredPart {
  return {
    digest: row.digest,
    kind: row.kind,
    encoding: row.encoding as PartEncoding,
    bytes: row.bytes,
    createdAt: row.createdAt,
    json: row.bodyJson ?? null,
    blob: row.bodyBlob === null ? null : new Uint8Array(row.bodyBlob),
    purged: row.purgedAt === null ? null : { at: row.purgedAt, reason: row.purgeReason ?? '' },
  };
}

export function captureOf(row: RunRecordAttemptCapture): AttemptCapture {
  return {
    activityRecordId: row.activityRecordId,
    attemptNumber: row.attemptNumber,
    changeRequestId: row.changeRequestId,
    state: row.state as CaptureState,
    tries: row.tries,
    capturedAt: row.capturedAt,
    parts: row.parts as unknown as PartRef[],
    gaps: row.gaps as unknown as Gap[],
  };
}

export function summaryOf(row: Omit<RunRecord, 'manifest'>): RecordSummary {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    crNumber: row.crNumber,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    kind: row.kind as RecordKind,
    generation: row.generation,
    asOf: row.asOf,
    crStatus: row.crStatus,
    manifestDigest: row.manifestDigest.trim(),
    gaps: row.gaps as unknown as Gap[],
    createdAt: row.createdAt,
  };
}

export function recordOf(row: RunRecord): StoredRecord {
  return { ...summaryOf(row), manifest: row.manifest as unknown as Manifest };
}

// Every record column but the manifest, for a listing.
export const SUMMARY_SELECT = {
  id: true,
  changeRequestId: true,
  crNumber: true,
  customerId: true,
  repositoryId: true,
  kind: true,
  generation: true,
  asOf: true,
  crStatus: true,
  schemaVersion: true,
  manifestDigest: true,
  gaps: true,
  createdAt: true,
} as const;

export function identityOf(row: RunRecordCrIdentity): CrIdentity {
  return {
    changeRequestId: row.changeRequestId,
    crNumber: row.crNumber,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    baseSha: row.baseSha,
    startedAt: row.startedAt,
    deletedAt: row.deletedAt,
    row: (row.row as Record<string, unknown> | null) ?? null,
  };
}

// The cutoff, read from `shared.sweep_cursors`. Missing — the migration always writes it —
// records only from now on, never the whole history.
export function sinceOf(value: string | undefined): Date {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(parsed) ? new Date() : new Date(parsed);
}
