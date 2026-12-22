import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Attachments } from '../ports/Attachments.port.js';
import type { RecordedAuthor, RecordedAuthors } from '../ports/RecordedAuthors.port.js';
import type {
  RequestCursor,
  RequestDetail,
  RequestReads,
  RequestRow,
  RequestScope,
} from '../ports/RequestReads.port.js';
import { WORK_ITEM_OWNER } from './attachments.js';
import { displayNumber } from './kinds.js';
import type { IWorkItemNoteStore } from './ports/WorkItemNoteStore.port.js';
import type { CompletedWorkItem, IWorkItemStore } from './ports/WorkItemStore.port.js';
import { SITE_WORK_KINDS, siteKindOf } from './site-kinds.js';
import type { CreatedBy } from './types.js';

interface Deps {
  store: () => Pick<
    IWorkItemStore,
    'listCurrent' | 'listCompletedBefore' | 'findCompleted' | 'linksOf'
  >;
  notes: () => IWorkItemNoteStore;
  attachments: () => Pick<Attachments, 'ofOwner'>;
  authors: () => RecordedAuthors;
}

type Author = (recorded: string | null) => RecordedAuthor;

export function recordedCreator(by: CreatedBy): string | null {
  return by.kind === 'system' ? `system:${by.systemId}` : by.sub;
}

type Changes = (workItemId: string) => string[];

function rowOf(
  { item, completedAt }: CompletedWorkItem,
  author: Author,
  changes: Changes,
): RequestRow | null {
  const kind = siteKindOf(item.kind);
  if (kind === null) return null;
  return {
    id: item.id,
    kind,
    number: displayNumber(item.kind, item.number),
    title: item.title,
    text: item.description,
    ...(item.kind === 'bug' && { expected: item.expected, severity: item.severity }),
    createdBy: author(recordedCreator(item.createdBy)),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    completedAt: completedAt?.toISOString() ?? null,
    state: item.status,
    projectIds: [...item.projectIds],
    changeRequestIds: changes(item.id),
  };
}

export class WorkItemRequestReads implements RequestReads {
  constructor(private readonly deps: Deps) {}

  private async changes(found: readonly CompletedWorkItem[], viewer: Viewer): Promise<Changes> {
    const links = await this.deps.store().linksOf(
      found.map(({ item }) => item.id),
      viewer,
    );
    const ordered = links.toSorted((a, b) => a.position - b.position);
    return (workItemId) =>
      ordered.filter((link) => link.workItemId === workItemId).map((link) => link.changeRequestId);
  }

  private async rows(found: readonly CompletedWorkItem[], me: string | null, viewer: Viewer) {
    const author = await this.deps.authors().resolve(
      found.map(({ item }) => recordedCreator(item.createdBy)),
      me,
    );
    const changes = await this.changes(found, viewer);
    return found.flatMap((entry) => rowOf(entry, author, changes) ?? []);
  }

  async current(scope: RequestScope, completedSince: Date, viewer: Viewer): Promise<RequestRow[]> {
    if (scope.projectIds.length === 0) return [];
    const found = await this.deps.store().listCurrent(
      scope.customerId,
      {
        projectIds: scope.projectIds,
        kinds: SITE_WORK_KINDS,
        completedSince,
      },
      viewer,
    );
    return this.rows(found, scope.me, viewer);
  }

  async completedBefore(
    scope: RequestScope,
    before: RequestCursor,
    limit: number,
    viewer: Viewer,
  ): Promise<RequestRow[]> {
    if (scope.projectIds.length === 0) return [];
    const found = await this.deps.store().listCompletedBefore(
      scope.customerId,
      {
        projectIds: scope.projectIds,
        kinds: SITE_WORK_KINDS,
        before: { completedAt: new Date(before.completedAt), id: before.id },
        limit,
      },
      viewer,
    );
    return this.rows(found, scope.me, viewer);
  }

  async one(scope: RequestScope, id: string, viewer: Viewer): Promise<RequestDetail | null> {
    const found = await this.deps.store().findCompleted(scope.customerId, id, viewer);
    if (!found?.item.projectIds.some((project) => scope.projectIds.includes(project))) return null;
    const [notes, files] = await Promise.all([
      this.deps.notes().ofWorkItem(scope.customerId, id),
      this.deps.attachments().ofOwner({ kind: WORK_ITEM_OWNER, id }),
    ]);
    const author = await this.deps
      .authors()
      .resolve(
        [recordedCreator(found.item.createdBy), ...notes.map((note) => note.createdBy)],
        scope.me,
      );
    const row = rowOf(found, author, await this.changes([found], viewer));
    if (row === null) return null;
    return {
      ...row,
      notes: notes.map((note) => ({
        id: note.id,
        text: note.body,
        createdBy: author(note.createdBy),
        createdAt: note.createdAt.toISOString(),
      })),
      files: files.map((file) => ({
        id: file.id,
        name: file.filename,
        contentType: file.contentType,
        bytes: file.bytes,
        createdAt: file.createdAt.toISOString(),
      })),
    };
  }
}
