// The record of every question Ask put to a model: one `model_asks` row each
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b).

import type { AskExecutionAudit } from '../evidence-audit.js';
import type { AskOutcome } from '../types.js';

export interface AskRecord {
  // Made before the question is put (stage 4, 7c), so `ask()` returns it and a caller links its
  // own row to what the question cost.
  id: string;
  purpose: string;
  // `<route>/<model>`, or '' when no model was configured.
  model: string;
  // The provider the question went to and the model entry `model` names
  // (llm-provider-design D15). Null when it went to none (`no_model`, rows
  // that could not be read), and the entry null when no entry names `model`.
  provider: string | null;
  modelEntryId: string | null;
  clientId: string | null;
  customerId: string | null;
  repositoryId: string | null;
  // The change request the question was about (run-logging 2.6); null when none.
  changeRequestId: string | null;
  outcome: AskOutcome;
  repairs: number;
  // Question-local evidence usage, including failed attempts and the shape repair; no bodies.
  toolCalls: number | null;
  partsRead: string[] | null;
  executionAudit?: AskExecutionAudit | null;
  tokensInput: number;
  tokensOutput: number;
  durationMs: number;
  // USD; null when not priced.
  costUsd: number | null;
  correlationId: string | null;
  // Only with CAPTURE_AGENT_CONTENT.
  prompt: string | null;
  // The last reply: whole with CAPTURE_AGENT_CONTENT; without it, a question that did not end
  // `ok` still keeps it as failure evidence (bounded, scrubbed — `failureEvidence`), so a failed
  // ask says what the model answered (run-logging 2.6).
  reply: string | null;
  // Each reply that did not fit the schema and why, in order — what was sent back to the model.
  // Kept whatever CAPTURE_AGENT_CONTENT says: it is not model content. Null when none failed.
  schemaErrors: AskSchemaError[] | null;
}

export interface AskSchemaError {
  // 1-based: the reply it is about.
  reply: number;
  errors: string;
}

// One past question of a purpose, as the model-uses readiness check reads it
// (_plans/dispatcher-keeps-work-moving.md 1.4): how it ended and when it was recorded.
export interface AskHistoryRow {
  outcome: AskOutcome;
  at: Date;
}

export interface IAskLog {
  // Best-effort: a record that cannot be written never fails the question.
  record(row: AskRecord): Promise<void>;
  // The last `limit` questions of one purpose, newest first; fewer when fewer were asked.
  recent(purpose: string, limit: number): Promise<AskHistoryRow[]>;
}

let _impl: IAskLog | undefined;

export function registerAskLog(impl: IAskLog): void {
  _impl = impl;
}

export function getAskLog(): IAskLog {
  if (!_impl) {
    throw new Error('IAskLog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetAskLog(): void {
  _impl = undefined;
}
