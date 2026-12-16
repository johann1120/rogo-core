// The change request agent interface's workflow recovery tool (_plans/change-request-agent-interface.md,
// 4.4): `recover_cr`, real workflow recovery for the two causes nothing on the CR page clears —
//   cannot_replay   the run's workflow task fails on every replay: the run is terminated, then the
//                   change request is cancelled or restarted from its first step (`action`).
//   not_picked_up   a step was scheduled and no worker started it: the worker is asked to restart.
// Always a person's approval (`policy.ts`, `GATED_TOOL_NAMES`): the call is stored and answered
// `needs_approval` with the link, and runs only on an approve, on the cause and the workflow run it
// was asked on. Answers `actToolResultSchema` (`act-tools.ts`).

import { z } from 'zod';

import { actToolResultSchema } from './act-tools.js';

// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);

// ── Inputs ──────────────────────────────────────────────────────────────────

// The cause is read live (`explain_cr` shows it); `action` is what `cannot_replay` does after the
// terminate, required then and ignored for `not_picked_up`.
export const recoverCrInputSchema = z.object({
  changeRequestId: z.uuid(),
  action: z.enum(['cancel', 'restart']).optional(),
  reason,
});

export const CR_RECOVERY_TOOL_INPUTS = {
  recover_cr: recoverCrInputSchema,
} as const;

export type CrRecoveryToolName = keyof typeof CR_RECOVERY_TOOL_INPUTS;
export type CrRecoveryToolInput<T extends CrRecoveryToolName> = z.infer<
  (typeof CR_RECOVERY_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

export const CR_RECOVERY_TOOL_RESULTS = {
  recover_cr: actToolResultSchema,
} as const;
