// The published port `WorkItemReader` over the feature's own store and org
// directory (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d):
// a work item in the words its form uses, for change request intake.
//
// What differs by kind — the labels, which text is `DW1`, what the form
// settled — is read from the kinds table; nothing here names a kind.

import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getAttachments } from '../ports/Attachments.port.js';
import type {
  RelatedWorkItem,
  SimilarWorkItem,
  WorkAroundItem,
  WorkItemForIntake,
  WorkItemListFilter,
  WorkItemReader,
  WorkItemSummary,
} from '../ports/WorkItemReader.port.js';
import { similarWork } from './aids/similar-work.js';
import { WORK_ITEM_OWNER } from './attachments.js';
import { doneWhenLines, textOf } from './done-when.js';
import { displayNumber, kindRules } from './kinds.js';
import { getWorkItemStore } from './ports/WorkItemStore.port.js';
import { wireWorkItem } from './serialise.js';
import type { WorkItem, WorkItemListSource } from './types.js';

// How many open work items of its projects the store is asked for before the newest are kept.
const OPEN_SCAN = 200;

function sectionsOf(item: WorkItem): WorkItemForIntake['sections'] {
  const rules = kindRules(item.kind);
  const own = rules.ownText.flatMap(({ field, label }) => {
    const text = textOf(item, field);
    return text === null ? [] : [{ label, text }];
  });
  return [{ label: rules.descriptionLabel, text: item.description }, ...own];
}

// Its proposed approach, when its kind takes one and it is written.
function guidanceOf(item: WorkItem): string | null {
  const text = item.guidance?.trim() ?? '';
  return kindRules(item.kind).hasGuidance && text !== '' ? text : null;
}

async function settledOf(item: WorkItem, viewer: Viewer): Promise<WorkItemForIntake['settled']> {
  const settled = kindRules(item.kind).settled.flatMap(({ field, label, words }) => {
    const value = textOf(item, field);
    // eslint-disable-next-line security/detect-object-injection -- `value` is one of the field's closed set
    return value === null ? [] : [{ name: label, value: words[value] ?? value }];
  });
  // An Epic's Initiative, by its number and title.
  const initiativeId = 'initiativeId' in item ? item.initiativeId : null;
  if (initiativeId === null) return settled;
  const initiative = await getWorkItemStore().findById(item.customerId, initiativeId, viewer);
  if (initiative === null) return settled;
  return [
    ...settled,
    {
      name: 'Initiative',
      value: `${displayNumber(initiative.kind, initiative.number)} ${initiative.title}`,
    },
  ];
}

async function repositoriesOf(
  item: WorkItem,
  viewer: Viewer,
): Promise<{
  repositories: WorkItemForIntake['repositories'];
  otherRepositories: WorkItemForIntake['otherRepositories'];
}> {
  const org = getOrgDirectory();
  const own = await org.repositories(item.projectIds, viewer.restrictedTo());
  const products = await org.products(item.customerId, viewer.restrictedTo());
  const everyProject = products.flatMap((product) => product.projects.map((p) => p.id));
  const ownIds = new Set(own.map((repository) => repository.id));
  const every = await org.repositories(everyProject, viewer.restrictedTo());
  const others = every.filter((r) => !ownIds.has(r.id));
  return {
    repositories: own.map(({ id, name, defaultBranch }) => ({ id, name, defaultBranch })),
    otherRepositories: others.map(({ id, name, projectId }) => ({ id, name, projectId })),
  };
}

async function attachmentsOf(workItemId: string): Promise<WorkItemForIntake['attachments']> {
  const files = await getAttachments().ofOwner({ kind: WORK_ITEM_OWNER, id: workItemId });
  return files.map(({ id, filename, contentType, bytes, sha256 }) => ({
    id,
    filename,
    contentType,
    bytes,
    sha256,
  }));
}

export class WorkItemReaderService implements WorkItemReader {
  async detail(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
    options?: { includeCreationOperation: boolean },
  ) {
    const store = getWorkItemStore();
    const item = await store.findById(customerId, workItemId, viewer);
    if (item === null) return null;
    const epics =
      item.kind === 'initiative' ? await store.epicsOf(customerId, item.id, viewer) : null;
    const wire = await wireWorkItem(item, epics);
    const files = await attachmentsOf(item.id);
    return {
      ...wire,
      ...(options?.includeCreationOperation && {
        opId: await store.creationOperationId(customerId, workItemId),
      }),
      attachmentIds: files.map((file) => file.id),
    };
  }

