// What the change request agent interface says about one change request
// (_plans/change-request-agent-interface.md, 1.1 and 1.3): its state, the cause that holds it
// (`attention.kind` with the identity of what it waits on), one plain sentence, and the tool an
// agent would call next. Written for a model: sentences plus ids. `facts.ts` in
// `change-requests/core/agent-interface/` builds these from the in-flight read; the read tools
// return them, the policy (3.1) and the signal watch (5.2) read them.

import { z } from 'zod';
import { inFlightStateSchema } from '../../dispatch/in-flight/state.js';
import { actionOfferSchema } from '../../shared/next-actions.js';
import { crStatusSchema } from '../change-request.js';
import { crViewMergeOrderSchema } from '../cr-view.js';

// Every `attention.kind`, as a value list (the in-flight view has it only as a type). The facts
// spec holds the two to one set.
export const crCauseKindSchema = z.enum([
  'ticket_review',
  'ticket_task',
  'ticket_session',
  'ticket_editor',
  // A run asked the person (_plans/mvp-rework/05-asking-the-person.md).
  'ticket_ask',
  'draft_ready',
  'gate_parked',
  'step_failed',
  'session_capped',
  'base_conflict',
  'quiet',
  'not_picked_up',
  'cannot_replay',
  'after_ended',
  'owner_hold',
  'paused_long',
  'stepped_in',
  'stepped_in_long',
]);
export type CrCauseKind = z.infer<typeof crCauseKindSchema>;

// Where the change request is: its current step, the phase of the build and a gate's round.
const stepRefSchema = z.object({
  activityType: z.string().nullable(),
  // `phase.number` of the phases not superseded; null outside the build.
  phase: z.number().int().positive().nullable(),
});

const ticketIdentitySchema = z.object({
  ticketId: z.uuid(),
  activityType: z.string(),
});

// Each cause names what it waits on, so a change of cause, or of target within one cause (another
// ticket, the gate's next cycle, the failed step's next attempt), is a different cause.
export const crCauseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ticket_review'), identity: ticketIdentitySchema, key: z.string() }),
  z.object({ kind: z.literal('ticket_task'), identity: ticketIdentitySchema, key: z.string() }),
  z.object({ kind: z.literal('ticket_session'), identity: ticketIdentitySchema, key: z.string() }),
  z.object({ kind: z.literal('ticket_editor'), identity: ticketIdentitySchema, key: z.string() }),
  z.object({ kind: z.literal('ticket_ask'), identity: ticketIdentitySchema, key: z.string() }),
  z.object({
    kind: z.literal('draft_ready'),
    identity: z.object({ changeRequestId: z.uuid() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('gate_parked'),
    identity: stepRefSchema.extend({
      // The step whose work the gate reviews, which a reject redoes from; null when unknown.
      producer: z.string().nullable(),
      // The phase's id, when the caller supplies it.
      phaseId: z.string().nullable(),
      gateLabel: z.string(),
      // The gate's round it ran out on.
      cycle: z.number().int().positive().nullable(),
    }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('step_failed'),
    identity: stepRefSchema.extend({
      // The failed activity record and its attempt; null when the caller did not read them, and
      // the identity is then the step alone.
      failedRecordId: z.string().nullable(),
      attempt: z.number().int().positive().nullable(),
    }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('session_capped'),
    identity: stepRefSchema.extend({ parkedAt: z.string() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('base_conflict'),
    identity: stepRefSchema.extend({ parkedAt: z.string() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('quiet'),
    identity: z.object({
      correlationId: z.string().nullable(),
      activityType: z.string().nullable(),
      // When this quiet spell began: the step's last sign of progress (the in-flight item's
      // `since`). Progress and a new quiet spell on the same step is a new cause.
      quietSince: z.string(),
    }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('not_picked_up'),
    identity: stepRefSchema.extend({ workflowRunId: z.string().nullable() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('cannot_replay'),
    identity: stepRefSchema.extend({ workflowRunId: z.string().nullable() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('owner_hold'),
    identity: z.object({ changeRequestId: z.uuid(), heldAt: z.string() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('after_ended'),
    identity: z.object({
      changeRequestId: z.uuid(),
      // The ended predecessors' ids (change requests or work items), sorted.
      ended: z.array(z.string()).min(1),
    }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('paused_long'),
    identity: stepRefSchema.extend({ pausedAt: z.string() }),
    key: z.string(),
  }),
  // A person's step-in (04-join-any-session): its row and who.
  z.object({
    kind: z.literal('stepped_in'),
    identity: stepRefSchema.extend({ stepInId: z.string(), by: z.string() }),
    key: z.string(),
  }),
  z.object({
    kind: z.literal('stepped_in_long'),
    identity: stepRefSchema.extend({ stepInId: z.string(), by: z.string() }),
    key: z.string(),
  }),
]);
export type CrCause = z.infer<typeof crCauseSchema>;
export type CrCauseIdentity = CrCause['identity'];

// What an agent would do next. `tool` is the interface's tool to call (null: nothing to call —
// it is moving, queued, done, held, or only a person in a session can act); `also` the other
// tools that fit; `link` a page a person opens (a hosted session, their editor); `says` the
// sentence a model passes on.
// `offers` (_plans/next-actions.md 4.5): what the subject it waits on offers, keep-first — for a
// park, the park subject's; the next action is the primary one (`tool: 'act'`). Empty where the
// cause is not yet a next-actions subject, and `also` names the other tools to read.
export const crNextActionSchema = z.object({
  tool: z.string().nullable(),
  also: z.array(z.string()),
  link: z.string().nullable(),
  says: z.string(),
  offers: z.array(actionOfferSchema).default([]),
});
export type CrNextAction = z.infer<typeof crNextActionSchema>;

// What `facts.ts` produces for one change request.
export const crFactsSchema = z.object({
  mergeOrders: z.array(crViewMergeOrderSchema).optional(),
  changeRequestId: z.uuid(),
  displayNumber: z.string(),
  status: crStatusSchema,
  state: inFlightStateSchema,
  step: z.object({
    activityType: z.string().nullable(),
    label: z.string(),
    phase: z
      .object({ number: z.number().int().positive(), of: z.number().int().positive() })
      .nullable(),
    cycle: z
      .object({ number: z.number().int().positive(), of: z.number().int().positive() })
      .nullable(),
  }),
  // Null when nothing holds it: moving, queued, held, paused (not yet long) or done.
  cause: crCauseSchema.nullable(),
  // One plain sentence: where it is and what it waits on.
  says: z.string(),
  nextAction: crNextActionSchema,
  // When it entered this state at this step (ISO).
  since: z.string(),
});
export type CrFacts = z.infer<typeof crFactsSchema>;

// One change request as every read tool lists it.
export const crSummarySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  customerId: z.uuid(),
  status: crStatusSchema,
  state: inFlightStateSchema,
  cause: crCauseSchema.nullable(),
  says: z.string(),
  nextAction: crNextActionSchema,
  since: z.string(),
});
export type CrSummary = z.infer<typeof crSummarySchema>;
