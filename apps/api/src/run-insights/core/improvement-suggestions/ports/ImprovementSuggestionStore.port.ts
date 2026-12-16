// The Improvement Suggestion Service's history store (_plans/tech-debt-from-retros/
// top-improvements-tool.md, 3.1): schema `run_insights`, held to one contract by its fake and its
// Prisma adapter (test/port-contracts/ImprovementSuggestionStore.contract.ts). Rows only: whether a
// run has ended is read from its analysis, never here.

import type { ImprovementSuggestion, NewImprovementSuggestion } from '../domain.js';

export interface SuggestionPageCursor {
  createdAt: Date;
  id: string;
}

export interface ImprovementSuggestionStore {
  create(suggestion: NewImprovementSuggestion): Promise<ImprovementSuggestion>;
  get(id: string): Promise<ImprovementSuggestion | null>;
  // The run whose analysis this is; null for any other analysis.
  byAnalysis(analysisId: string): Promise<ImprovementSuggestion | null>;
  // The newest run of a scope (a customer's, or across every customer for null).
  latest(customerId: string | null): Promise<ImprovementSuggestion | null>;
  // A scope's runs, newest first, after the cursor, at most `limit`.
  list(input: {
    customerId: string | null;
    limit: number;
    after?: SuggestionPageCursor;
  }): Promise<ImprovementSuggestion[]>;
  // The newest `limit` runs of a scope: whether their analysis ended is the service's read.
  recent(customerId: string | null, limit: number): Promise<ImprovementSuggestion[]>;
  // One start per scope at a time across processes; a lease that expires frees itself.
  takeLease(scopeKey: string, holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(scopeKey: string, holder: string): Promise<void>;
}
