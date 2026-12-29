import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkItemCreateOperation } from './create-receipts.js';
// Adding, changing and deleting work items: the rules, then the checks against
// org data and the code map, then the store
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
//
// The database cannot check what points outside `work_items` (the client, the
// customer, the projects, the functional areas), so this does, on every write.
// A save checks only the projects and functional areas it ADDS (decision 12):
// a project removed on the org side, or an area no longer in its code map,
// stays on the work item until the operator removes it, so a title edit never
// fails because something changed upstream.

import type { WorkItemInput, WorkItemProblem } from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { Actor } from '../../../shared/core/domain/actor.js';
import { auditAgentAct } from './agent-act.js';
import { attachmentPlanOf, fileProblems } from './attachments.js';
import {
  HasChangeRequestsError,
  WorkItemHasLinksError,
  WorkItemNotFoundError,
  WorkItemProblemsError,
} from './errors.js';
import { kindRules } from './kinds.js';
import { logWorkItem } from './log.js';
import { getFunctionalAreaCatalog } from './ports/FunctionalAreaCatalog.port.js';
import { getWorkItemStore, type WorkItemStatusChange } from './ports/WorkItemStore.port.js';
import { signalWorkItem } from './signal.js';
import type { WorkItem, WorkItemRefRow } from './types.js';
import { validateStatus, validateWorkItem } from './validation.js';
import { liveChangeRequests, summariesOf } from './work-item-change-requests.js';

const areaKey = (area: { repositoryId: string; functionalAreaId: string }): string =>
  `${area.repositoryId}:${area.functionalAreaId}`;

// A work item and, for an Initiative, its Epics.
export interface WorkItemView {
  workItem: WorkItem;
  epics: WorkItemRefRow[] | null;
}

export async function getWorkItem(
  customerId: string,
  id: string,
  viewer: Viewer,
): Promise<WorkItemView> {
  const workItem = await getWorkItemStore().findById(customerId, id, viewer);
  if (workItem === null) throw new WorkItemNotFoundError(id);
  const epics =
    workItem.kind === 'initiative'
      ? await getWorkItemStore().epicsOf(customerId, id, viewer)
      : null;
  return { workItem, epics };
}

// Who asks is recorded on the work item (stage 4, 11); null is a person with no identity.
// `WorkItemCreator` (`work-item-creator.ts`) is the published way in, with a system's limits.
export async function createWorkItem(
  input: WorkItemInput,
  by: Actor | null,
  viewer: Viewer,
  operation?: WorkItemCreateOperation,
  beforeSignal?: (id: string) => Promise<void>,
): Promise<WorkItem> {
  if (operation !== undefined) {
    const replay = await getWorkItemStore().replayCreate(input.customerId, operation);
    if (replay !== null) return replay;
  }
  const problems = await createProblems(input, viewer);
  if (problems.length > 0) throw new WorkItemProblemsError(problems);
  const created = await getWorkItemStore().create(input, by, attachmentPlanOf(input), operation);
  logWorkItem(
    created.id,
    'work_item.created',
    { kind: created.kind, status: created.status, by: by?.kind ?? null },
    { customerId: created.customerId },
  );
  await beforeSignal?.(created.id);
  await signalWorkItem(created.customerId, created.id, true);
  return created;
}

// What a create would refuse, without writing: the rules, then the checks against org data and
// the code map. A proposal's accept asks it before it writes the accept
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3).
export async function createProblems(
  input: WorkItemInput,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  return [
    ...validateWorkItem(input, kindRules(input.kind)),
    ...(await clientProblems(input, viewer)),
    ...(await linkProblems(input, null, viewer)),
    ...(await fileProblems(input, null, viewer)),
  ];
}

