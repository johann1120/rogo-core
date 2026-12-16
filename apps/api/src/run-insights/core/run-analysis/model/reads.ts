// What a model analysis's tools and gate read through (_plans/cr-retro/run-analysis-service.md,
// 6.3, 6.4): the record ports, the findings and the checkouts' git reads. Registered where the
// service is wired, in both processes: the worker runs analyses, the api answers conversations.

import type { RecordToolsDeps } from './record-tools.js';

export interface RunAnalysisReads extends RecordToolsDeps {
  // The files at a commit, for a citation's path.
  files(repositoryId: string, sha: string): Promise<ReadonlySet<string> | null>;
}

let _reads: RunAnalysisReads | undefined;

export function registerRunAnalysisReads(reads: RunAnalysisReads): void {
  _reads = reads;
}

export function getRunAnalysisReads(): RunAnalysisReads {
  if (!_reads) throw new Error('RunAnalysisReads not wired. Call wireSharedPorts() first.');
  return _reads;
}

export function resetRunAnalysisReads(): void {
  _reads = undefined;
}
