// The change request agent interface's gated tools for tickets, gates and control
// (_plans/change-request-agent-interface.md 4.2, 4.3). Each always needs a person's approval:
// called, it answers `needs_approval` (`actToolResultSchema`) and does nothing until a person
// approves. Every input takes the agent's `reason`.
//
// `approve` / `reject` act on what holds the change request: a pending ticket (`ticketId`, or the
// ticket its cause names) or the review gate it is parked on (`gate`, or the gate its cause
// names). The target is part of the request's fingerprint, so an approval made on one ticket or
// gate never lands on another.

import { z } from 'zod';

import { designReviewVerdictSchema } from '../design/design-review.js';
import { PERSON_ASK_MAX_ITEMS, personAskAnswerItemSchema } from '../human-loop/person-ask.js';
import { actToolResultSchema } from './act-tools.js';

const changeRequestId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);
const ticketId = z.uuid();
// What a person writes on a ticket: a reviewer's notes, a task's summary, a redo's instructions.
const comments = z.string().trim().min(1).max(20_000);
// A structured step's result, written as its result.json.
const payload = z.record(z.string(), z.unknown());

// The review gate a change request is parked on, as `explain_cr` shows it: its step index in the
// change request's (or the phase's) definition, and the phase's id for a phase's gate.
export const parkedGateRefSchema = z.object({
  stepIndex: z.number().int().min(0),
  phaseId: z.string().min(1).nullable(),
  // A closer acceptance is tied to this exact attempt; ordinary reviews omit it.
  activityRecordId: z.string().min(1).optional(),
});
export type ParkedGateRef = z.infer<typeof parkedGateRefSchema>;

// ── Inputs ──────────────────────────────────────────────────────────────────

// 4.2 Approve what holds it: a review or task ticket (the ticket-decision service), or the parked
// review gate (the override). Name the ticket or the gate; neither, the cause's.
export const approveInputSchema = z.object({
  changeRequestId,
  ticketId: ticketId.optional(),
  gate: parkedGateRefSchema.optional(),
  comments: comments.optional(),
  payload: payload.optional(),
  reason,
});

// 4.2 Reject what holds it: a review or task ticket (with comments: the producer's notes), or the
// parked review gate — the work is redone from the gate's producer step, the comments its
// instructions. A gate's reject never overrides it.
export const rejectInputSchema = z.object({
  changeRequestId,
  ticketId: ticketId.optional(),
  gate: parkedGateRefSchema.optional(),
  comments: comments.optional(),
  reason,
});

// 4.2 Answer a task ticket: mark it done with what was done (`comments`) and, for a structured
// step, its result (`payload`).
export const answerTicketInputSchema = z.object({
  changeRequestId,
  ticketId: ticketId.optional(),
  comments: comments.optional(),
  payload: payload.optional(),
  reason,
});

// 4.2 Answer a run's question to the person (an `ask` ticket), as the CR page's answer form does:
// one answer per item (`itemId` from `explain_cr`'s ask, or the refusal that lists them). `askId`
// names the ask; omitted, the one the change request waits on. Only a person answers: approved on
// their card, it is their answer.
export const answerAskInputSchema = z.object({
  changeRequestId,
  askId: z.uuid().optional(),
  answers: z.array(personAskAnswerItemSchema).min(1).max(PERSON_ASK_MAX_ITEMS),
  reason,
});

// 4.2 Redo from one step (`activityType`, `implementation` for the whole build, `phaseId` for a
// phase's own step). `previewToken` is the one `redo_preview` gave: a call made on another
// preview is refused PREVIEW_CHANGED. `currentDefinition` runs it on today's CR definition instead
// of the one frozen at its start.
export const redoFromStepInputSchema = z.object({
  changeRequestId,
  activityType: z.string().min(1).max(100),
  phaseId: z.string().min(1).optional(),
  instructions: z.string().max(8000).optional(),
  updateBase: z.boolean().optional(),
  currentDefinition: z.boolean().optional(),
  previewToken: z.string().min(1).max(128).optional(),
  reason,
});

// 4.2 End the hosted session (or the editor session) of a pending ticket; the ticket stays
// pending and can be opened again.
export const cancelSessionInputSchema = z.object({ changeRequestId, ticketId, reason });

// 4.2 The structured design-review verdict on a design review ticket, against the revision under
// review (`revisionId`).
export const designReviewVerdictInputSchema = z.object({
  changeRequestId,
  ticketId,
  verdict: designReviewVerdictSchema,
  reason,
});

// 4.3 Pause, cancel or restart the change request. A restart redoes it from its first step.
export const pauseCrInputSchema = z.object({ changeRequestId, reason });
export const cancelCrInputSchema = z.object({ changeRequestId, reason });
export const restartCrInputSchema = z.object({
  changeRequestId,
  instructions: z.string().max(8000).optional(),
  reason,
});

// A note to the step running now, read at its next tool call
// (_plans/agent-cr-wait-note-and-step-handoff.md 2.5). Gated: a note steers the run.
export const noteToRunInputSchema = z.object({
  changeRequestId,
  text: z.string().trim().min(1).max(4000),
  reason,
});
export type NoteToRunInput = z.infer<typeof noteToRunInputSchema>;

export const CR_TICKET_TOOL_INPUTS = {
  approve: approveInputSchema,
  reject: rejectInputSchema,
  answer_ticket: answerTicketInputSchema,
  answer_ask: answerAskInputSchema,
  redo_from_step: redoFromStepInputSchema,
  cancel_session: cancelSessionInputSchema,
  design_review_verdict: designReviewVerdictInputSchema,
  pause_cr: pauseCrInputSchema,
  cancel_cr: cancelCrInputSchema,
  restart_cr: restartCrInputSchema,
  note_to_run: noteToRunInputSchema,
} as const;

export type CrTicketToolName = keyof typeof CR_TICKET_TOOL_INPUTS;
export type CrTicketToolInput<T extends CrTicketToolName> = z.infer<
  (typeof CR_TICKET_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

export const CR_TICKET_TOOL_RESULTS = {
  approve: actToolResultSchema,
  reject: actToolResultSchema,
  answer_ticket: actToolResultSchema,
  answer_ask: actToolResultSchema,
  redo_from_step: actToolResultSchema,
  cancel_session: actToolResultSchema,
  design_review_verdict: actToolResultSchema,
  pause_cr: actToolResultSchema,
  cancel_cr: actToolResultSchema,
  restart_cr: actToolResultSchema,
  note_to_run: actToolResultSchema,
} as const;
