// Proposed work items, a person's side (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.5),
// mounted at `/api/work-item-proposals`:
//
// - `GET /?customerId&status`: the customer's, newest first (`open`: pending, and accepted with no
//   work item yet)
// - `GET /?changeRequestId[&customerId]`: every proposal linked to the change request, in every
//   status, oldest first, under the change request's own customer — its review follow-ups on the
//   CR page (obligation-list-review-and-scoped-revision 5.7); 404 for an unknown change request,
//   or one that is not the `customerId` named
// - `GET /:id?customerId`: one of the customer's
// - `GET /:id/customer`: the customer a proposal belongs to — what its link opens the page under
// - `POST /:id/accept` (`{ customerId, projectId? }`): files the draft as the person
// - `POST /:id/decline` (`{ customerId, note? }`), `POST /:id/reconsider` (`{ customerId }`)
// - `POST /:id/file` (`{ customerId }`): File it, for an accept whose filing did not finish
//
// Every route takes the `customerId` the request names and answers 404 for a proposal of another
// customer; people are not scoped to customers yet (R45), so there is no per-person check to make.
// None declares `allowsSystems()`: a System proposes through its toolset and is refused here by
// the default deny.

import {
  idParamSchema,
  type WorkItemProposalAcceptBody,
  type WorkItemProposalCustomerBody,
  type WorkItemProposalDeclineBody,
  type WorkItemProposalFiled,
  type WorkItemProposalListQuery,
  type WorkItemProposalWire,
  workItemCustomerQuerySchema,
  workItemProposalAcceptBodySchema,
  workItemProposalCustomerBodySchema,
  workItemProposalDeclineBodySchema,
  workItemProposalListQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { orProposalHttp } from '../../../shared/features/_shared/proposal-errors.js';
import {
  type FiledProposal,
  getWorkItemProposals,
  type ListedProposal,
} from '../../core/ports/WorkItemProposals.port.js';

export const workItemProposalsRouter: ExpressRouter = Router();

export function wireProposal(listed: ListedProposal): WorkItemProposalWire {
  const { proposal } = listed;
  return {
    id: proposal.id,
    ...(listed.idea === undefined ? {} : { idea: listed.idea }),
    ...(listed.captureAsIdea === undefined ? {} : { captureAsIdea: listed.captureAsIdea }),
    ...(proposal.fileInProjectId === null ? {} : { fileInProjectId: proposal.fileInProjectId }),
    customerId: proposal.customerId,
    kind: proposal.kind,
    key: proposal.key,
    status: proposal.status,
    draft: proposal.draft,
    rationale: proposal.rationale,
    changeRequestId: proposal.changeRequestId,
    changeRequestRef: listed.changeRequestRef,
    proposer: listed.proposer,
    proposedBy: proposal.proposedBy,
    decidedBy: proposal.decidedBy,
    decidedAt: proposal.decidedAt?.toISOString() ?? null,
    note: proposal.note,
    projectId: proposal.projectId,
    workItemId: proposal.workItemId,
    workItemRef: proposal.workItemRef,
    filingError: proposal.filingError,
    link: listed.link,
    createdAt: proposal.createdAt.toISOString(),
    updatedAt: proposal.updatedAt.toISOString(),
  };
}

export function wireFiled(filed: FiledProposal): WorkItemProposalFiled {
  return {
    proposal: wireProposal(filed.proposal),
    workItem: filed.workItem,
    ...(filed.idea === undefined ? {} : { idea: filed.idea }),
    filingError: filed.filingError,
  };
}

// The default deny keeps Systems out; a request with no person is refused the same way.
function personOf(req: Request): PersonActor {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor;
}

workItemProposalsRouter.get(
  '/',
  validate({ query: workItemProposalListQuerySchema }),
  async (req, res) => {
    const { customerId, changeRequestId, status } =
      req.query as unknown as WorkItemProposalListQuery;
    if (changeRequestId !== undefined) {
      const linked = await getWorkItemProposals().ofChangeRequest(changeRequestId, viewerOf(res));
      if (linked === null || (customerId !== undefined && linked.customerId !== customerId)) {
        throw new HttpError(404, 'NOT_FOUND', `No change request ${changeRequestId}`);
      }
      res.json({ data: linked.proposals.map((p) => wireProposal(p)) });
      return;
    }
    // Unreached: the query schema refuses a request naming neither.
    if (customerId === undefined) {
      throw new HttpError(400, 'VALIDATION_FAILED', 'customerId or changeRequestId is required');
    }
    const proposals = await getWorkItemProposals().list(customerId, status, viewerOf(res));
    res.json({ data: proposals.map((p) => wireProposal(p)) });
  },
);

workItemProposalsRouter.get(
  '/:id',
  validate({ params: idParamSchema, query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    const proposal = await orProposalHttp(() =>
      getWorkItemProposals().get(customerId, id, viewerOf(res)),
    );
    res.json({ data: wireProposal(proposal) });
  },
);

workItemProposalsRouter.get(
  '/:id/customer',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const customerId = await getWorkItemProposals().customerOf(id);
    if (customerId === null) throw new HttpError(404, 'NOT_FOUND', `No proposal ${id}`);
    res.json({ data: { customerId } });
  },
);

workItemProposalsRouter.post(
  '/:id/accept',
  validate({ params: idParamSchema, body: workItemProposalAcceptBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId, projectId } = req.body as WorkItemProposalAcceptBody;
    const filed = await orProposalHttp(() =>
      getWorkItemProposals().accept(
        personOf(req),
        customerId,
        id,
        {
          ...(projectId !== undefined && { projectId }),
        },
        viewerOf(res),
      ),
    );
    res.json({ data: wireFiled(filed) });
  },
);

workItemProposalsRouter.post(
  '/:id/file',
  validate({ params: idParamSchema, body: workItemProposalCustomerBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.body as WorkItemProposalCustomerBody;
    const filed = await orProposalHttp(() =>
      getWorkItemProposals().fileIt(personOf(req), customerId, id, viewerOf(res)),
    );
    res.json({ data: wireFiled(filed) });
  },
);

workItemProposalsRouter.post(
  '/:id/decline',
  validate({ params: idParamSchema, body: workItemProposalDeclineBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId, note } = req.body as WorkItemProposalDeclineBody;
    const declined = await orProposalHttp(() =>
      getWorkItemProposals().decline(personOf(req), customerId, id, viewerOf(res), note),
    );
    res.json({ data: wireProposal(declined) });
  },
);

workItemProposalsRouter.post(
  '/:id/reconsider',
  validate({ params: idParamSchema, body: workItemProposalCustomerBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.body as WorkItemProposalCustomerBody;
    const pending = await orProposalHttp(() =>
      getWorkItemProposals().reconsider(customerId, id, viewerOf(res)),
    );
    res.json({ data: wireProposal(pending) });
  },
);
