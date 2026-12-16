// The workflow's progress activities for a `StateRuntime` built in a spec (one-cr-store 8.3): the
// run's first read and every checkpoint over one held progress, the ops applied as the store's rule
// applies them (`applyProgressOps`). The store's own checks — generation, version, receipts, the
// progress rule — are the CR store contract's (`CrStore.contract.ts`); this holds what was written.
//
// `initial`: what the store holds before the run (a continued run's progress — a snapshot is held
// as its progress); by default the change request's generation-zero draft. `gates`: each gate's
// attempts the run's first read returns, as the store reads them by placement (8.4).

import { type CrProgressState, type CrState, progressOfState } from '@rogo/api-schemas';

import {
  applyProgressOps,
  progressOps,
} from '../../src/change-requests/core/domain/cr-store/progress-ops.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { createDraftState } from '../../src/change-requests/core/state/index.js';
import {
  type EvidenceActivities,
  type GateRecords,
  StateRuntime,
} from '../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';

export interface MemoryProgress
  extends Pick<EvidenceActivities, 'readCrProgressFn' | 'applyCrChangesFn'> {
  // What the store holds now.
  current(): CrProgressState | null;
  // Every progress written, in order.
  readonly writes: CrProgressState[];
}

export function memoryProgress(
  initial?: CrState | CrProgressState,
  updatedAt = '2026-10-23T00:00:00.000Z',
  gates: Record<string, GateRecords> = {},
): MemoryProgress {
  let held: CrProgressState | null =
    initial === undefined ? null : structuredClone(progressOfState(initial));
  let version = 0;
  const writes: CrProgressState[] = [];
  return {
    writes,
    current: () => held,
    readCrProgressFn: ({ changeRequestId }) => {
      held ??= createDraftState({ crId: changeRequestId });
      return Promise.resolve({
        generation: held.generation,
        version,
        progress: { state: structuredClone(held), updatedAt },
        gates: structuredClone(gates),
      });
    },
    applyCrChangesFn: ({ changeRequestId, changes }) => {
      let next: CrProgressState = held ?? createDraftState({ crId: changeRequestId });
      for (const change of changes) next = applyProgressOps(next, change.ops) as CrProgressState;
      held = next;
      version += 1;
      writes.push(structuredClone(next));
      return Promise.resolve({
        generation: next.generation,
        version,
        progress: { state: structuredClone(next), updatedAt },
      });
    },
  };
}

// The `applyCrChangesFn` input a workflow sends to move `prior` to `next` (one `progressAdvanced`,
// the ops between them), at `version`, its operation id the revision's as the workflow derives it.
export function checkpointInput(
  prior: CrProgressState,
  next: CrProgressState,
  options: { version?: number; correlationId?: string; at?: string } = {},
) {
  return {
    changeRequestId: next.crId,
    fence: {
      generation: next.generation,
      version: options.version ?? 0,
      opId: `progress:${next.crId}:g${String(next.generation)}:s${String(next.seq)}`,
    },
    changes: [
      {
        kind: 'progressAdvanced' as const,
        from: { generation: prior.generation, seq: prior.seq },
        ops: progressOps(prior, next) as { path: string[]; value?: unknown }[],
        at: options.at ?? '2026-10-23T12:00:00.000Z',
        correlationId: options.correlationId ?? 'corr',
      },
    ],
    correlationId: options.correlationId ?? 'corr',
  };
}

// A run that continues `state` (a continue-as-new, a recovery's restart: `continues`), on the same
// activities as another run but with the store holding `state` — read first, as the workflow does.
export async function continuedRuntime(
  input: CrWorkflowInput,
  activities: EvidenceActivities,
  state: CrState | CrProgressState,
  gates: Record<string, GateRecords> = {},
): Promise<StateRuntime> {
  const progress = memoryProgress(state, undefined, gates);
  const runtime = new StateRuntime(
    { ...input, continues: true },
    {
      ...activities,
      readCrProgressFn: progress.readCrProgressFn,
      applyCrChangesFn: progress.applyCrChangesFn,
    },
  );
  await runtime.start();
  return runtime;
}
