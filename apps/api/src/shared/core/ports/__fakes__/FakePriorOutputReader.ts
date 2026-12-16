// In-memory IPriorOutputReader over the executor's durable records. Optional
// explicit overrides keep focused gatherer tests independent of execution.

import type {
  IPriorOutputReader,
  PhaseOutput,
} from '../../../../change-requests/core/ports/PriorOutputReader.port.js';
import type { ActivityRecordRow, InMemoryStore } from './store.js';

export class FakePriorOutputReader implements IPriorOutputReader {
  private readonly outputs = new Map<string, Record<string, unknown>>();
  private readonly phaseOutputs = new Map<string, PhaseOutput[]>();

  constructor(private readonly store?: InMemoryStore) {}

  set(changeRequestId: string, activityType: string, output: Record<string, unknown>): void {
    this.outputs.set(key(changeRequestId, activityType), output);
  }

  // One phase's latest output of the type (`latestOutputsPerPhase`); a phase set twice keeps
  // the second.
  setForPhase(changeRequestId: string, activityType: string, entry: PhaseOutput): void {
    const k = key(changeRequestId, activityType);
    const kept = (this.phaseOutputs.get(k) ?? []).filter((e) => e.phaseId !== entry.phaseId);
    this.phaseOutputs.set(
      k,
      [...kept, entry].toSorted((a, b) => a.phaseNumber - b.phaseNumber),
    );
  }

  clear(): void {
    this.outputs.clear();
    this.phaseOutputs.clear();
  }

  latestOutputsPerPhase(changeRequestId: string, activityType: string): Promise<PhaseOutput[]> {
    const byPhase = new Map<string, PhaseOutput>();
    const seen = new Set<string>();
    for (const row of this.successful(changeRequestId, activityType)) {
      const phase =
        row.phaseId === null ? undefined : this.store?.implementationPhases.get(row.phaseId);
      if (
        phase?.changeRequestId !== changeRequestId ||
        this.store?.supersededPhases.has(phase.id) ||
        seen.has(phase.id)
      )
        continue;
      seen.add(phase.id);
      if (row.outputData !== null)
        byPhase.set(phase.id, {
          phaseId: phase.id,
          phaseNumber: phase.phaseNumber,
          recordId: row.id,
          output: row.outputData,
        });
    }
    for (const entry of this.phaseOutputs.get(key(changeRequestId, activityType)) ?? [])
      byPhase.set(entry.phaseId, entry);
    return Promise.resolve([...byPhase.values()].toSorted((a, b) => a.phaseNumber - b.phaseNumber));
  }

  latestCrLevelOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    return Promise.resolve(
      this.successful(changeRequestId, activityType).find((row) => row.phaseId === null)
        ?.outputData ?? null,
    );
  }

  latestOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null> {
    const seeded = this.outputs.get(key(changeRequestId, activityType));
    return Promise.resolve(
      seeded ?? this.successful(changeRequestId, activityType)[0]?.outputData ?? null,
    );
  }

  private successful(changeRequestId: string, activityType: string): ActivityRecordRow[] {
    return [...(this.store?.activityRecords.values() ?? [])]
      .filter((row) => {
        const panel = row.inputData?.['panel'];
        const member =
          panel !== null &&
          typeof panel === 'object' &&
          !Array.isArray(panel) &&
          (panel as Record<string, unknown>)['role'] === 'member';
        return (
          row.changeRequestId === changeRequestId &&
          row.activityType === activityType &&
          row.status === 'success' &&
          !member
        );
      })
      .toSorted(
        (a, b) =>
          (b.completedAt?.getTime() ?? Number.POSITIVE_INFINITY) -
            (a.completedAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
  }
}

function key(changeRequestId: string, activityType: string): string {
  return `${changeRequestId}::${activityType}`;
}
