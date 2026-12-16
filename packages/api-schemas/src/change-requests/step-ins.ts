// A person stepping into a running headless step (_plans/mvp-rework/04-join-any-session.md, "API"):
// the request body, the carry-on body, and a step-in as the routes return it.

import { z } from 'zod';

export const stepInModeSchema = z.enum(['steer', 'copy']);
export type StepInModeWire = z.infer<typeof stepInModeSchema>;

export const stepInOutcomeSchema = z.enum([
  'pending',
  'stopped',
  'too_late',
  'withdrawn',
  'carried_on',
  'superseded',
  'open',
  'closed',
]);
export type StepInOutcomeWire = z.infer<typeof stepInOutcomeSchema>;

// `POST /api/change-requests/:id/step-ins`.
export const stepInRequestBodySchema = z.object({
  activityRecordId: z.uuid(),
  mode: stepInModeSchema.default('steer'),
});
export type StepInRequestBody = z.infer<typeof stepInRequestBodySchema>;

// What a person's carry-on adds to what they said in the chat; bounded as a person's text is.
export const STEP_IN_MESSAGE_MAX = 8000;

// `POST /api/step-ins/:id/carry-on`.
export const carryOnBodySchema = z.object({
  message: z.string().max(STEP_IN_MESSAGE_MAX).optional(),
});
export type CarryOnBody = z.infer<typeof carryOnBodySchema>;

// `GET /api/step-ins?open=true&mine=true`.
export const stepInListQuerySchema = z.object({
  open: z.enum(['true', 'false']).optional(),
  mine: z.enum(['true', 'false']).optional(),
});

export const stepInWireSchema = z.object({
  id: z.string(),
  changeRequestId: z.string(),
  activityRecordId: z.string(),
  stepKey: z.string(),
  phaseId: z.string().nullable(),
  mode: stepInModeSchema,
  requestedBy: z.string(),
  conversationId: z.string().nullable(),
  outcome: stepInOutcomeSchema,
  requestedAt: z.string(),
  stoppedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  stopWaitMs: z.number().int().nullable(),
  carryOnMessage: z.string().nullable(),
  carriedOnBy: z.string().nullable(),
  carriedOnAt: z.string().nullable(),
  carryOnRecordId: z.string().nullable(),
  carryOnResumed: z.boolean().nullable(),
});
export type StepInWire = z.infer<typeof stepInWireSchema>;

// The request's answer: 202 with the step-in and the run's conversation.
export const stepInRequestedSchema = z.object({
  stepInId: z.string(),
  conversationId: z.string().nullable(),
});
export type StepInRequested = z.infer<typeof stepInRequestedSchema>;

// `POST /api/step-ins/:id/notes` (a copy's note to the run it copies); bounded as a person's text is.
export const stepInNoteBodySchema = z.object({
  text: z.string().trim().min(1).max(STEP_IN_MESSAGE_MAX),
});
export type StepInNoteBody = z.infer<typeof stepInNoteBodySchema>;

// `GET /api/change-requests/:id/step-ins/offer/:recordId`: what a person may do with a running
// headless run — decided by the server from the harness's declaration, never by its id on the page.
//   stepIn  the run can be stopped and carried on (headless, not a panel member, the harness resumes)
//   chat    the stopped run can be talked to (its harness holds a read-only chat)
//   copy    a fork of the run can be asked (the harness forks)
// `reason` says why `stepIn` is false. `conversationId` is the run's `headless_run` conversation
// (its thread, to watch); null for a run that keeps none (not headless).
export const stepInOfferSchema = z.object({
  stepIn: z.boolean(),
  chat: z.boolean(),
  copy: z.boolean(),
  reason: z.string().nullable(),
  conversationId: z.string().nullable(),
});
export type StepInOffer = z.infer<typeof stepInOfferSchema>;
