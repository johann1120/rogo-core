// The changes of the workflow's progress (_plans/one-cr-store.md, 8.2): `doc.progress`, the
// `CrProgressState` shape — where the change request stands, its park, its gates' budgets, its counters,
// the stop as the run holds it, its delivery, a design correction and the run it restarted — which
// `change_requests.cr_state` held until Phase 8. `changes.ts` lists them in the closed `CrChange`
// union; `apply-progress.ts` holds their rules.
//
//   progressWritten   a whole progress, by what writes it:
//                       `reset`        a stranded reset's draft (no progress before, sequence 0)
//                       `project`      the api moving it on (a pause applied while no workflow runs,
//                                      a redo's reset, a recovery's new run)
//                       `cancelDraft`  a draft cancelled before its start was claimed
//                       `restart`      a recovery restart's reserved generation (sequence 0), after
//                                      `recoveryStarted` moved the document's generation in the same
//                                      write
//   progressAdvanced  the workflow's checkpoint: the ops that turn the progress it last read
//                     (`from`, its generation and sequence) into the one it decided on
//                     (`progress-ops.ts`) — what changed, never the whole state again
//
// Each carries the time it is stamped with (`at`, the progress's `updatedAt` and its event's) and
// the correlation id and reason of its `cr.state.changed` event, so the event a write appends is a
// function of the change and the document it is applied to — the fake and Postgres append the same.

import { crProgressStateSchema } from '@rogo/api-schemas';
import { z } from 'zod';

const at = z.iso.datetime();
const count = z.number().int().nonnegative();

const progressWritten = z.strictObject({
  kind: z.literal('progressWritten'),
  mode: z.enum(['reset', 'project', 'cancelDraft', 'restart']),
  state: crProgressStateSchema,
  at,
  correlationId: z.string().min(1),
  reason: z.string().optional(),
});

const progressOp = z.strictObject({
  path: z.array(z.string()),
  // Absent: the key is removed.
  value: z.unknown().optional(),
});

const progressAdvanced = z.strictObject({
  kind: z.literal('progressAdvanced'),
  from: z.strictObject({ generation: count, seq: count }),
  ops: z.array(progressOp),
  at,
  correlationId: z.string().min(1),
  reason: z.string().optional(),
});

// Spread at the end of `crChangeSchema`'s variants.
export const PROGRESS_CHANGES = [progressWritten, progressAdvanced] as const;

export type ProgressChange = z.infer<(typeof PROGRESS_CHANGES)[number]>;

export const PROGRESS_CHANGE_KINDS: ReadonlySet<string> = new Set([
  'progressWritten',
  'progressAdvanced',
]);
