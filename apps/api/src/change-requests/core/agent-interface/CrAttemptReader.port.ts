// What `explain_cr` reads of a parked change request's failed attempt
// (_plans/cr-diagnosis-finds-the-cause.md 2.2-2.3): the record's status and cause chain, its
// session rows and its captured turns, as stored. Every number and sentence made from them is
// `attempt.ts`'s; an adapter only reads.

import type { ToolNameCount } from '../timing/timing-report.js';

// One `agent_sessions` row of the record.
export interface CrAttemptSession {
  harness: string | null;
  // The model that answered, else the one asked for.
  model: string | null;
  stopReason: string | null;
  numTurns: number | null;
  costUsd: number | null;
  startedAt: Date;
}

export interface CrAttemptRead {
  activityRecordId: string;
  status: string;
  // `activity_records.error_detail` as stored: `[{ name, message, code? }]`, innermost last; null
  // when none was written.
  errorDetail: unknown;
  // The executor's own submit counts, written at close; null when it wrote none (a thrown run).
  submitAttempts: number | null;
  submitRejections: number | null;
  // Oldest first.
  sessions: CrAttemptSession[];
  // How many `agent_turns` rows the record has.
  turnsRecorded: number;
  // Its tool calls per name, out of `agent_turns.tool_calls`, as `cr_timing` reads them.
  toolCalls: ToolNameCount[];
}

export interface CrAttemptReader {
  // The record's attempt; null when there is no such record.
  read(activityRecordId: string): Promise<CrAttemptRead | null>;
}

let _impl: CrAttemptReader | undefined;

export function registerCrAttemptReader(impl: CrAttemptReader): void {
  _impl = impl;
}

export function getCrAttemptReader(): CrAttemptReader {
  if (!_impl) {
    throw new Error('CrAttemptReader not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetCrAttemptReader(): void {
  _impl = undefined;
}