export async function updateWorkItem(
  id: string,
  input: WorkItemInput,
  expectedUpdatedAt: Date,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<WorkItem> {
  const current = await getWorkItemStore().findById(input.customerId, id, viewer);
  if (current === null) throw new WorkItemNotFoundError(id);
  const fixed: WorkItemProblem[] = [];
  if (input.kind !== current.kind) {
    fixed.push({ field: 'kind', message: "A work item's kind does not change." });
  }
  if (input.clientId !== current.clientId) {
    fixed.push({ field: 'clientId', message: "A work item's client does not change." });
  }
  const problems = [
    ...fixed,
    ...validateWorkItem(input, kindRules(current.kind), id),
    ...(fixed.length > 0 ? [] : await linkProblems(input, current, viewer)),
    ...(fixed.length > 0 ? [] : await fileProblems(input, id, viewer)),
  ];
  if (problems.length > 0) throw new WorkItemProblemsError(problems);
  const updated = await getWorkItemStore().update(
    input.customerId,
    id,
    input,
    expectedUpdatedAt,
    attachmentPlanOf(input),
  );
  auditAgentAct(audit, { kind: 'work_item', id });
  logWorkItem(id, 'work_item.edited', { fields: changedFields(current, input) });
  await signalWorkItem(updated.customerId, id);
  return updated;
}

export async function setWorkItemStatus(
  customerId: string,
  id: string,
  change: WorkItemStatusChange,
  expectedUpdatedAt: Date,
  viewer: Viewer,
  audit?: ActionAuditContext,
): Promise<WorkItem> {
  const current = await getWorkItemStore().findById(customerId, id, viewer);
  if (current === null) throw new WorkItemNotFoundError(id);
  const problems = [
    ...validateStatus(change, kindRules(current.kind), id),
    ...(change.duplicateOfId !== null && change.duplicateOfId !== current.duplicateOfId
      ? await duplicateProblems(customerId, change.duplicateOfId, viewer)
      : []),
  ];
  if (problems.length > 0) throw new WorkItemProblemsError(problems);
  const updated = await getWorkItemStore().setStatus(customerId, id, change, expectedUpdatedAt);
  auditAgentAct(audit, { kind: 'work_item', id });
  logWorkItem(id, 'work_item.status_changed', { from: current.status, to: updated.status });
  await signalWorkItem(customerId, id);
  return updated;
}

// A work item with change requests is not deleted: it is canceled instead,
// which keeps its record (stage 2, chunk 4d). A link whose CR no longer
// exists does not count, and goes with it.
export async function deleteWorkItem(
  customerId: string,
  id: string,
  viewer: Viewer,
): Promise<void> {
  const store = getWorkItemStore();
  if ((await store.findById(customerId, id, viewer)) === null) throw new WorkItemNotFoundError(id);
  const { live, dangling } = await liveChangeRequests(await store.linksOf([id], viewer), viewer);
  if (live.length > 0) throw new HasChangeRequestsError(live);
  try {
    await store.delete(customerId, id, viewer, dangling);
  } catch (error) {
    // A CR linked between the read and the delete.
    if (error instanceof WorkItemHasLinksError) {
      throw new HasChangeRequestsError(await summariesOf(error.changeRequestIds, viewer));
    }
    throw error;
  }
  logWorkItem(id, 'work_item.deleted', { danglingLinks: dangling.length });
  await signalWorkItem(customerId, id);
}

// The names of the fields an edit changed, for its line — never their values.
function changedFields(current: WorkItem, input: WorkItemInput): string[] {
  const before = new Map(Object.entries(current));
  return Object.entries(input)
    .filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(before.get(field)))
    .map(([field]) => field);
}

// The client is the customer's. Checked on create only: an update may not
// change either (`updateWorkItem` refuses it).
async function clientProblems(input: WorkItemInput, viewer: Viewer): Promise<WorkItemProblem[]> {
  const customers = await getOrgDirectory().customers(input.clientId, viewer.restrictedTo());
  return customers.some((customer) => customer.id === input.customerId)
    ? []
    : [{ field: 'customerId', message: "The customer is not one of the client's." }];
}

