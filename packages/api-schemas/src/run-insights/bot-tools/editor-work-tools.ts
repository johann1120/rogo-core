import { z } from 'zod';
import { resolveTicketBodySchema } from '../../agent-execution/interactive-ticket.js';
import { sessionEventsQuerySchema } from '../../agent-execution/session-event.js';
import { intakeQuestionLevelBodySchema } from '../../change-requests/cr-intake/routes.js';
import { customerReleaseMarkSchema } from '../../change-requests/customer-releases.js';
import { runBaselinesQuerySchema } from '../../change-requests/run-baselines.js';
import {
  carryOnBodySchema,
  stepInNoteBodySchema,
  stepInRequestBodySchema,
} from '../../change-requests/step-ins.js';
import { inFlightDoneSchema, inFlightHistoryQuerySchema } from '../../dispatch/in-flight/view.js';
import { releaseUnmergedBodySchema } from '../../dispatch/permission.js';
import { dispatchSettingsBodySchema } from '../../dispatch/report.js';
import {
  knownFactDecisionBodySchema,
  knownFactRetirementBodySchema,
} from '../../governance/known-facts.js';
import { aidDraftSchema } from '../../work-tracking/work-items/aids.js';
import { forwardQuestionBodySchema } from '../../work-tracking/work-items/forwarded-questions.js';
import {
  workItemProposalAcceptBodySchema,
  workItemProposalCustomerBodySchema,
  workItemProposalDeclineBodySchema,
} from '../../work-tracking/work-items/proposals.js';

const workProposalId = z.uuid();
const changeRequestId = z.uuid();
const stepInId = z.uuid();
const ofTicket = { changeRequestId, ticketId: z.uuid() };

export const inFlightAreasInputSchema = z
  .object({
    customerId: z.uuid(),
    of: z
      .enum(['repository', 'area', 'capability', 'work_item'])
      .default('repository')
      .describe(
        'repository: every area of one code map; area: the open work in one area (`repositoryId`, and `functionalAreaId` unless the whole repository is asked); capability: `capabilityId`; work_item: what `workItemId` changed.',
      ),
    productId: z.uuid().optional(),
    repositoryId: z.uuid().optional(),
    functionalAreaId: z.string().min(1).max(200).optional(),
    capabilityId: z.uuid().optional(),
    workItemId: z.uuid().optional(),
    done: inFlightDoneSchema.optional(),
  })
  .superRefine(({ of, ...named }, ctx) => {
    const needs = [
      { of: 'area', field: 'repositoryId', value: named.repositoryId },
      { of: 'capability', field: 'capabilityId', value: named.capabilityId },
      { of: 'work_item', field: 'workItemId', value: named.workItemId },
    ];
    for (const need of needs)
      if (need.of === of && need.value === undefined)
        ctx.addIssue({
          code: 'custom',
          path: [need.field],
          message: `${need.field} is required.`,
        });
  });

export const EDITOR_WORK_TOOL_INPUTS = {
  work_item_proposal_read: workItemProposalCustomerBodySchema.extend({ workProposalId }),
  work_item_proposal_accept: workItemProposalAcceptBodySchema.extend({ workProposalId }),
  work_item_proposal_decline: workItemProposalDeclineBodySchema.extend({ workProposalId }),
  work_item_proposal_file: workItemProposalCustomerBodySchema.extend({ workProposalId }),
  work_item_proposal_reconsider: workItemProposalCustomerBodySchema.extend({ workProposalId }),
  forwarded_questions_read: z.object({ workItemId: z.uuid() }),
  forwarded_question_send: forwardQuestionBodySchema.extend({ workItemId: z.uuid() }),
  areas_suggest: aidDraftSchema.omit({ clientId: true }),
  step_in_open: stepInRequestBodySchema.extend({ changeRequestId }),
  step_ins_list: z.object({ changeRequestId: changeRequestId.optional() }),
  step_in_offer: z.object({ changeRequestId, activityRecordId: z.uuid() }),
  step_in_note: stepInNoteBodySchema.extend({ stepInId }),
  step_in_carry_on: carryOnBodySchema.extend({ stepInId }),
  step_in_close: z.object({ stepInId }),
  step_in_delete: z.object({ stepInId }),
  ticket_session_start: z.object(ofTicket),
  ticket_session_read: sessionEventsQuerySchema.extend(ofTicket),
  ticket_session_submit: resolveTicketBodySchema.extend(ofTicket),
  ticket_workspace_open: z.object(ofTicket),
  dispatch_settings_set: dispatchSettingsBodySchema,
  dispatch_release: releaseUnmergedBodySchema,
  customer_release_record: customerReleaseMarkSchema.extend({ repositoryId: z.uuid() }),
  customer_releases_read: z.object({ repositoryId: z.uuid() }),
  known_facts_list: z.object({ changeRequestId }),
  known_fact_decide: knownFactDecisionBodySchema.extend({ knownFactId: z.uuid() }),
  known_fact_retire: knownFactRetirementBodySchema.extend({ knownFactId: z.uuid() }),
  intake_question_level: intakeQuestionLevelBodySchema.extend({
    intakeId: z.uuid(),
    questionId: z.string().min(1).max(200),
  }),
  area_sync_status: z.object({ customerId: z.uuid(), productId: z.uuid() }),
  area_sync_retry: z.object({
    customerId: z.uuid(),
    productId: z.uuid(),
    opId: z.string().min(1).max(200),
  }),
  in_flight_areas: inFlightAreasInputSchema,
  in_flight_history: inFlightHistoryQuerySchema,
  cr_review_evidence: z.object({ changeRequestId, activityRecordId: z.uuid() }),
  cr_step_files: z.object({
    changeRequestId,
    stepKey: z
      .string()
      .min(1)
      .max(300)
      .describe('The step and its cycle, as cr_documents lists it.'),
    activityRecordId: z.uuid().optional(),
  }),
  cr_tool_calls: z.object({ changeRequestId, activityRecordId: z.uuid() }),
  redo_history: z.object({ changeRequestId }),
  run_baselines: runBaselinesQuerySchema,
} as const;
