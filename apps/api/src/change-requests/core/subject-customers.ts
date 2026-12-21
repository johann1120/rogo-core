// The change request subjects a tool call names, to their customer (_plans/mvp-rework/
// 12-authorize-by-permissions.md, B2): a change request's is its repository's customer, a ticket's
// is its change request's. Registered on `SubjectCustomers` from the composition root; read by the
// systems middleware and the conversation tool guard.

import { getInteractiveTicketService } from '../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getOrgDirectory } from '../../organization/core/ports/OrgDirectory.port.js';
import { getSubjectCustomers } from '../../platform/core/ports/SubjectCustomers.port.js';
import type { Place } from '../../shared/core/domain/permission.js';
import { getNextActions } from '../../shared/core/next-actions/service.js';
import { getChangeRequestGateway } from './ports/ChangeRequestGateway.port.js';
import { getStepIns } from './ports/StepIns.port.js';

async function placeOfChangeRequest(changeRequestId: string): Promise<Place | null> {
  const [summary] = await getChangeRequestGateway().summaries([changeRequestId]);
  if (summary === undefined) return null;
  return getOrgDirectory().placeOf('repository', summary.repositoryId);
}

async function placeOfTicket(ticketId: string): Promise<Place | null> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  return ticket === null ? null : placeOfChangeRequest(ticket.changeRequestId);
}

export async function ticketActivityOf(ticketId: string): Promise<string | null> {
  const ticket = await getInteractiveTicketService().findById(ticketId);
  return ticket?.activityType ?? null;
}

// A next-actions subject (`<type>:<id>`): its owning change request's customer, as its
// registration names the change request; none for a subject no change request owns.
async function placeOfSubject(key: string): Promise<Place | null> {
  const at = key.indexOf(':');
  if (at <= 0) return null;
  const owner = await getNextActions().ownerOf({ type: key.slice(0, at), id: key.slice(at + 1) });
  if (owner.changeRequestId !== undefined) return placeOfChangeRequest(owner.changeRequestId);
  // A work item's (an intake's, a work item's own): its owner, as the work tracking resolver reads.
  if (owner.workItemId !== undefined)
    return getSubjectCustomers().placeOf('workItemId', owner.workItemId);
  return null;
}

export function changeRequestSubjectResolvers() {
  return {
    changeRequestId: placeOfChangeRequest,
    earlierChangeRequestId: placeOfChangeRequest,
    laterChangeRequestId: placeOfChangeRequest,
    afterId: placeOfChangeRequest,
    after: placeOfChangeRequest,
    ticketId: placeOfTicket,
    stepInId: async (id: string) => {
      const row = await getStepIns().get(id);
      return row ? placeOfChangeRequest(row.changeRequestId) : null;
    },
    subject: placeOfSubject,
  };
}
