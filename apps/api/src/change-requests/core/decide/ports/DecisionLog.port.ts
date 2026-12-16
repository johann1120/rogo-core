// The record of every question put to a decision model, and the labels it is measured against
// (_plans/jev/jev-pilots-implementation.md 1.2, 2.2): one `change_requests.model_decisions` row per
// (purpose, subject), claimed before the call, and its `change_requests.decision_labels`, one per
// (decision, question, source).
//
// A row is claimed `pending` before the model is called, so a second asker of the same subject
// finds it and makes no call of its own; it is completed with the answer, or with why there is
// none. A call that never reaches a model (`no_route`, `off`) writes no row.

import type { Answer, DecisionQuestion, DecisionSubject } from '../types.js';

export type DecisionOutcome = 'pending' | 'ok' | 'timeout' | 'failed';

// The mode the purpose declared when the row was asked (`purposes.ts`).
export type DeclaredMode = 'shadow' | 'advise';

// One model tried for a row: the configured model first, then each fallback in order, once.
export interface DecisionAttempt {
  // `<provider>/<served name>`.
  readonly model: string;
  readonly modelEntryId: string;
  readonly outcome: 'ok' | 'no_route' | 'timeout' | 'failed';
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number | null;
  // As the provider named the model that answered; null when none did.
  readonly modelVersion: string | null;
  // Why it failed, in words; null on `ok`.
  readonly detail: string | null;
}

export interface DecisionClaim {
  // Made before the call.
  readonly id: string;
  readonly purpose: string;
  readonly questionVersion: number;
  readonly mode: DeclaredMode;
  readonly subject: DecisionSubject;
  readonly clientId: string | null;
  readonly customerId: string | null;
  readonly repositoryId: string | null;
  readonly changeRequestId: string | null;
  readonly correlationId: string | null;
  // As sent: scrubbed, `unknown` added, options in the order the model read them.
  readonly questions: readonly DecisionQuestion[];
  // Scrubbed, at most 1,000 characters, always kept: what a person labels by.
  readonly stateSummary: string;
  // The whole state as sent, scrubbed; only with CAPTURE_AGENT_CONTENT.
  readonly state: string | null;
  readonly createdAt: Date;
}

export interface DecisionCompletion {
  readonly outcome: Exclude<DecisionOutcome, 'pending'>;
  // The answering model (`<provider>/<served name>`), its entry and version; on a failure, the
  // last model tried, and no version.
  readonly model: string | null;
  readonly provider: string | null;
  readonly modelEntryId: string | null;
  readonly modelVersion: string | null;
  readonly attempts: readonly DecisionAttempt[];
  // Null unless `ok`.
  readonly answers: Readonly<Record<string, Answer>> | null;
  // Summed over the attempts.
  readonly tokensInput: number;
  readonly durationMs: number;
  // USD summed over the attempts; null when any attempt that reached a model is unpriced.
  readonly costUsd: number | null;
  readonly completedAt: Date;
}

export interface DecisionRow extends DecisionClaim {
  readonly outcome: DecisionOutcome;
  readonly model: string | null;
  readonly provider: string | null;
  readonly modelEntryId: string | null;
  readonly modelVersion: string | null;
  readonly attempts: readonly DecisionAttempt[];
  readonly answers: Readonly<Record<string, Answer>> | null;
  readonly tokensInput: number;
  readonly durationMs: number | null;
  readonly costUsd: number | null;
  readonly completedAt: Date | null;
}

// Where a label came from, reported apart and never mixed: a person's action or the operator at
// the CLI; something that happened afterwards; a regex's opinion.
export type LabelSource = 'person' | 'outcome' | 'weak';

export interface DecisionLabel {
  readonly decisionId: string;
  readonly questionId: string;
  readonly source: LabelSource;
  // An option key, a level index, `true`/`false`, or an observation outside the options (a
  // cancel at a park).
  readonly value: unknown;
  // An actor id, or the rule that labelled (`outcome:resume-completed`, `weak:RISKY_BASH:rm`).
  readonly labelledBy: string;
  readonly labelledAt: Date;
}

export type ClaimResult =
  | { readonly claimed: true; readonly row: DecisionRow }
  // The subject was asked already: its row as it is now, `pending` or complete.
  | { readonly claimed: false; readonly row: DecisionRow };

export interface DecisionReportRow {
  readonly row: DecisionRow;
  readonly labels: readonly DecisionLabel[];
}

export interface IDecisionLog {
  // The row for a subject, `pending`, unless the subject has one already (a unique violation is
  // "already asked").
  claim(claim: DecisionClaim): Promise<ClaimResult>;
  complete(id: string, completion: DecisionCompletion): Promise<void>;
  // Writes the label, replacing one of the same decision, question and source — except a
  // `person` label, which is never replaced: `written: false` then.
  label(label: DecisionLabel): Promise<{ written: boolean }>;
  bySubject(purpose: string, subject: DecisionSubject): Promise<DecisionRow | null>;
  // One row by its id, whatever its subject; null when there is none.
  get(id: string): Promise<DecisionRow | null>;
  // The purpose's answered rows that no person has labelled yet, newest first; rows of the
  // subject kinds in `exceptSubjectKinds` left out (`decide:try`'s, 3.2).
  unlabelled(
    purpose: string,
    options: { limit: number; exceptSubjectKinds?: readonly string[] },
  ): Promise<DecisionRow[]>;
  // The purpose's rows with their labels, oldest first; `since` bounds `createdAt`.
  forReport(purpose: string, options: { since?: Date }): Promise<DecisionReportRow[]>;
}

let _impl: IDecisionLog | undefined;

export function registerDecisionLog(impl: IDecisionLog): void {
  _impl = impl;
}

export function getDecisionLog(): IDecisionLog {
  if (!_impl) {
    throw new Error('IDecisionLog not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetDecisionLog(): void {
  _impl = undefined;
}
