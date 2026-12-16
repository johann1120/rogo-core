// What a rules analysis answers (_plans/cr-retro/run-audit-service.md, 2.0): each check's outcome
// on each record — its status, how many findings it filed, its metrics and its rows — and a
// summary of each record it read. An audit or a retrospective folds it without reading the record
// again; the findings themselves are read with `findingsOf`.

import type { Analysis } from './analysis.js';

// One row a check emits beside its metrics (`run.numbers`, `run.document_ledger`, `run.attempts`):
// flat, so a store can keep it as a table row.
export type CheckRow = Record<string, string | number | boolean | null>;

export interface AnsweredOutcome {
  recordId: string;
  checkId: string;
  status: 'pass' | 'fail' | 'not_applicable' | 'error';
  // How many findings it filed.
  findings: number;
  metrics: Record<string, number>;
  // Absent for a check that emits none.
  rows?: CheckRow[];
  error?: string;
}

// A record the analysis read, as an audit's header needs it. Dates are ISO strings.
export interface AnsweredRecord {
  recordId: string;
  changeRequestId: string;
  crNumber: number;
  customerId: string | null;
  repositoryId: string | null;
  kind: 'final' | 'snapshot';
  // The CR's status the record was made at.
  crStatus: string | null;
  // The moment the record describes.
  asOf: string;
  // When a final record was sealed; null for a snapshot.
  sealedAt: string | null;
}

export interface RulesAnswer {
  outcomes: AnsweredOutcome[];
  // Empty on an analysis answered before records were summarised.
  records: AnsweredRecord[];
}

// A rules analysis's answer, typed; null for a model analysis or one not answered.
export function rulesAnswerOf(analysis: Pick<Analysis, 'analyst' | 'answer'>): RulesAnswer | null {
  if (analysis.analyst !== 'rules' || analysis.answer === null) return null;
  const { outcomes, records } = analysis.answer;
  if (!Array.isArray(outcomes)) return null;
  return {
    outcomes: outcomes as AnsweredOutcome[],
    records: Array.isArray(records) ? (records as AnsweredRecord[]) : [],
  };
}
