// The work tracking agent interface's signal tool (_plans/work-tracking-agent-interface.md, 4.7):
// `recent_work_signals`, for an agent that missed a hook — the `work.signal.*` the watch and the
// proposals wrote, read back from the signal outbox, newest first, bounded. Each is what its hook
// carried (ids, display numbers, the state, the suggested tool and a pending approval's link,
// never record text) with the cause key its event id was made from.
//
// The name is the work tracking interface's own: the change request interface's is
// `recent_signals` (`../../change-requests/agent-interface/signal-tools.ts`), so one bot can hold
// both servers.

import { z } from 'zod';

import { workSignalDataSchema, workSignalTypeSchema } from './signals.js';

// ── Inputs ──────────────────────────────────────────────────────────────────

// Newest first, of one customer (every tool takes its customer, 2.2); of one work item, some
// types, or written since an instant within it.
export const recentWorkSignalsInputSchema = z.object({
  customerId: z.uuid(),
  // The signals about this work item (`ready_to_close`, `plan_moved`, `stale`); a proposal's
  // `proposal_decided` is about the proposal and is found by customer or type.
  workItemId: z.uuid().optional(),
  types: z.array(workSignalTypeSchema).min(1).max(4).optional(),
  // ISO 8601: signals written at or after it.
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export const WORK_SIGNAL_TOOL_INPUTS = {
  recent_work_signals: recentWorkSignalsInputSchema,
} as const;

export type WorkSignalToolName = keyof typeof WORK_SIGNAL_TOOL_INPUTS;

// ── Results ─────────────────────────────────────────────────────────────────

export const recentWorkSignalSchema = z.object({
  // The outbox row: the signal's `signalId`.
  id: z.uuid(),
  type: workSignalTypeSchema,
  // The cause it was written for; the published event's id is `work-signal:<causeKey>`.
  causeKey: z.string().min(1),
  // What it is about: the work item, or the proposal.
  subject: z.object({ kind: z.enum(['work_item', 'work_item_proposal']), id: z.uuid() }),
  // The change request it concerns (the closing or the moved one); null when none.
  changeRequestId: z.uuid().nullable(),
  customerId: z.uuid(),
  // When it was written (ISO), and when it reached `rogo:events`; null while it has not.
  createdAt: z.string(),
  publishedAt: z.string().nullable(),
  data: workSignalDataSchema,
  // What it said, in a sentence.
  says: z.string(),
});
export type RecentWorkSignal = z.infer<typeof recentWorkSignalSchema>;

export const recentWorkSignalsResultSchema = z.object({
  says: z.string(),
  signals: z.array(recentWorkSignalSchema),
  // More matched than `limit`: the newest are listed.
  truncated: z.boolean(),
});
export type RecentWorkSignalsResult = z.infer<typeof recentWorkSignalsResultSchema>;

export const WORK_SIGNAL_TOOL_RESULTS = {
  recent_work_signals: recentWorkSignalsResultSchema,
} as const satisfies Record<WorkSignalToolName, z.ZodType>;
