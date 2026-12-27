import type { Experiment } from '@rogo/api-schemas';

import type { CrRunFacts } from '../run-tools/run-facts.js';
import type { DocumentSink } from './DocumentSink.port.js';

export interface FeatureRepository {
  readonly repositoryId: string;
  // Its folder in the run's workspace: the first part of every path of its files.
  readonly name: string;
  readonly sha: string;
}

/** What a run with no change request (an intake) reads beside its checkouts, and what it tries. */
export interface FeatureExperiments {
  // The run's facts for its tools; what it tries is saved to `sink`'s draft.
  open(
    runId: string,
    sink: DocumentSink,
    repositories: readonly FeatureRepository[],
  ): Promise<Partial<CrRunFacts>>;
  // Where its workspaces are: the pictures it takes are read there.
  folderOf(runId: string): Promise<string>;
  // What a run's draft says it tried.
  triedIn(draft: Record<string, unknown> | null): readonly Experiment[];
  // The model stopped: a check still running ends with it.
  stop(runId: string): void;
  // The run is over: its workspaces go.
  remove(runId: string): Promise<void>;
  // The workspaces of runs not in `openIds` go; how many went.
  sweep(openIds: readonly string[]): Promise<number>;
}

let _impl: FeatureExperiments | undefined;

export function registerFeatureExperiments(impl: FeatureExperiments): void {
  _impl = impl;
}

export function getFeatureExperiments(): FeatureExperiments {
  if (!_impl) {
    throw new Error('FeatureExperiments not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetFeatureExperiments(): void {
  _impl = undefined;
}
