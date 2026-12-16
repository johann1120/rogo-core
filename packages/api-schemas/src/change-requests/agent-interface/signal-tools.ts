// The change request agent interface's signal tool (_plans/change-request-agent-interface.md,
// 5.8): `recent_signals`, for an agent that missed a hook — the signals the watch wrote, read
// back from the signal outbox, newest first, bounded. Each is what its hook carried: ids, the
// state, the cause, the suggested tool and a pending approval's link.

import { z } from 'zod';

import { crSignalTypeSchema, recentSignalSchema } from './signals.js';
import { crWaitInputSchema, crWaitResultSchema } from './wait-note-skip.js';

// ── Inputs ──────────────────────────────────────────────────────────────────

// Newest first; one change request's, some types', or written since an instant.
export const recentSignalsInputSchema = z.object({
  // A person reads one customer; the operations System may omit it for its full feed.
  customerId: z.uuid().optional(),
  changeRequestId: z.uuid().optional(),
  types: z.array(crSignalTypeSchema).min(1).max(7).optional(),
  // ISO 8601: signals written at or after it.
  since: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export const CR_SIGNAL_TOOL_INPUTS = {
  recent_signals: recentSignalsInputSchema,
  cr_wait: crWaitInputSchema,
} as const;

export type CrSignalToolName = keyof typeof CR_SIGNAL_TOOL_INPUTS;

// ── Results ─────────────────────────────────────────────────────────────────

export const recentSignalsResultSchema = z.object({
  says: z.string(),
  signals: z.array(recentSignalSchema),
  // More matched than `limit`: the newest are listed.
  truncated: z.boolean(),
});
export type RecentSignalsResult = z.infer<typeof recentSignalsResultSchema>;

export const CR_SIGNAL_TOOL_RESULTS = {
  recent_signals: recentSignalsResultSchema,
  cr_wait: crWaitResultSchema,
} as const satisfies Record<CrSignalToolName, z.ZodType>;
