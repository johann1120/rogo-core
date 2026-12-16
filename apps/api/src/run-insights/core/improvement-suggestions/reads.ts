// What the improvement suggestions kind reads beside the record (_plans/tech-debt-from-retros/
// top-improvements-tool.md, 5.2, 5.3): open work, change requests, a clone's commits, the history
// of past runs and their answers — each a small slice of a port the composition root already
// holds. Registered once per process (the api and the worker); the kind's context tools and its
// check read it when a run calls them, so the one kinds factory needs no wiring to be built.

import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { WorkItemReader } from '../../../work-tracking/core/ports/WorkItemReader.port.js';
import type { WorkItemsInFlight } from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import type { Analysis } from '../run-analysis/domain/analysis.js';
import type { RepositoryLog } from '../run-analysis/ports/RepositoryLog.port.js';
import type { ImprovementSuggestionStore } from './ports/ImprovementSuggestionStore.port.js';

// Rogo's own repository, where it is registered (production): where a `rogo_*` candidate's work,
// change requests and commits are looked for.
export interface RogoRepository {
  repositoryId: string;
  customerId: string;
}

export interface ImprovementReads {
  suggestions: Pick<ImprovementSuggestionStore, 'byAnalysis' | 'recent'>;
  // A past run's analysis, through the Run Analysis Service.
  answerOf(analysisId: string): Promise<Analysis | null>;
  workItems: Pick<WorkItemReader, 'list'>;
  inFlight: Pick<WorkItemsInFlight, 'openTargets'>;
  crs: Pick<ChangeRequestGateway, 'search' | 'similar' | 'summaries'>;
  log: RepositoryLog;
  customerOfRepository(repositoryId: string): Promise<string | null>;
  rogoRepository(): Promise<RogoRepository | null>;
}

let _reads: ImprovementReads | undefined;

export function registerImprovementReads(reads: ImprovementReads): void {
  _reads = reads;
}

export function getImprovementReads(): ImprovementReads {
  if (!_reads) throw new Error('ImprovementReads not wired. Call wireApiPorts() first.');
  return _reads;
}

export function resetImprovementReads(): void {
  _reads = undefined;
}
