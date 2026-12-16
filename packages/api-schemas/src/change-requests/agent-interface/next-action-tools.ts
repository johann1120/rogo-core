// The next-actions tools of the change request agent interface (_docs/features/next-actions.md,
// _plans/next-actions.md Phase 3): one read and one act for every subject that waits — a change
// request's park, its tickets and asks, an intake, a Dispatcher finding.
//
//   next_actions  the subject's offers, each with what it keeps and drops. Free, for any caller.
//   act           one offered kind on the version it was offered on. On the shared act-tool
//                 mechanism: it acts alone only where the `(subject, kind)` policy lets it, else
//                 files an approval request a person decides.

import { z } from 'zod';

import {
  nextActionsViewSchema,
  offeredSubjectSchema,
  subjectRefSchema,
} from '../../shared/next-actions.js';
import { actToolResultSchema } from './act-tools.js';

const reason = z.string().trim().min(1).max(2000);

export const nextActionsInputSchema = z.object({ subject: subjectRefSchema });

export const actInputSchema = z.object({
  subject: offeredSubjectSchema,
  kind: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  args: z.record(z.string(), z.unknown()).optional(),
  reason,
});

export const CR_NEXT_ACTION_TOOL_INPUTS = {
  next_actions: nextActionsInputSchema,
  act: actInputSchema,
} as const;

export type CrNextActionToolName = keyof typeof CR_NEXT_ACTION_TOOL_INPUTS;
export type CrNextActionToolInput<T extends CrNextActionToolName> = z.infer<
  (typeof CR_NEXT_ACTION_TOOL_INPUTS)[T]
>;

export const CR_NEXT_ACTION_TOOL_RESULTS = {
  next_actions: nextActionsViewSchema,
  act: actToolResultSchema,
} as const;