  async get(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<WorkItemForIntake | null> {
    const item = await getWorkItemStore().findById(customerId, workItemId, viewer);
    if (item === null) return null;
    return {
      id: item.id,
      customerId: item.customerId,
      clientId: item.clientId,
      kind: item.kind,
      displayNumber: displayNumber(item.kind, item.number),
      title: item.title,
      status: item.status,
      updatedAt: item.updatedAt.toISOString(),
      sections: sectionsOf(item),
      doneWhen: doneWhenLines(item),
      settled: await settledOf(item, viewer),
      guidance: guidanceOf(item),
      ...(await repositoriesOf(item, viewer)),
      functionalAreas: item.functionalAreas.map((area) => ({ ...area })),
      reporter: item.reporter,
      attachments: await attachmentsOf(item.id),
    };
  }

  async list(
    customerId: string,
    filter: WorkItemListFilter,
    viewer: Viewer,
  ): Promise<WorkItemSummary[]> {
    const page = await getWorkItemStore().list(
      {
        customerId,
        ...(filter.createdSince !== undefined && { createdSince: filter.createdSince }),
        ...(filter.kinds !== undefined && { kinds: filter.kinds }),
        ...(filter.statuses !== undefined && { statuses: filter.statuses }),
        ...(filter.q !== undefined && { q: filter.q }),
        ...(filter.projectIds !== undefined && { projectIds: filter.projectIds }),
        ...(filter.withoutChangeRequests !== undefined && {
          withoutChangeRequests: filter.withoutChangeRequests,
        }),
        ...(filter.notIn !== undefined && { notIn: filter.notIn }),
        ...(filter.cursor !== undefined && { cursor: filter.cursor }),
        includeContext: false,
        limit: filter.limit,
      },
      viewer,
    );
    const products = await getOrgDirectory().products(customerId, viewer.restrictedTo());
    const projects = new Map(
      products.flatMap((product) =>
        product.projects.map((project) => [project.id, project.name] as const),
      ),
    );
    return page.rows
      .filter((row) => !row.context)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        displayNumber: displayNumber(row.kind, row.number),
        title: row.title,
        status: row.status,
        createdBy:
          row.createdBy.kind === 'system'
            ? { kind: 'system' as const, systemId: row.createdBy.systemId }
            : { kind: 'person' as const },
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        projects: row.projectIds.map((id) => ({ id, name: projects.get(id) ?? 'Unknown project' })),
      }));
  }

  async similar(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<SimilarWorkItem[]> {
    const item = await getWorkItemStore().findById(customerId, workItemId, viewer);
    if (item === null) return [];
    const suggestions = await similarWork(
      {
        clientId: item.clientId,
        customerId: item.customerId,
        id: item.id,
        kind: item.kind,
        title: item.title,
        description: item.description,
        projectIds: item.projectIds,
        functionalAreas: item.functionalAreas,
      },
      viewer,
    );
    return suggestions.map(({ workItem }) => ({
      id: workItem.id,
      displayNumber: workItem.displayNumber,
      title: workItem.title,
      status: workItem.status,
    }));
  }

  async workAround(
    customerId: string,
    workItemId: string,
    options: { openLimit: number },
    viewer: Viewer,
  ): Promise<WorkAroundItem> {
    const store = getWorkItemStore();
    const item = await store.findById(customerId, workItemId, viewer);
    if (item === null) return { comesAfter: [], comesBefore: [], openInProjects: [] };
    const after = await store.workItemOrder({ later: [workItemId] }, viewer);
    const before = await store.workItemOrder({ earlier: [workItemId] }, viewer);
    const afterIds = [...new Set(after.map((row) => row.afterWorkItemId))];
    const beforeIds = [...new Set(before.map((row) => row.workItemId))];
    const orderedIds = [...afterIds, ...beforeIds];
    const sources = new Map(
      (orderedIds.length === 0 ? [] : await store.listSources(customerId, viewer, orderedIds)).map(
        (source) => [source.id, source],
      ),
    );
    // What a work item it comes after asks, in its own words: the analyst builds on it.
    const withText = async (
      source: WorkItemListSource,
      viewer: Viewer,
    ): Promise<RelatedWorkItem> => {
      const full = await store.findById(customerId, source.id, viewer);
      return {
        ...relatedOf(source),
        ...(full !== null && { sections: sectionsOf(full), doneWhen: doneWhenLines(full) }),
      };
    };
    const comesAfter = await Promise.all(
      afterIds.flatMap((id) => {
        const source = sources.get(id);
        return source === undefined ? [] : [withText(source, viewer)];
      }),
    );
    const comesBefore = beforeIds.flatMap((id) => {
      const source = sources.get(id);
      return source === undefined ? [] : [relatedOf(source)];
    });
    const page =
      options.openLimit <= 0 || item.projectIds.length === 0
        ? { rows: [] }
        : await store.list(
            {
              customerId,
              statuses: ['todo', 'in_progress'],
              projectIds: item.projectIds,
              notIn: [workItemId, ...orderedIds],
              includeContext: false,
              limit: OPEN_SCAN,
            },
            viewer,
          );
    const openInProjects = page.rows
      .filter((row) => !row.context && row.id !== workItemId && !sources.has(row.id))
      .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, Math.max(0, options.openLimit))
      .map((row) => relatedOf(row));
    return { comesAfter, comesBefore, openInProjects };
  }
}

function relatedOf(source: WorkItemListSource): RelatedWorkItem {
  return {
    id: source.id,
    kind: source.kind,
    displayNumber: displayNumber(source.kind, source.number),
    title: source.title,
    status: source.status,
    sections: [],
    doneWhen: [],
    changeRequestIds: [...source.changeRequestIds],
  };
}
