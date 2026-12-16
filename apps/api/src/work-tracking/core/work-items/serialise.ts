// Work items on the wire: dates as ISO strings, and the display number
// (`E-7`) beside the number, so no client composes one.

import type {
  ChangeRequestOrderEntry,
  WorkItemChangeRequestsView,
  WorkItemCreatedBy,
  WorkItemOrderEntry,
  WorkItemOrderView as WorkItemOrderViewWire,
  WorkItemRef as WorkItemRefWire,
  WorkItem as WorkItemWire,
} from '@rogo/api-schemas';
import { getActors } from '../../../organization/core/ports/Actors.port.js';
import { displayNumber } from './kinds.js';
import type {
  ChangeRequestOrderEntryView,
  WorkItemOrderEntryView,
  WorkItemOrderView,
} from './order-service.js';
import type { CreatedBy, WorkItem, WorkItemRefRow } from './types.js';
import type { ChangeRequestsOfWorkItem } from './work-item-change-requests.js';

// Only a reference's own fields: a caller may hand a whole list row, whose creator a system
// reading the choices must not see (stage 4, 11).
export function serialiseWorkItemRef(ref: WorkItemRefRow): WorkItemRefWire {
  return {
    id: ref.id,
    kind: ref.kind,
    number: ref.number,
    displayNumber: displayNumber(ref.kind, ref.number),
    title: ref.title,
    status: ref.status,
  };
}

// Systems' names by id, read through the published port `Actors` (stage 4, 11).
export type SystemNames = ReadonlyMap<string, string>;

const NO_SYSTEMS: SystemNames = new Map();

// The names of the systems among these creators, in one read; none when a person made each.
export async function systemNamesOf(createdBy: readonly CreatedBy[]): Promise<SystemNames> {
  const ids = createdBy.flatMap((by) => (by.kind === 'system' ? [by.systemId] : []));
  return ids.length === 0 ? NO_SYSTEMS : getActors().names(ids);
}

// Who created it, named: a person by their sub, a system by its name (its id if it has none
// on record). Null for a person with no identity.
export function createdByWire(
  createdBy: CreatedBy,
  systems: SystemNames,
): WorkItemCreatedBy | null {
  if (createdBy.kind === 'system') {
    return { kind: 'system', name: systems.get(createdBy.systemId) ?? createdBy.systemId };
  }
  return createdBy.sub === null ? null : { kind: 'person', name: createdBy.sub };
}

export function serialiseWorkItem(
  item: WorkItem,
  epics: WorkItemRefRow[] | null = null,
  systems: SystemNames = NO_SYSTEMS,
): WorkItemWire {
  return {
    ...item,
    createdBy: createdByWire(item.createdBy, systems),
    displayNumber: displayNumber(item.kind, item.number),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    ...(epics !== null && { epics: epics.map((ref) => serialiseWorkItemRef(ref)) }),
  };
}

// A work item on the wire with its creator named: what every route answers with.
export async function wireWorkItem(
  item: WorkItem,
  epics: WorkItemRefRow[] | null = null,
): Promise<WorkItemWire> {
  return serialiseWorkItem(item, epics, await systemNamesOf([item.createdBy]));
}

// A work item's change requests on the wire (stage 2, chunk 4d): each link
// with its CR's summary and whether its turn has come (stage 3, 6b), the
// lines, the Epic's plan and whether it may close.
export function serialiseChangeRequestsView(
  view: ChangeRequestsOfWorkItem,
): WorkItemChangeRequestsView {
  return {
    changeRequests: view.changeRequests.map(({ link, summary, readiness }) => ({
      changeRequestId: link.changeRequestId,
      repositoryId: link.repositoryId,
      position: link.position,
      covers: link.covers,
      after: link.after,
      source: link.source,
      createdAt: link.createdAt.toISOString(),
      summary,
      readiness,
    })),
    doneWhen: view.doneWhen,
    uncovered: view.uncovered,
    plan:
      view.plan === null
        ? null
        : {
            version: view.plan.version,
            plan: view.plan.plan,
            source: view.plan.source,
            createdAt: view.plan.createdAt.toISOString(),
          },
    readyToClose: view.readyToClose,
  };
}

// The chain around a work item on the wire (stage 4, 7a).
function changeRequestOrderEntry(entry: ChangeRequestOrderEntryView): ChangeRequestOrderEntry {
  return {
    changeRequest: entry.changeRequest,
    workItem: entry.workItem === null ? null : { ...entry.workItem },
    note: entry.row.note,
    source: entry.row.source,
    createdBy: entry.row.createdBy,
    updatedAt: entry.row.updatedAt.toISOString(),
  };
}

function workItemOrderEntry(entry: WorkItemOrderEntryView): WorkItemOrderEntry {
  return {
    workItem: serialiseWorkItemRef(entry.workItem),
    note: entry.row.note,
    createdBy: entry.row.createdBy,
    updatedAt: entry.row.updatedAt.toISOString(),
  };
}

export function serialiseOrderView(view: WorkItemOrderView): WorkItemOrderViewWire {
  return {
    changeRequests: view.changeRequests.map((cr) => ({
      changeRequestId: cr.changeRequestId,
      comesAfter: cr.comesAfter.map((entry) => changeRequestOrderEntry(entry)),
      comesBefore: cr.comesBefore.map((entry) => changeRequestOrderEntry(entry)),
      readiness: cr.readiness,
    })),
    comesAfter: view.comesAfter.map((entry) => workItemOrderEntry(entry)),
    comesBefore: view.comesBefore.map((entry) => workItemOrderEntry(entry)),
  };
}
