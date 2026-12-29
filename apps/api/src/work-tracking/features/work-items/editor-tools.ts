import type { EditorTools } from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import { actorId, person } from '../../../shared/core/domain/actor.js';
import { orProposalHttp } from '../../../shared/features/_shared/proposal-errors.js';
import { clientOfCustomer } from '../../core/agent-interface/reads.js';
import { getWorkItemProposals } from '../../core/ports/WorkItemProposals.port.js';
import { suggestFunctionalAreas } from '../../core/work-items/aids/suggest-functional-areas.js';
import { forwardedQuestionsOf, forwardQuestion } from './forwarded-questions.routes.js';
import { wireFiled, wireProposal } from './proposals.routes.js';

export const WORK_ITEM_EDITOR_TOOLS = {
  work_item_proposal_read: {
    effect: 'read',
    description:
      'One proposed work item (`workProposalId`): its draft, why it was proposed and by whom, its status, and the work item it was filed as.',
    run: async (_by, { customerId, workProposalId }, viewer) =>
      wireProposal(
        await orProposalHttp(() => getWorkItemProposals().get(customerId, workProposalId, viewer)),
      ),
  },
  work_item_proposal_accept: {
    effect: 'act',
    description:
      'Accept a proposed work item: its draft is filed as you, in `projectId` or the project of its change request. `filingError` says why when the filing did not finish; work_item_proposal_file finishes it.',
    run: async (by, { customerId, workProposalId, projectId }, viewer) =>
      wireFiled(
        await orProposalHttp(() =>
          getWorkItemProposals().accept(
            person(by.sub),
            customerId,
            workProposalId,
            projectId === undefined ? {} : { projectId },
            viewer,
          ),
        ),
      ),
  },
  work_item_proposal_decline: {
    effect: 'act',
    description:
      'Decline a proposed work item, with an optional `note` for the proposer. Its key is refused until someone reconsiders it.',
    run: async (by, { customerId, workProposalId, note }, viewer) =>
      wireProposal(
        await orProposalHttp(() =>
          getWorkItemProposals().decline(person(by.sub), customerId, workProposalId, viewer, note),
        ),
      ),
  },
  work_item_proposal_file: {
    effect: 'act',
    description:
      'File an accepted proposal whose filing did not finish. One that already has its work item answers it.',
    run: async (by, { customerId, workProposalId }, viewer) =>
      wireFiled(
        await orProposalHttp(() =>
          getWorkItemProposals().fileIt(person(by.sub), customerId, workProposalId, viewer),
        ),
      ),
  },
  work_item_proposal_reconsider: {
    effect: 'act',
    description:
      'Put a declined proposal back to pending, so it can be accepted or proposed again.',
    run: async (_by, { customerId, workProposalId }, viewer) =>
      wireProposal(
        await orProposalHttp(() =>
          getWorkItemProposals().reconsider(customerId, workProposalId, viewer),
        ),
      ),
  },
  forwarded_questions_read: {
    effect: 'read',
    description:
      'The questions Rogo’s people sent to the person who asked for a work item, oldest first, with each answer and who gave it.',
    run: (_by, { workItemId }) => forwardedQuestionsOf(workItemId),
  },
  forwarded_question_send: {
    effect: 'act',
    description:
      'Send a question to the person who asked for a work item, on their site: `text`, `why` you ask, and up to six `choices` to pick from. forwarded_questions_read shows the answer.',
    run: (by, { workItemId, ...question }) => forwardQuestion(workItemId, question, actorId(by)),
  },
  areas_suggest: {
    effect: 'read',
    description:
      'The functional areas a work item would touch, each with the model’s reason, from its `kind`, text and `projectIds`: the work item form’s aid. Every call is a model call; the answer is a suggestion.',
    run: async (_by, draft, viewer) => ({
      suggestions: await suggestFunctionalAreas(
        { ...draft, clientId: await clientOfCustomer(draft.customerId) },
        viewer,
      ),
    }),
  },
} as const satisfies Partial<EditorTools>;
