// The findings (_plans/cr-retro/run-analysis-service.md, 5.1): append-only.

import type { Finding } from '../domain/finding.js';

export type NewFinding = Omit<Finding, 'createdAt'>;

export interface FindingStore {
  add(findings: readonly NewFinding[]): Promise<void>;
  byId(findingId: string): Promise<Finding | null>;
  ofAnalysis(analysisId: string): Promise<Finding[]>;
  ofRecord(recordId: string): Promise<Finding[]>;
  // The same finding in other runs, newest first.
  byFingerprint(fingerprint: string, limit: number): Promise<Finding[]>;
}
