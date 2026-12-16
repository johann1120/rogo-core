// The two checkpoints' text for the convergence question (verified-review-cycle 8.2): the
// checkpoint the round before judged and the one the round that did not converge judged, as the
// per-part diff between them — each changed, added or removed part with its value before and
// after. Read the way the change request page reads every round (`snapshot-checkpoints.ts`,
// `gateCheckpointsOf`): the current run's records, the frozen definitions, each contract's own
// protocol adapter. The workflow keeps no whole delivery (`step-output-projection.ts`), so the
// text is read here, in an activity, and handed back bounded.
//
// Read-only. A gate whose checkpoints cannot be read is answered with why, never thrown on: the
// question is asked either way.

import { truncate } from '@rogo/api-schemas/primitives';
import { currentRunRecordsOf } from '../domain/run-history-scope.js';
import type { SnapshotCheckpoint, SnapshotPartChange } from '../domain/snapshot.js';
import type { GateCheckpointsInput } from '../domain/snapshot-checkpoints.js';
import { gateCheckpointsOf } from '../domain/snapshot-checkpoints.js';
import type { IActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';

export interface ConvergenceCheckpointsInput {
  changeRequestId: string;
  // The doer delivery the round that did not converge judged: checkpoint N+1.
  recordId: string;
}

export type ConvergenceCheckpointsResult = { text: string } | { unavailable: string };

export interface ConvergenceCheckpointsPorts {
  changeRequests: Pick<IChangeRequestService, 'readDefinition'>;
  activityRecords: Pick<IActivityRecordRepository, 'listForChangeRequest'>;
  lookup: GateCheckpointsInput['lookup'];
}

// The diff's bound, inside the question's own (`CONVERGENCE_QUESTION_MAX_CHARS`).
export const CONVERGENCE_CHECKPOINTS_MAX_CHARS = 16_000;
// One side of one part.
const SIDE_MAX_CHARS = 2500;

export async function convergenceCheckpoints(
  input: ConvergenceCheckpointsInput,
  ports: ConvergenceCheckpointsPorts,
): Promise<ConvergenceCheckpointsResult> {
  const recorded = await ports.changeRequests.readDefinition(input.changeRequestId);
  const records = await currentRunRecordsOf(input.changeRequestId, {
    records: ports.activityRecords,
  });
  const checkpoint = gateCheckpointsOf({
    records,
    // No recorded definitions (a change request from before they were frozen): the code's own.
    ...(recorded !== null && { definition: { cr: recorded.cr, phase: recorded.phase } }),
    lookup: ports.lookup,
  })
    .flatMap((gate) => gate.checkpoints)
    .find((candidate) => candidate.recordId === input.recordId);
  if (checkpoint === undefined) {
    return { unavailable: `delivery ${input.recordId} is no checkpoint of a gate this run reads` };
  }
  if (checkpoint.diff === null) {
    return { unavailable: `delivery ${input.recordId} is its gate's first checkpoint` };
  }
  return { text: renderCheckpointDiff(checkpoint) };
}

/** A checkpoint's diff from the one before, as the question shows it: every part that moved. */
export function renderCheckpointDiff(checkpoint: SnapshotCheckpoint): string {
  const diff = checkpoint.diff;
  if (diff === null) return `Checkpoint ${String(checkpoint.round)} is the first.`;
  const head = [
    `Checkpoint ${String(diff.fromRound)} (\`${diff.fromRecordId}\`) → checkpoint ` +
      `${String(checkpoint.round)} (\`${checkpoint.recordId}\`), ${checkpoint.producer}: ` +
      `${String(diff.changed.length)} part(s) changed, ${String(diff.added.length)} added, ` +
      `${String(diff.removed.length)} removed, ${String(diff.unchanged.length)} unchanged.`,
    ...(diff.claims.added.length + diff.claims.changed.length + diff.claims.removed.length > 0
      ? [
          `Claims: added ${list(diff.claims.added)}; changed ${list(diff.claims.changed)}; ` +
            `removed ${list(diff.claims.removed)}.`,
        ]
      : []),
  ].join('\n');
  const parts = [
    ...diff.changed.map((change) => partText('changed', change)),
    ...diff.added.map((change) => partText('added', change)),
    ...diff.removed.map((change) => partText('removed', change)),
  ];
  let text = head;
  for (const [index, part] of parts.entries()) {
    const next = `${text}\n\n${part}`;
    if (next.length > CONVERGENCE_CHECKPOINTS_MAX_CHARS) {
      return `${text}\n\n… ${String(parts.length - index)} more part(s) not shown: the change request page shows every round's checkpoint.`;
    }
    text = next;
  }
  return text;
}

function partText(kind: 'changed' | 'added' | 'removed', change: SnapshotPartChange): string {
  return [
    `### \`${change.part}\` (${kind})`,
    ...(change.before === null ? [] : ['Before:', fenced(change.before.text)]),
    ...(change.after === null ? [] : ['After:', fenced(change.after.text)]),
  ].join('\n');
}

function fenced(text: string): string {
  return ['```', truncate(text, SIDE_MAX_CHARS, { noting: true }), '```'].join('\n');
}

function list(ids: readonly string[]): string {
  return ids.length === 0 ? 'none' : ids.map((id) => `\`${id}\``).join(', ');
}
