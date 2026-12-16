// Fixture record views for the audit checks (_plans/cr-retro/run-audit-service.md, phase 2): a
// RecordView as RecordViewBuilder would build it from a sealed record, written in code so each
// check case states only what it is about. Rows carry the record's JSON shapes — Prisma's field
// names, ISO dates, decimals as strings.

import type {
  AttemptView,
  RecordView,
} from '../../../src/run-insights/core/run-analysis/checks/record-view.js';

type Row = Record<string, unknown>;

export const AS_OF = '2026-10-05T12:00:00.000Z';

// `minutes` after 10:00 on the record's day.
export function at(minutes: number): string {
  return new Date(Date.parse('2026-10-05T10:00:00.000Z') + minutes * 60_000).toISOString();
}

export function viewOf(over: Partial<RecordView> = {}): RecordView {
  return {
    recordId: 'rec-1',
    changeRequestId: 'cr-1',
    crNumber: 7,
    kind: 'final',
    asOf: AS_OF,
    crStatus: 'completed',
    customerId: 'customer-1',
    repositoryId: 'repo-1',
    cr: { id: 'cr-1', startedAt: at(0), completedAt: at(90) },
    org: null,
    requirements: null,
    attempts: [],
    phases: [],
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
    ...over,
  };
}

export interface AttemptOver extends Partial<AttemptView> {
  activityType: string;
}

// An attempt that started at `start` minutes and ran `minutes`, ending `success`.
export function attemptOf(over: AttemptOver, start = 0, minutes = 5): AttemptView {
  const activityRecordId = over.activityRecordId ?? `${over.activityType}-rec`;
  const attemptNumber = over.attemptNumber ?? 1;
  return {
    key: `${activityRecordId}#${String(attemptNumber)}`,
    activityRecordId,
    attemptNumber,
    status: 'success',
    phaseId: null,
    stepKey: `${over.activityType}/cycle-1`,
    startedAt: at(start),
    completedAt: at(start + minutes),
    errorMessage: null,
    headAtStart: null,
    deliveredSha: null,
    deploySha: null,
    timing: null,
    caps: null,
    trigger: null,
    documentsDelivered: null,
    submitAttempts: null,
    submitRejections: null,
    inputData: null,
    outputData: null,
    sessions: [],
    modelRequests: [],
    turns: [],
    comments: [],
    tickets: [],
    transcriptRoles: [],
    codeRole: null,
    ...over,
  };
}

// `documents_delivered`: [id, severity] pairs, and what else the resolution said.
export function deliveryOf(
  docs: [string, string][],
  extra: {
    mode?: string;
    fallbackReason?: string;
    truncated?: string[];
    claimsNotDelivered?: Row[];
  } = {},
): Row {
  return {
    profileDigest: 'digest',
    mode: extra.mode ?? 'pinned',
    ...(extra.fallbackReason !== undefined && { fallbackReason: extra.fallbackReason }),
    delivered: docs.map(([id, severity]) => ({
      id,
      digest: 'd',
      severity,
      evidence: 'cite_file',
      delivery: 'inline',
    })),
    truncated: extra.truncated ?? [],
    ...(extra.claimsNotDelivered !== undefined && { claimsNotDelivered: extra.claimsNotDelivered }),
  };
}

// A conformance row as the gate stamps it.
export function claimOf(documentId: string, verified = 'checked', severity = 'blocking'): Row {
  return { documentId, status: 'holds', locator: 'src/a.ts', verified, severity };
}

export function attestationOf(
  activityType: string,
  documentId: string,
  assessment = 'confirmed',
  reason?: string,
): Row {
  return { activityType, documentId, assessment, ...(reason !== undefined && { reason }) };
}

export function sessionOf(over: Row = {}): Row {
  return {
    id: 'session-1',
    model: 'claude-sonnet-5-5',
    harness: 'claude_code',
    provider: null,
    apiCostUsd: '0.5000000000',
    tokensInput: 1000,
    tokensOutput: 200,
    startedAt: at(0),
    endedAt: at(4),
    metadata: {},
    ...over,
  };
}

export function ticketOf(over: Row = {}): { row: Row; events: Row[] } {
  return {
    row: {
      id: 'ticket-1',
      kind: 'user_session',
      activityType: 'solution_architect',
      status: 'resolved',
      createdAt: at(1),
      resolvedAt: at(31),
      ...over,
    },
    events: [],
  };
}

export function eventOf(eventType: string, eventData: Row, id = `event-${eventType}`): Row {
  return { id, eventType, eventData, createdAt: at(10), changeRequestId: 'cr-1' };
}
