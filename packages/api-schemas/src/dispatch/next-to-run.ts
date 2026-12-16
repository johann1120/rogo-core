// `next_to_run` on the wire (_plans/dispatcher-keeps-work-moving.md, Phase 4, 4.1): get one held
// change request of a customer moving, or say exactly what a person must do. The route
// (`POST /api/dispatch/next-to-run`), the `next_to_run` tool and the in-flight page show the
// service's answer (`NextToRun.port.ts`) as it is, its dates as ISO strings.
//
//   mode `read`  what it would do, every held change request with its action, why and history;
//                nothing is sent.
//   mode `act`   it does it: the act re-runs the read, sends the chosen root's act and says what
//                came of it (`acted`), or why nothing was sent (`heldBy`).

import { z } from 'zod';

import { actionOfferSchema } from '../shared/next-actions.js';

export const nextToRunModeSchema = z.enum(['read', 'act']);
export type NextToRunMode = z.infer<typeof nextToRunModeSchema>;

// `POST /api/dispatch/next-to-run`. A person's act from the page is the person's own: their click
// is the approval the act needs.
export const nextToRunBodySchema = z.object({
  customerId: z.uuid(),
  mode: nextToRunModeSchema,
});
export type NextToRunBody = z.infer<typeof nextToRunBodySchema>;

// One entry of a change request's history (`dispatch.actions`, rows of `next_to_run` and
// `unblock_cr`), newest first.
export const actionHistoryEntrySchema = z.object({
  id: z.string(),
  service: z.string(),
  mode: nextToRunModeSchema,
  action: z.string(),
  outcome: z.enum(['done', 'refused', 'failed', 'pending', 'suggested', 'none']),
  reason: z.string().nullable(),
  // `system:dispatcher`, a person's id, a bot's.
  by: z.string(),
  at: z.string(),
  // What happened next: it moved, or the same hold came back; null until a later decision says.
  next: z.enum(['moved', 'same']).nullable(),
});
export type ActionHistoryEntry = z.infer<typeof actionHistoryEntrySchema>;

export const nextBlockerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('cleared'), changeRequestId: z.string() }),
  z.object({ kind: z.literal('only_paused'), changeRequestId: z.string() }),
  z.object({ kind: z.literal('running'), changeRequestId: z.string() }),
  z.object({ kind: z.literal('person_owned'), changeRequestId: z.string() }),
  z.object({ kind: z.literal('stuck'), changeRequestId: z.string() }),
  z.object({ kind: z.literal('code_map_invalid') }),
  z.object({ kind: z.literal('out_of_date'), why: z.string() }),
  z.object({ kind: z.literal('implementation_cap') }),
  z.object({ kind: z.literal('no_score') }),
  z.object({ kind: z.literal('overlap_degree') }),
  z.object({ kind: z.literal('predecessor_wait') }),
  z.object({ kind: z.literal('predecessor_ended') }),
]);
export type NextBlocker = z.infer<typeof nextBlockerSchema>;

export const nextActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('start') }),
  z.object({ kind: z.literal('release') }),
  z.object({ kind: z.literal('resume') }),
  z.object({
    kind: z.literal('redo'),
    step: z.enum(['high_level_design', 'detailed_design']),
    why: z.string(),
    note: z.string().nullable(),
    key: z.string(),
    // `design`: nothing committed, the redo is automatic; `committed`: it needs a person.
    stage: z.enum(['design', 'committed']),
  }),
  z.object({ kind: z.literal('follow'), rootId: z.string() }),
  z.object({ kind: z.literal('wait'), why: z.string() }),
  z.object({ kind: z.literal('escalate'), why: z.string(), personAction: z.string() }),
]);
export type NextAction = z.infer<typeof nextActionSchema>;

export const nextCandidateSchema = z.object({
  changeRequestId: z.string(),
  display: z.string(),
  state: z.enum(['held_draft', 'stop_point', 'paused']),
  blockers: z.array(nextBlockerSchema),
  action: nextActionSchema,
  // The act may not be sent alone: a redo once code is committed needs a person's approval.
  approvalNeeded: z.boolean(),
  why: z.string(),
  history: z.array(actionHistoryEntrySchema),
});
export type NextCandidate = z.infer<typeof nextCandidateSchema>;

export const nextToRunResultSchema = z.object({
  // A read's one offer (_plans/next-actions.md 6.2): its act on the choice it shows, refused when
  // the choice changed; empty when nothing is chosen. Absent from an api before it.
  offers: z.array(actionOfferSchema).optional(),
  customerId: z.string(),
  mode: nextToRunModeSchema,
  candidates: z.array(nextCandidateSchema),
  // The one chosen to move; null when none can.
  chosen: z.string().nullable(),
  // The first root whose act needs a person's approval; what an approved act sends.
  awaitingApproval: z.string().nullable(),
  summary: z.string(),
  acted: z
    .object({
      changeRequestId: z.string(),
      action: z.string(),
      outcome: z.enum(['done', 'refused', 'failed']),
      reason: z.string().nullable(),
    })
    .nullable(),
  heldBy: z.enum(['switched_off', 'no_new_work', 'lock_busy']).nullable(),
});
export type NextToRunResult = z.infer<typeof nextToRunResultSchema>;
