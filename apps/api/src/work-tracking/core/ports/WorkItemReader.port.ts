// A work item as another feature reads it (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): the work items feature's published read port. Change request
// intake reads the work item it shapes into CRs through it, and never sees
// the feature's store, its kinds' tables or its validation.
//
// It is a read model, in words: each kind's text under the label its form
// uses, the "Done when" lines numbered, what the form settled, the
// repositories of its projects and the customer's others, its functional
// areas in order.

import type { WorkItemKind, WorkItemStatus, WorkItem as WorkItemWire } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

export interface WorkItemForIntake {
  id: string;
  customerId: string;
  clientId: string;
  kind: WorkItemKind;
  // `RQ-22`
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
  updatedAt: string;
  // The description and the kind's own text, in the kind's words; a text left
  // empty is left out.
  sections: { label: string; text: string }[];
  // `DW1`…, a Bug's What should happen first. The ids are positions in one
  // text column, so an edit renumbers every line after it: a reader that needs
  // them to hold keeps the lines it read.
  doneWhen: { id: string; text: string }[];
  // What the form decided: a Request's type, a Bug's severity, an Epic's
  // Initiative. A field left open is left out.
  settled: { name: string; value: string }[];
  // The proposed approach (_plans/plans-in-rogo-work-units.md, 1.2): the steps of the plan phases
  // it was filed from, a strong default design may depart from with a reason. Kept apart from
  // `sections`, which say what is needed. Null when it has none, or its kind takes none.
  guidance: string | null;
  // The repositories of its projects.
  repositories: { id: string; name: string; defaultBranch: string }[];
  // The customer's other repositories, for a work item that turns out to need
  // one it does not name.
  otherRepositories: { id: string; name: string; projectId: string }[];
  // In order, the first the primary.
  functionalAreas: { repositoryId: string; functionalAreaId: string }[];
  reporter: string | null;
  // Its attached files (_plans/target-chat-and-attachments.md, 2.5), in the order attached. The
  // bytes are read through `Attachments`.
  attachments: WorkItemAttachment[];
}

export interface WorkItemAttachment {
  id: string;
  filename: string;
  contentType: string;
  bytes: number;
  sha256: string;
}

// Another open work item of the customer that looks like this one.
export interface SimilarWorkItem {
  id: string;
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
}

// Another work item of the customer, as intake reads it beside the one it shapes: what it asks
// and which change requests it has, so the analyst builds on work still in flight.
export interface RelatedWorkItem {
  id: string;
  kind: WorkItemKind;
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
  // Its description and kind's text, as `WorkItemForIntake.sections`; empty for an open one of
  // its projects, which is listed by title only.
  sections: { label: string; text: string }[];
  doneWhen: { id: string; text: string }[];
  // Its change requests, in its order.
  changeRequestIds: string[];
}

// The work around a work item: what it comes after (its dependencies), what comes after it, and
// the other open work items of its projects.
export interface WorkAroundItem {
  comesAfter: RelatedWorkItem[];
  comesBefore: RelatedWorkItem[];
  // Open (to do, in progress), most recently updated first, none of the above, at most the limit.
  openInProjects: RelatedWorkItem[];
}

// A work item in a list a System reads (_plans/cr-retro/improvement-bot.md, 3.2): enough to tell
// whether what it would file is already there.
export interface WorkItemSummary {
  createdAt: string;
  id: string;
  kind: WorkItemKind;
  // `TD-12`
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
  createdBy: { kind: 'person' } | { kind: 'system'; systemId: string };
  updatedAt: string;
  projects: { id: string; name: string }[];
}

export interface WorkItemListFilter {
  createdSince?: Date;
  kinds?: readonly WorkItemKind[];
  statuses?: readonly WorkItemStatus[];
  // A number (`TD-12`, `#12`, `12`) or words of a title.
  q?: string;
  projectIds?: readonly string[];
  withoutChangeRequests?: boolean;
  notIn?: readonly string[];
  cursor?: string;
  limit: number;
}

export interface WorkItemReader {
  detail(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
    options?: { includeCreationOperation: boolean },
  ): Promise<(WorkItemWire & { opId?: string | null }) | null>;
  // Null when the customer has no work item with this id.
  get(customerId: string, workItemId: string, viewer: Viewer): Promise<WorkItemForIntake | null>;
  // The customer's open work items like it, through Ask (stage 1's
  // `similar_work`); empty when Ask has no model, or none is like it.
  similar(customerId: string, workItemId: string, viewer: Viewer): Promise<SimilarWorkItem[]>;
  // The work around it; all empty when the customer has no work item with this id.
  workAround(
    customerId: string,
    workItemId: string,
    options: { openLimit: number },
    viewer: Viewer,
  ): Promise<WorkAroundItem>;
  // The customer's work items the filter matches, in the list's order, any author.
  list(customerId: string, filter: WorkItemListFilter, viewer: Viewer): Promise<WorkItemSummary[]>;
}

let _impl: WorkItemReader | undefined;

export function registerWorkItemReader(impl: WorkItemReader): void {
  _impl = impl;
}

export function getWorkItemReader(): WorkItemReader {
  if (!_impl) {
    throw new Error('WorkItemReader not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemReader(): void {
  _impl = undefined;
}
