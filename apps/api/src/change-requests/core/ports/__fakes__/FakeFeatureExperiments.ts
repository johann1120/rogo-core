import type { Experiment } from '@rogo/api-schemas';

import type { CrRunFacts } from '../../run-tools/run-facts.js';
import { experimentsOf } from '../../verification/experiment-log.js';
import type { DocumentSink } from '../DocumentSink.port.js';
import type { FeatureExperiments, FeatureRepository } from '../FeatureExperiments.port.js';

export class FakeFeatureExperiments implements FeatureExperiments {
  readonly opened: { runId: string; repositories: readonly FeatureRepository[] }[] = [];
  readonly stopped: string[] = [];
  readonly removed: string[] = [];
  private readonly workspaces = new Set<string>();
  private facts: Partial<CrRunFacts> = {};

  constructor(private readonly base = '/fake/data/worktrees/experiments') {}

  setFacts(facts: Partial<CrRunFacts>): void {
    this.facts = facts;
  }

  occupy(runId: string): void {
    this.workspaces.add(runId);
  }

  occupied(): string[] {
    return [...this.workspaces].toSorted((a, b) => a.localeCompare(b));
  }

  open(
    runId: string,
    _sink: DocumentSink,
    repositories: readonly FeatureRepository[],
  ): Promise<Partial<CrRunFacts>> {
    this.opened.push({ runId, repositories });
    return Promise.resolve(this.facts);
  }

  folderOf(runId: string): Promise<string> {
    return Promise.resolve(`${this.base}/intake-${runId}`);
  }

  triedIn(draft: Record<string, unknown> | null): readonly Experiment[] {
    return experimentsOf(draft);
  }

  stop(runId: string): void {
    this.stopped.push(runId);
  }

  remove(runId: string): Promise<void> {
    this.removed.push(runId);
    this.workspaces.delete(runId);
    return Promise.resolve();
  }

  sweep(openIds: readonly string[]): Promise<number> {
    const kept = new Set(openIds);
    const left = [...this.workspaces].filter((runId) => !kept.has(runId));
    for (const runId of left) this.workspaces.delete(runId);
    return Promise.resolve(left.length);
  }
}