// What the input links to that it did not link to before: its projects, its
// functional areas, its Initiative and the work item it duplicates.
async function linkProblems(
  input: WorkItemInput,
  current: WorkItem | null,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const initiativeId = 'initiativeId' in input ? (input.initiativeId ?? null) : null;
  const hadInitiative = current !== null && 'initiativeId' in current ? current.initiativeId : null;
  const duplicateOfId = input.duplicateOfId ?? null;
  return [
    ...(await projectProblems(input, current, viewer)),
    ...(await areaProblems(input, current, viewer)),
    ...(initiativeId !== null && initiativeId !== hadInitiative
      ? await initiativeProblems(input.customerId, initiativeId, viewer)
      : []),
    ...(duplicateOfId !== null && duplicateOfId !== (current?.duplicateOfId ?? null)
      ? await duplicateProblems(input.customerId, duplicateOfId, viewer)
      : []),
  ];
}

// Each project it adds is one of the customer's.
async function projectProblems(
  input: WorkItemInput,
  current: WorkItem | null,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const had = new Set(current?.projectIds);
  const added = input.projectIds.filter((projectId) => !had.has(projectId));
  if (added.length === 0) return [];
  const products = await getOrgDirectory().products(input.customerId, viewer.restrictedTo());
  const customerProjects = new Set(products.flatMap((p) => p.projects.map((pr) => pr.id)));
  const foreign = added.filter((projectId) => !customerProjects.has(projectId));
  if (foreign.length === 0) return [];
  return [
    {
      field: 'projectIds',
      message:
        foreign.length === 1
          ? 'That project is not one of the customer’s.'
          : 'Those projects are not the customer’s.',
    },
  ];
}

export async function areasInProjects(
  areas: WorkItemInput['functionalAreas'],
  projectIds: readonly string[],
  viewer: Viewer,
): Promise<WorkItemInput['functionalAreas']> {
  const repositories = await getOrgDirectory().repositories(projectIds, viewer.restrictedTo());
  const within = new Set(repositories.map((repository) => repository.id));
  return areas.filter((area) => within.has(area.repositoryId));
}

// Each functional area it adds is in the code map of a repository of its
// projects — as it is, or by a former id: a work item filed from something
// written before a rename (a retrospective's draft) keeps the id it names, and
// every reader resolves it (_plans/functional-areas/functional-area-hierarchy.md,
// step 2.4).
async function areaProblems(
  input: WorkItemInput,
  current: WorkItem | null,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const had = new Set((current?.functionalAreas ?? []).map((area) => areaKey(area)));
  const added = input.functionalAreas
    .map((area, index) => ({ area, index }))
    .filter(({ area }) => !had.has(areaKey(area)));
  if (added.length === 0) return [];
  const repositories = await getOrgDirectory().repositories(
    input.projectIds,
    viewer.restrictedTo(),
  );
  const catalog = await getFunctionalAreaCatalog().functionalAreas(
    repositories.map((repository) => repository.id),
  );
  const known = new Set(
    catalog.areas.flatMap((area) => [
      areaKey(area),
      ...area.formerly.map((former) => areaKey({ ...area, functionalAreaId: former })),
    ]),
  );
  return added
    .filter(({ area }) => !known.has(areaKey(area)))
    .map(({ index }) => ({
      field: `functionalAreas.${String(index)}`,
      message: 'Not in the code map of a repository of its projects.',
    }));
}

async function initiativeProblems(
  customerId: string,
  initiativeId: string,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const initiative = await getWorkItemStore().findById(customerId, initiativeId, viewer);
  return initiative?.kind === 'initiative'
    ? []
    : [{ field: 'initiativeId', message: 'Pick an Initiative of this customer.' }];
}

async function duplicateProblems(
  customerId: string,
  duplicateOfId: string,
  viewer: Viewer,
): Promise<WorkItemProblem[]> {
  const survivor = await getWorkItemStore().findById(customerId, duplicateOfId, viewer);
  return survivor === null
    ? [{ field: 'duplicateOfId', message: 'Pick a work item of this customer.' }]
    : [];
}
