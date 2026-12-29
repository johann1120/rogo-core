import {
  workItemInputSchema,
  workItemStatusBodySchema,
  workItemUpdateBodySchema,
} from '@rogo/api-schemas';
import type { ZodType } from 'zod';

export type FormField = { readonly as: string } | { readonly leftOut: string };

export interface FormFields {
  readonly inside?: string;
  readonly fields?: Readonly<Record<string, FormField>>;
}

const as = (field: string): FormField => ({ as: field });
const leftOut = (reason: string): FormField => ({ leftOut: reason });

const VERSION = leftOut('The tool reads the version itself when it gathers the facts to approve.');
const CUSTOMER = leftOut('The tool takes the customer from the record it names.');
const CLIENT = leftOut('The tool takes the client from the customer.');
const RUN = leftOut('The tool acts on the current run, which it reads itself.');
const EXPECTED = leftOut('The act names the version it was offered on in `subject`.');
const STATUS = leftOut('set_status sets it, with its reason.');
const ORG_SETTINGS = { settings: leftOut('No page edits this block.') };
const REPOSITORY_SETTINGS = {
  settings: leftOut('repo_git_set edits it, one named field at a time.'),
};
const ORG_EXTRAS = {
  description: leftOut('org_edit sets it.'),
  ...ORG_SETTINGS,
  isActive: leftOut('org_edit sets it.'),
};

export const HANDLER_PARSED: Readonly<Record<string, ZodType>> = {
  'post /work-items/': workItemInputSchema,
  'patch /work-items/:id': workItemUpdateBodySchema,
  'patch /work-items/:id/status': workItemStatusBodySchema,
};

export const FORM_FIELDS: Readonly<Record<string, FormFields>> = {
  'post /dev/bench/runs': {
    fields: { requiredBy: leftOut('Says who asked; the tool fills it in.') },
  },
  'post /product/subjects/:kind/:id/notes/:noteId/move': { fields: { toSubject: as('toKind') } },
  'post /product/subjects/:kind/:id/attachments/:fileId/move': {
    fields: { toId: as('toWorkItemId') },
  },
  'patch /product/ideas/:id': { fields: { projectId: as('toProjectId') } },
  'post /product/products/:id/work-item-attachments': {
    fields: {
      areaIds: leftOut('The page checks the areas early; product_work_create checks them.'),
    },
  },
  'post /product/capture': {
    fields: {
      as: leftOut(
        'Each choice of the form is a tool: idea_capture, note_add, product_work_create.',
      ),
      subject: leftOut('note_add takes the subject a note goes on.'),
    },
  },
  'post /clients/': { fields: ORG_EXTRAS },
  'post /customers/': { fields: ORG_EXTRAS },
  'post /products/': { fields: ORG_EXTRAS },
  'post /projects/': { fields: ORG_EXTRAS },
  'put /clients/:id': { fields: ORG_SETTINGS },
  'put /customers/:id': { fields: ORG_SETTINGS },
  'put /products/:id': { fields: ORG_SETTINGS },
  'put /projects/:id': { fields: ORG_SETTINGS },
  'post /repositories/': { fields: REPOSITORY_SETTINGS },
  'put /repositories/:id': { fields: REPOSITORY_SETTINGS },
  'post /providers/': { fields: { id: as('providerId') } },
  'put /agents/:id': { inside: 'patch' },
  'post /work-items/aids/similar-work': {
    fields: {
      clientId: CLIENT,
    },
  },
  'post /work-items/aids/suggest-functional-areas': { fields: { clientId: CLIENT } },
  'post /work-items/by-change-requests': {
    fields: { ids: leftOut('The page asks for the rows it shows; list_crs lists them all.') },
  },
  'post /work-items/:id/change-requests/link': { fields: { updatedAt: VERSION } },
  'post /work-items/:id/convert-to-epic': {
    fields: { projectIds: as('addProjectIds'), updatedAt: VERSION },
  },
  'post /change-requests/:id/run-retrospectives/': {
    fields: { offered: leftOut('Says which button of the page was pressed.') },
  },
  'post /change-requests/:id/run-retrospectives/:retroId/follow-ups': {
    fields: { customerId: CUSTOMER },
  },
  'post /run-findings/:findingId/decisions': { fields: { customerId: CUSTOMER } },
  'post /run-findings/:findingId/proposals': { fields: { customerId: CUSTOMER } },
  'post /run-retrospectives/': { fields: { customerId: CUSTOMER } },
  'post /run-retrospectives/:retroId/follow-ups': { fields: { customerId: CUSTOMER } },
  'post /runs/:crId/questions': {
    fields: {
      customerId: CUSTOMER,
      kind: leftOut('Names the ready-made question a button of the page asks.'),
    },
  },
  'post /change-requests/:id/tickets/:ticketId/resolve': {
    fields: { outcome: leftOut('Each outcome is a tool: approve, reject, answer_ticket.') },
  },
  'post /change-requests/:id/tickets/:ticketId/design-review/verdict': { inside: 'verdict' },
  'post /change-requests/:id/restart': { fields: { expectedRunId: RUN } },
  'post /change-requests/:id/redo': { fields: { expectedRunId: RUN } },
  'post /change-requests/:id/release': {
    fields: { anyway: leftOut('A person’s release always goes through overlapping work.') },
  },
  'post /change-requests/:id/grant-rounds': {
    fields: {
      budget: leftOut('The act grants on the budget the gate ran out of.'),
      expected: EXPECTED,
    },
  },
  'post /change-requests/:id/override-review': { fields: { expected: EXPECTED } },
  'put /cr-intake/intakes/:id/answers/:questionId': { fields: { answer: as('answers') } },
  'post /work-items/': {
    fields: {
      clientId: CLIENT,
      customerId: leftOut('The guard offers it on every tool of one customer.'),
      status: STATUS,
      cancelReason: STATUS,
      duplicateOfId: STATUS,
    },
  },
  'patch /work-items/:id': {
    fields: {
      clientId: CLIENT,
      kind: leftOut('The kind never changes on an edit; convert_to_epic makes an Epic.'),
      status: STATUS,
      cancelReason: STATUS,
      duplicateOfId: STATUS,
      updatedAt: VERSION,
    },
  },
  'patch /work-items/:id/status': { fields: { updatedAt: VERSION } },
};
