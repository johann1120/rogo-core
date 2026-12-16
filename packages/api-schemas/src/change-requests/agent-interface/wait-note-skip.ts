// `cr_wait` (_plans/agent-cr-wait-note-and-step-handoff.md, Phase 1): wait for a change request's
// next news. Its input and result, in `CR_SIGNAL_TOOL_INPUTS`. The plan's other two tools' inputs
// sit with their families' tables, which this file's facts import would make a cycle:
// `note_to_run` in `ticket-tools.ts`, `skip_step` in `act-tools.ts`.

import { z } from 'zod';

import { crFactsSchema } from './cr-facts.js';
import { recentSignalSchema } from './signals.js';

// ── cr_wait ─────────────────────────────────────────────────────────────────

// Under the 60 s an MCP client gives a call by default (the TypeScript SDK's request timeout,
// Codex's `tool_timeout_sec`); a longer wait needs the client's tool timeout raised. The max stays
// under Node's `server.requestTimeout` (300 s).
export const CR_WAIT_DEFAULT_SECONDS = 50;
export const CR_WAIT_MAX_SECONDS = 290;

// Where the last wait stopped: the newest signal's time and the ids seen at that time. The
// outbox's `since` is inclusive, so a row at `at` whose id is in `seenIds` is one already told —
// none is repeated or lost, two signals in one millisecond included.
export const crWaitCursorSchema = z.object({
  at: z.iso.datetime({ offset: true }),
  seenIds: z.array(z.uuid()).max(200).default([]),
});
export type CrWaitCursor = z.infer<typeof crWaitCursorSchema>;

export const crWaitInputSchema = z.object({
  changeRequestId: z.uuid(),
  // Absent: from now. Pass the last result's `cursor` to go on where it stopped.
  cursor: crWaitCursorSchema.optional(),
  timeoutSeconds: z.number().int().min(1).max(CR_WAIT_MAX_SECONDS).default(CR_WAIT_DEFAULT_SECONDS),
});
export type CrWaitInput = z.infer<typeof crWaitInputSchema>;

export const crWaitWokeSchema = z.enum(['signal', 'changed', 'timeout', 'aborted']);
export type CrWaitWoke = z.infer<typeof crWaitWokeSchema>;

export const crWaitResultSchema = z.object({
  // `signal`: a new `cr.signal.*`; `changed`: its cause, step or state moved; `timeout`: nothing
  // within the wait; `aborted`: the call was cancelled.
  woke: crWaitWokeSchema,
  says: z.string(),
  // The new signals, newest first (empty unless `woke` is `signal`).
  signals: z.array(recentSignalSchema),
  // Its facts now; null when it is not in flight (finished over 30 days ago, or never started).
  facts: crFactsSchema.nullable(),
  // Pass to the next `cr_wait` to go on from here.
  cursor: crWaitCursorSchema,
});
export type CrWaitResult = z.infer<typeof crWaitResultSchema>;
