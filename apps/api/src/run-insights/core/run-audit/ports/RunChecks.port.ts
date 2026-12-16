// What the Run Audit Service asks of the Run Analysis Service (_plans/cr-retro/run-audit-service.md,
// "Where it sits"): run a check set over a record and keep the answer, read an answer and its
// findings back, find a CR's final record, and walk the final records in seal order. Never the record store: records are
// read only through the analysis service (arch.run-audit).

import type { RunAnalysisService } from '../../run-analysis/RunAnalysisService.js';

export type RunChecks = Pick<
  RunAnalysisService,
  'runChecks' | 'answerOf' | 'findingsOf' | 'finalRecordsSince' | 'resolveScope'
>;
