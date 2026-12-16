// An analysis (_plans/cr-retro/run-analysis-service.md, 5.2): one question about runs, who asked
// it, how it was answered and what it cost. Rule-based and model-based answers share this shape,
// so a caller treats them alike. Its state moves until it ends; then it never changes.

import type { Asker } from './asker.js';
import type { RunScopeRequest } from './scope.js';

export type AnalysisState = 'queued' | 'running' | 'answered' | 'failed' | 'unavailable';
export type Analyst = 'rules' | 'model';

export interface Analysis {
  id: string;
  asker: Asker;
  customerId: string | null;
  changeRequestId: string | null;
  conversationId: string | null;
  scopeRequest: RunScopeRequest;
  recordIds: string[];
  analyst: Analyst;
  // A check set or check ids (rules); null for a model.
  checks: string[] | null;
  // The analysis kind (model); null for rules.
  kind: string | null;
  question: string | null;
  // What the asker tells the analyst besides the question.
  primer: string | null;
  state: AnalysisState;
  answerText: string | null;
  answer: Record<string, unknown> | null;
  evidence: unknown[] | null;
  error: string | null;
  model: string | null;
  harness: string | null;
  subscriptionLink: Record<string, unknown> | null;
  tokensInput: number | null;
  tokensOutput: number | null;
  costUsd: number | null;
  durationMs: number | null;
  // How the run reached its model (tokens-and-cost-everywhere 5.2): `subscription` | `api_key` |
  // `none`. Null on an analysis from before it was kept, or one that never ran a model.
  authMode: string | null;
  // The cached share of tokensInput; null when unknown (never a 0 nobody measured).
  tokensCachedInput: number | null;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
}

export type NewAnalysis = Pick<
  Analysis,
  | 'id'
  | 'asker'
  | 'customerId'
  | 'changeRequestId'
  | 'conversationId'
  | 'scopeRequest'
  | 'recordIds'
  | 'analyst'
  | 'checks'
  | 'kind'
  | 'question'
  | 'state'
> & { primer?: string | null };

// How an analysis ended.
export type AnalysisEnd =
  | {
      state: 'answered';
      answerText: string | null;
      answer: Record<string, unknown> | null;
      evidence: unknown[] | null;
      usage?: AnalysisUsage;
    }
  | { state: 'failed' | 'unavailable'; error: string; usage?: AnalysisUsage };

export interface AnalysisUsage {
  model?: string | null;
  harness?: string | null;
  subscriptionLink?: Record<string, unknown> | null;
  tokensInput?: number | null;
  tokensOutput?: number | null;
  costUsd?: number | null;
  durationMs?: number | null;
  authMode?: string | null;
  tokensCachedInput?: number | null;
}
