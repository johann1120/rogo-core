// The change request agent interface's dispatch tools (_plans/change-request-agent-interface.md,
// 4.7): what a person says to the Dispatcher, asked for by the operator's bot. Every one needs a
// person's approval (`policy.ts`, `GATED_TOOL_NAMES`): the call is stored and answered
// `needs_approval` with the link, and runs only on an approve, on the state it was asked on.
//   allow_together     `POST /api/dispatch/permissions`: these two may run together.
//   revoke_permission  `DELETE /api/dispatch/permissions/:id`.
//   dismiss            `POST /api/dispatch/dismiss`: "not now" to a finding, until its facts change.
// Each answers `actToolResultSchema` (`act-tools.ts`). `next_to_run` is the one with a `mode`: its
// read is free, its act a person's approval (`readOrActResultSchema`).

import { z } from 'zod';

import { actToolResultSchema, readOrActResultSchema } from './act-tools.js';

const customerId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);

// ── Inputs ──────────────────────────────────────────────────────────────────

// The later change request may run beside the earlier one. `declared`: the later one's functional
// areas as the agent saw them (`dispatch_report`, `explain_cr`); a grant on a scope that has since
// changed is refused (SCOPE_CHANGED).
export const allowTogetherInputSchema = z
  .object({
    customerId,
    earlierChangeRequestId: z.uuid(),
    laterChangeRequestId: z.uuid(),
    declared: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
    reason,
  })
  .refine((body) => body.earlierChangeRequestId !== body.laterChangeRequestId, {
    message: 'A change request needs no permission to run beside itself',
    path: ['laterChangeRequestId'],
  });

// Revokes a permission in force (`list_permissions`).
export const revokePermissionInputSchema = z.object({
  customerId,
  permissionId: z.uuid(),
  reason,
});

// "Not now" to a finding of the customer's Dispatcher report (`dispatch_report`), by its `key`.
export const dismissInputSchema = z.object({
  customerId,
  findingKey: z.string().min(1).max(300),
  reason,
});

// `next_to_run` (_plans/dispatcher-keeps-work-moving.md, 4.1): which held change request of the
// customer moves next and how (`read`, free), or moving it (`act`, always a person's approval). The
// read answers `readOrActResultSchema`'s `read` with the service's result (`nextToRunResultSchema`).
export const nextToRunInputSchema = z.object({
  customerId,
  mode: z.enum(['read', 'act']).default('read'),
  reason,
});

export const CR_DISPATCH_TOOL_INPUTS = {
  allow_together: allowTogetherInputSchema,
  revoke_permission: revokePermissionInputSchema,
  dismiss: dismissInputSchema,
  next_to_run: nextToRunInputSchema,
} as const;

export type CrDispatchToolName = keyof typeof CR_DISPATCH_TOOL_INPUTS;
export type CrDispatchToolInput<T extends CrDispatchToolName> = z.infer<
  (typeof CR_DISPATCH_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

export const CR_DISPATCH_TOOL_RESULTS = {
  allow_together: actToolResultSchema,
  revoke_permission: actToolResultSchema,
  dismiss: actToolResultSchema,
  next_to_run: readOrActResultSchema,
} as const;
