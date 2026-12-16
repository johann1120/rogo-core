// The analyses (_plans/cr-retro/run-analysis-service.md, 5.1): written as asked, moved through
// their states, ended once. An ended analysis is never changed (the database refuses it).

import type { Analysis, AnalysisEnd, AnalysisState, NewAnalysis } from '../domain/analysis.js';

export interface AnalysisFilter {
  changeRequestId?: string;
  conversationId?: string;
  askedByActivityId?: string;
  customerId?: string;
  states?: readonly AnalysisState[];
  limit?: number;
}

export interface AnalysisStore {
  create(analysis: NewAnalysis): Promise<Analysis>;
  // queued → running; false when it is not queued any more.
  markRunning(analysisId: string): Promise<boolean>;
  // Ends a queued or running analysis; false when it had already ended (left as it was).
  end(analysisId: string, end: AnalysisEnd): Promise<boolean>;
  get(analysisId: string): Promise<Analysis | null>;
  list(filter: AnalysisFilter): Promise<Analysis[]>;
}
