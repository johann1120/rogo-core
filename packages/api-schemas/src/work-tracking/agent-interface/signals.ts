// A work item's signal (_plans/work-tracking-agent-interface.md, 4.1): the watch maps a cause — a
// work item whose change requests all completed, a plan rework that moved a started change request,
// work gone quiet, a System's proposal decided — to one `work.signal.*` event, which bot hooks
// deliver like any hooked event. Its data is ids, display numbers, the customer (always: a
// work-item signal often has no change request to find it by), the state, the suggested tool and
// an approval request when one is pending. Lists are counted, never carried, and no record text
// is — no title, no description, no "Done when" line (rule.bot-hooks-signed-and-scoped): a bot
// reads the rest through the links, under the guard. Every value is a scalar, so a hook's body
// carries all of it.
//
// The event's `changeRequestId` is the subject change request when there is one (the closing CR,
// the moved CR), else `''`; its `eventId` is `work-signal:<causeKey>`.

import { z } from 'zod';

import { workItemStatusSchema } from '../work-items/work-item.js';

export const workSignalTypeSchema = z.enum([
  // A work item's change requests all completed: it may be marked done.
  'work.signal.ready_to_close',
  // An Epic's plan rework moved a change request that had started.
  'work.signal.plan_moved',
  // Open work nothing has moved for the stale window.
  'work.signal.stale',
  // A person accepted or declined a System's work item proposal.
  'work.signal.proposal_decided',
  // A System proposed a work item.
  'work.signal.proposal_created',
]);
export type WorkSignalType = z.infer<typeof workSignalTypeSchema>;

export const workSignalDecisionSchema = z.enum(['accepted', 'declined']);
export type WorkSignalDecision = z.infer<typeof workSignalDecisionSchema>;

// Every work signal's: the outbox row, the customer, and the cause the signal is for.
const signalShape = {
  // The outbox row the signal was written as.
  signalId: z.uuid(),
  // The work item's (or the proposal's) customer: the hook's scope.
  customerId: z.uuid(),
  // The cause's identity (_plans/work-tracking-agent-interface.md, 4.3); the event id is
  // `work-signal:<causeKey>`.
  causeKey: z.string().min(1),
};

// A signal about one work item: its id, its display number and its status, and the approval
// request waiting on a person about it, when one is.
const workItemShape = {
  ...signalShape,
  workItemId: z.uuid(),
  // `E-3`
  workItemNumber: z.string().min(1),
  state: workItemStatusSchema,
  // The hook links it as `approvals`.
  approvalRequestId: z.uuid().nullable(),
  // That request's web page, where the operator approves or rejects it; null without one.
  approveUrl: z.string().nullable(),
};

const count = z.number().int().nonnegative();

// `work.signal.ready_to_close`'s data.
export const workSignalReadyToCloseDataSchema = z.strictObject({
  ...workItemShape,
  // The change request whose completion made it true; null when a link or an unlink did.
  changeRequestId: z.uuid().nullable(),
  suggestedTool: z.literal('mark_done'),
  changeRequestCount: count,
  // "Done when" lines no completed change request covers.
  uncoveredCount: count,
});
export type WorkSignalReadyToCloseData = z.infer<typeof workSignalReadyToCloseDataSchema>;

// `work.signal.plan_moved`'s data.
export const workSignalPlanMovedDataSchema = z.strictObject({
  ...workItemShape,
  // The started change request the plan moved.
  changeRequestId: z.uuid(),
  // `CR-4`
  changeRequestNumber: z.string().min(1),
  // The plan version that moved it.
  planVersion: z.number().int().positive(),
  suggestedTool: z.string().min(1),
});
export type WorkSignalPlanMovedData = z.infer<typeof workSignalPlanMovedDataSchema>;

// `work.signal.stale`'s data.
export const workSignalStaleDataSchema = z.strictObject({
  ...workItemShape,
  // The start of the quiet window: the last time anything moved it (ISO 8601).
  quietSince: z.iso.datetime(),
  // Whole days quiet when the signal was written.
  days: count,
  changeRequestCount: count,
  suggestedTool: z.literal('explain_work_item'),
});
export type WorkSignalStaleData = z.infer<typeof workSignalStaleDataSchema>;

// `work.signal.proposal_decided`'s data.
export const workSignalProposalDecidedDataSchema = z.strictObject({
  ...signalShape,
  proposalId: z.uuid(),
  // The proposing System's own key for it.
  proposalKey: z.string().min(1),
  decision: workSignalDecisionSchema,
  // The work item an accept filed; null on a decline, or before the filing finished.
  workItemId: z.uuid().nullable(),
  workItemNumber: z.string().min(1).nullable(),
  // The proposing System.
  systemId: z.uuid(),
});
export type WorkSignalProposalDecidedData = z.infer<typeof workSignalProposalDecidedDataSchema>;

// `work.signal.proposal_created`'s data.
export const workSignalProposalCreatedDataSchema = z.strictObject({
  ...signalShape,
  proposalId: z.uuid(),
  proposalKey: z.string().min(1),
  // The project it is filed in when accepted; null when it names none.
  fileInProjectId: z.uuid().nullable(),
  systemId: z.uuid(),
});
export type WorkSignalProposalCreatedData = z.infer<typeof workSignalProposalCreatedDataSchema>;

// Each type's data, by type.
export const WORK_SIGNAL_DATA_SCHEMAS = {
  'work.signal.ready_to_close': workSignalReadyToCloseDataSchema,
  'work.signal.plan_moved': workSignalPlanMovedDataSchema,
  'work.signal.stale': workSignalStaleDataSchema,
  'work.signal.proposal_decided': workSignalProposalDecidedDataSchema,
  'work.signal.proposal_created': workSignalProposalCreatedDataSchema,
} as const satisfies Record<WorkSignalType, z.ZodType>;

// `work.signal.*`'s data, any type.
export const workSignalDataSchema = z.union([
  workSignalReadyToCloseDataSchema,
  workSignalPlanMovedDataSchema,
  workSignalStaleDataSchema,
  workSignalProposalDecidedDataSchema,
  workSignalProposalCreatedDataSchema,
]);
export type WorkSignalData = z.infer<typeof workSignalDataSchema>;
