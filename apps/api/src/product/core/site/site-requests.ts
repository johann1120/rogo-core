import {
  SITE_DONE_DAYS,
  type SiteAuthor,
  type SiteRequest,
  type SiteRequestDetail,
  type SiteRequests as SiteRequestsReply,
  type SiteWorkflow,
} from '@rogo/site-api';
import { z } from 'zod';
import type {
  ProgressRequest,
  RequestProgress,
} from '../../../dispatch/core/ports/RequestProgress.port.js';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Attachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { RecordedAuthors } from '../../../work-tracking/core/ports/RecordedAuthors.port.js';
import type {
  RequestCursor,
  RequestReads,
  RequestRow,
  RequestScope,
} from '../../../work-tracking/core/ports/RequestReads.port.js';
import type { WorkItemWaits } from '../../../work-tracking/core/ports/WorkItemWaits.port.js';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import type { Idea } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IDescriptionStore } from '../ports/DescriptionStore.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IIdeaStore } from '../ports/IdeaStore.port.js';
import type { INoteStore } from '../ports/NoteStore.port.js';
import type { ProductWorkPolicy, WorkMode } from '../ports/ProductWorkPolicy.port.js';
import type { RequestHolds } from '../ports/RequestHolds.port.js';
import { ProductRequests } from '../requests/ProductRequests.js';
import { visibleSiteAreas } from './site-areas.js';
import { componentKey } from './site-functional-areas.js';
import { siteProjectsAt } from './site-scope.js';

export interface SiteWorkPlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
  canAnswer?: (projectId: string) => Promise<boolean>;
  canControl?: () => Promise<boolean>;
}

export interface SiteRequestsDeps {
  requests: () => RequestReads;
  progress: () => RequestProgress;
  waits: WorkItemWaits;
  authors: () => RecordedAuthors;
  org: Pick<IOrgDirectory, 'products'>;
  areas: Pick<IAreaStore, 'ofProduct'>;
  synchronization: Pick<AreaSynchronizationService, 'choices'>;
  links: Pick<IFeatureLinkStore, 'ofProduct'>;
  ideas: Pick<IIdeaStore, 'list' | 'get' | 'creatorsOf'>;
  descriptions: Pick<IDescriptionStore, 'get'>;
  notes: Pick<INoteStore, 'list'>;
  attachments: Pick<Attachments, 'ofOwner' | 'ownersOf' | 'read'>;
  asking?: (customerId: string, requestIds: readonly string[]) => Promise<Set<string>>;
  owner?: OwnerFacts;
  warn?: (message: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
}

const DAY = 86_400_000;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

export interface SiteRequestGroup {
  id: string;
  number: string | null;
  title: string;
  projectIds: readonly string[];
  members: { id: string; state: ProgressRequest['state'] }[];
}

export class SiteCursorError extends Error {}

export function encodeCursor(cursor: RequestCursor): string {
  return Buffer.from(`${cursor.completedAt}|${cursor.id}`).toString('base64url');
}

export function decodeCursor(text: string): RequestCursor {
  const [completedAt, id, ...rest] = Buffer.from(text, 'base64url').toString('utf8').split('|');
  if (!completedAt || !id || rest.length > 0 || Number.isNaN(Date.parse(completedAt)))
    throw new SiteCursorError('cursor');
  if (!z.uuid().safeParse(id).success) throw new SiteCursorError('id');
  return { completedAt: new Date(completedAt).toISOString(), id };
}

type ReadScope = RequestScope & {
  productId?: string;
  canAnswer?: SiteWorkPlace['canAnswer'];
  canControl?: SiteWorkPlace['canControl'];
};

export interface OwnerFacts {
  holds: Pick<RequestHolds, 'ofRequests'>;
  policy: Pick<ProductWorkPolicy, 'of'>;
}

interface OwnerRead {
  held: Map<string, { by: string; at: string }>;
  start: WorkMode | undefined;
}

type Areas = (workItemId: string) => string[];

type Unplaced = Omit<SiteRequest, 'status' | 'components'>;

interface Draft {
  parts?: Draft[];
  request: Unplaced;
  state: ProgressRequest['state'];
  changeRequestIds: readonly string[];
}

function ownerOf(
  owner: OwnerRead,
  held: { by: string; at: string } | undefined,
): Pick<ProgressRequest, 'held' | 'start'> {
  return {
    ...(held !== undefined && { held }),
    ...(owner.start !== undefined && { start: owner.start }),
  };
}

function progressOf({ request, state, changeRequestIds }: Draft): ProgressRequest {
  return {
    id: request.id,
    kind: request.kind,
    state,
    title: request.title,
    changedAt: request.doneAt ?? request.updatedAt,
    changeRequestIds,
  };
}

function requestOf(row: RequestRow, areas: Areas): Draft {
  return {
    state: row.state,
    changeRequestIds: row.changeRequestIds,
    request: {
      id: row.id,
      number: row.number,
      kind: row.kind,
      title: row.title,
      text: row.text,
      ...(row.kind === 'bug' && { expected: row.expected, severity: row.severity }),
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      doneAt: row.completedAt,
      areaIds: areas(row.id),
      projectIds: row.projectIds,
    },
  };
}

export class SiteRequests {
  constructor(private readonly deps: SiteRequestsDeps) {}

  private async scope(place: SiteWorkPlace, me: string) {
    const projectIds = await siteProjectsAt(this.deps.org, place);
    return {
      customerId: place.customerId,
      productId: place.productId,
      projectIds,
      me,
      canAnswer: place.canAnswer,
      canControl: place.canControl,
    };
  }

  private async index(place: SiteWorkPlace, viewer: Viewer) {
    const [membership, areas] = await Promise.all([
      new ProductRequests(this.deps.links).membership(place.customerId, place.productId, viewer),
      visibleSiteAreas(this.deps, place),
    ]);
    const visible = new Set(areas.map((area) => area.id));
    const byItem = new Map(membership.links.map((link) => [link.workItemId, link.areaIds]));
    const areasOf: Areas = (id) => (byItem.get(id) ?? []).filter((area) => visible.has(area));
    return { ...membership, areasOf };
  }

  async memberIds(place: SiteWorkPlace, id: string, viewer: Viewer) {
    const index = await new ProductRequests(this.deps.links).membership(
      place.customerId,
      place.productId,
      viewer,
    );
    const links = index.members(id);
    return links.length > 0 ? links.map((row) => row.workItemId) : [id];
  }

  private singleDraft(
    index: Awaited<ReturnType<SiteRequests['index']>>,
    id: string,
    row?: RequestRow,
  ) {
    if (!row) return [];
    const draft = requestOf(row, index.areasOf);
    const links = index.members(id);
    if (links.length > 0)
      draft.request.version = ProductRequests.version(links, new Map([[id, row.updatedAt]]));
    return [draft];
  }

  private async grouped(
    scope: ReadScope,
    index: Awaited<ReturnType<SiteRequests['index']>>,
    rows: RequestRow[],
    viewer: Viewer,
  ) {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ids = new Set(rows.map((row) => index.root(row.id)));
    const drafts: Draft[] = [];
    for (const id of ids) {
      const links = index.members(id);
      const root = links[0];
      if (!root || (links.length === 1 && !root.requestTitle)) {
        drafts.push(...this.singleDraft(index, id, byId.get(id)));
        continue;
      }
      if (root.workItemId !== id) continue;
      const members = await Promise.all(
        links.map((link) =>
          Promise.resolve(
            byId.get(link.workItemId) ?? this.deps.requests().one(scope, link.workItemId, viewer),
          ),
        ),
      );
      const first = members[0];
      if (!first || members.some((member) => !member)) continue;
      const parts = members.flatMap((member) => (member ? [requestOf(member, index.areasOf)] : []));
      const dates = parts.map((part) => part.request.doneAt);
      const doneAt = dates.every((date) => date !== null)
        ? (dates.toSorted((a, b) => a.localeCompare(b)).at(-1) ?? null)
        : null;
      const draft = requestOf(first, index.areasOf);
      draft.request = {
        ...draft.request,
        version: ProductRequests.version(
          links,
          new Map(parts.map((part) => [part.request.id, part.request.updatedAt])),
        ),
        title: root.requestTitle ?? first.title,
        text: root.requestText ?? first.text,
        projectIds: links.map((link) => link.projectId),
        doneAt,
        updatedAt:
          parts
            .map((part) => part.request.updatedAt)
            .toSorted((a, b) => a.localeCompare(b))
            .at(-1) ?? first.updatedAt,
      };
      if (parts.length > 1) draft.parts = parts;
      drafts.push(draft);
    }
    return drafts;
  }

  private async older(
    scope: ReadScope,
    index: Awaited<ReturnType<SiteRequests['index']>>,
    cursor: RequestCursor,
    limit: number,
    viewer: Viewer,
  ) {
    const multi = index.links.filter((link) => link.requestId !== link.workItemId);
    const rows = await this.deps
      .requests()
      .completedBefore(scope, cursor, limit + multi.length * 2, viewer);
    const known = new Set(rows.map((row) => row.id));
    for (const id of new Set(multi.map((link) => link.requestId))) {
      if (!known.has(id)) {
        const row = await this.deps.requests().one(scope, id, viewer);
        if (row) rows.push(row);
      }
    }
    const grouped = await this.grouped(scope, index, rows, viewer);
    return grouped
      .filter(
        ({ request }) =>
          request.doneAt !== null &&
          (request.doneAt < cursor.completedAt ||
            (request.doneAt === cursor.completedAt && request.id < cursor.id)),
      )
      .toSorted(
        (a, b) =>
          (b.request.doneAt ?? '').localeCompare(a.request.doneAt ?? '') ||
          b.request.id.localeCompare(a.request.id),
      );
  }

  private async ideaRows(ideas: readonly Idea[], scope: RequestScope): Promise<Map<string, Draft>> {
    const creators = await this.deps.ideas.creatorsOf(
      scope.customerId,
      ideas.map((idea) => idea.id),
    );
    const author = await this.deps.authors().resolve(
      ideas.map((idea) => creators.get(idea.id) ?? null),
      scope.me,
    );
    const rows = await Promise.all(
      ideas.map(async (idea): Promise<[string, Draft]> => {
        const description = await this.deps.descriptions.get(scope.customerId, {
          kind: 'idea',
          id: idea.id,
        });
        return [
          idea.id,
          {
            state: null,
            changeRequestIds: [],
            request: {
              id: idea.id,
              number: null,
              kind: 'idea',
              title: idea.title,
              text: description?.body ?? '',
              createdBy: author(creators.get(idea.id) ?? null),
              createdAt: idea.createdAt,
              updatedAt: idea.updatedAt,
              doneAt: null,
              areaIds: [],
              projectIds: [idea.projectId],
            },
          },
        ];
      }),
    );
    return new Map(rows);
  }

  private async ideas(place: SiteWorkPlace, scope: RequestScope, viewer: Viewer): Promise<Draft[]> {
    const ideas = await this.deps.ideas.list(place.customerId, viewer, {
      productId: place.productId,
    });
    const mine = ideas.filter((idea) => scope.projectIds.includes(idea.projectId));
    const rows = await this.ideaRows(mine, scope);
    return [...rows.values()];
  }

  private async asking(customerId: string, drafts: readonly Draft[]): Promise<Set<string>> {
    const open = drafts
      .filter(({ state }) => state === 'todo' || state === 'in_progress')
      .map((draft) => draft.request.id);
    if (!this.deps.asking || open.length === 0) return new Set();
    return this.deps.asking(customerId, open).then(
      (found) => found,
      (error: unknown) => {
        this.deps.warn?.('site_requests.questions_unavailable', { err: error, customerId });
        return new Set<string>();
      },
    );
  }

  private async progressRequests(
    scope: ReadScope,
    drafts: readonly Draft[],
    viewer: Viewer,
  ): Promise<ProgressRequest[]> {
    const members = drafts.flatMap((draft) => draft.parts ?? [draft]);
    const [canClose, owner, asking, waits] = await Promise.all([
      scope.canControl?.() ?? false,
      this.ownerRead(scope, drafts),
      this.asking(scope.customerId, members),
      this.deps.waits.of(
        scope.customerId,
        members
          .filter((member) => member.request.kind !== 'idea')
          .map((member) => member.request.id),
        viewer,
      ),
    ]);
    const { canAnswer } = scope;
    const part = async (draft: Draft, heldOf: { by: string; at: string } | undefined) => {
      const request = progressOf(draft);
      if (asking.has(request.id)) {
        const projects = draft.request.projectIds.filter((id) => scope.projectIds.includes(id));
        const answers = canAnswer ? await Promise.all(projects.map((id) => canAnswer(id))) : [];
        request.question = answers.some(Boolean) ? 'you' : 'delivery';
      }
      return { ...request, ...ownerOf(owner, heldOf), waits: waits.get(request.id) ?? [] };
    };
    return Promise.all(
      drafts.map(async (draft) => {
        const heldOf = owner.held.get(draft.request.id);
        return draft.parts
          ? {
              ...progressOf(draft),
              ...ownerOf(owner, heldOf),
              canClose,
              parts: await Promise.all(draft.parts.map((member) => part(member, heldOf))),
            }
          : { ...(await part(draft, heldOf)), canClose };
      }),
    );
  }

  private async ownerRead(scope: ReadScope, drafts: readonly Draft[]): Promise<OwnerRead> {
    const none: OwnerRead = { held: new Map(), start: undefined };
    const { owner } = this.deps;
    if (owner === undefined || scope.productId === undefined) return none;
    const open = drafts
      .filter((draft) => draft.request.kind !== 'idea' && draft.state !== 'done')
      .map((draft) => draft.request.id);
    if (open.length === 0) return none;
    try {
      const [holds, policy] = await Promise.all([
        owner.holds.ofRequests(scope.customerId, open),
        owner.policy.of(scope.customerId, scope.productId),
      ]);
      const names = await this.deps.authors().resolve(
        holds.map((hold) => hold.heldBy),
        null,
      );
      return {
        held: new Map(
          holds.map((hold) => [
            hold.requestId,
            { by: names(hold.heldBy).name, at: hold.heldAt.toISOString() },
          ]),
        ),
        start: policy.start,
      };
    } catch (error) {
      this.deps.warn?.('site_requests.owner_unavailable', {
        err: error,
        customerId: scope.customerId,
      });
      return none;
    }
  }

  private async placed(
    scope: ReadScope,
    drafts: readonly Draft[],
    viewer: Viewer,
  ): Promise<SiteRequest[]> {
    const requests = await this.progressRequests(scope, drafts, viewer);
    const progress = this.deps.progress();
    const [statuses, areas] = await Promise.all([
      progress.statusOf(scope.customerId, requests, viewer),
      progress.functionalAreasOf(scope.customerId, requests, viewer),
    ]);
    const visible = new Set(scope.projectIds);
    return drafts.flatMap((draft) => {
      const status = statuses.get(draft.request.id);
      const components = (areas.get(draft.request.id) ?? [])
        .filter((area) => visible.has(area.projectId))
        .map((area) => ({
          projectId: area.projectId,
          key: componentKey(area.repositoryId, area.id),
        }));
      return status ? [{ ...draft.request, components, status }] : [];
    });
  }

  async list(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<SiteRequestsReply> {
    const scope = await this.scope(place, me);
    const now = this.deps.now?.() ?? new Date();
    const since = new Date(now.getTime() - SITE_DONE_DAYS * DAY);
    const first = { completedAt: since.toISOString(), id: FIRST_ID };
    const [rows, index, ideas] = await Promise.all([
      this.deps.requests().current(scope, since, viewer),
      this.index(place, viewer),
      this.ideas(place, scope, viewer),
    ]);
    const [current, older] = await Promise.all([
      this.grouped(scope, index, rows, viewer),
      this.older(scope, index, first, 1, viewer),
    ]);
    return {
      requests: await this.placed(scope, [...current, ...ideas], viewer),
      olderDone: older.length > 0 ? encodeCursor(first) : null,
    };
  }

  private async visible(
    place: SiteWorkPlace,
    me: string,
    since: Date,
    viewer: Viewer,
  ): Promise<Draft[]> {
    const scope = await this.scope(place, me);
    const [rows, index] = await Promise.all([
      this.deps.requests().current(scope, since, viewer),
      this.index(place, viewer),
    ]);
    return this.grouped(scope, index, rows, viewer);
  }

  async groups(place: SiteWorkPlace, me: string, viewer: Viewer): Promise<SiteRequestGroup[]> {
    const now = this.deps.now?.() ?? new Date();
    const drafts = await this.visible(
      place,
      me,
      new Date(now.getTime() - SITE_DONE_DAYS * DAY),
      viewer,
    );
    return drafts.map((draft) => ({
      id: draft.request.id,
      number: draft.request.number,
      title: draft.request.title,
      projectIds: draft.request.projectIds,
      members: (draft.parts ?? [draft]).map((part) => ({
        id: part.request.id,
        state: part.state,
      })),
    }));
  }

  async landedBy(
    place: SiteWorkPlace,
    me: string,
    changeRequestIds: readonly string[],
    since: Date,
    viewer: Viewer,
  ): Promise<Map<string, { number: string | null; title: string; requestedBy: string }>> {
    const wanted = new Set(changeRequestIds);
    const found = new Map<string, { number: string | null; title: string; requestedBy: string }>();
    if (wanted.size === 0) return found;
    for (const draft of await this.visible(place, me, since, viewer)) {
      const request = {
        number: draft.request.number,
        title: draft.request.title,
        requestedBy: draft.request.createdBy.name,
      };
      for (const member of draft.parts ?? [draft])
        for (const id of member.changeRequestIds) if (wanted.has(id)) found.set(id, request);
    }
    return found;
  }

  async olderDone(
    place: SiteWorkPlace,
    me: string,
    cursor: string,
    limit: number,
    viewer: Viewer,
  ): Promise<SiteRequestsReply> {
    const scope = await this.scope(place, me);
    const rows = await this.older(
      scope,
      await this.index(place, viewer),
      decodeCursor(cursor),
      limit + 1,
      viewer,
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1)?.request;
    return {
      requests: await this.placed(scope, page, viewer),
      olderDone:
        rows.length > limit && last?.doneAt
          ? encodeCursor({ completedAt: last.doneAt, id: last.id })
          : null,
    };
  }

  private async idea(scope: RequestScope, productId: string, id: string) {
    const idea = await this.deps.ideas.get(scope.customerId, id);
    const shown =
      idea !== null &&
      idea.productId === productId &&
      scope.projectIds.includes(idea.projectId) &&
      idea.convertedToFeatureId === null &&
      idea.convertedToAreaId === null;
    return shown ? idea : null;
  }

  private async ideaDetail(
    scope: RequestScope,
    idea: Idea,
    viewer: Viewer,
  ): Promise<SiteRequestDetail | null> {
    const subject = { kind: 'idea' as const, id: idea.id };
    const [rows, notes, files] = await Promise.all([
      this.ideaRows([idea], scope),
      this.deps.notes.list(scope.customerId, subject),
      this.deps.attachments.ofOwner(subject),
    ]);
    const draft = rows.get(idea.id);
    if (!draft) return null;
    const [row] = await this.placed(scope, [draft], viewer);
    if (!row) return null;
    const author = await this.deps.authors().resolve(
      notes.map((note) => note.by),
      scope.me,
    );
    return {
      ...row,
      notes: notes.map((note) => ({
        id: note.id,
        text: note.body,
        createdBy: author(note.by) satisfies SiteAuthor,
        createdAt: note.createdAt,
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

  async one(
    place: SiteWorkPlace,
    me: string,
    id: string,
    viewer: Viewer,
  ): Promise<SiteRequestDetail | null> {
    const scope = await this.scope(place, me);
    const index = await this.index(place, viewer);
    const found = await this.deps.requests().one(scope, index.root(id), viewer);
    if (found) {
      const [row] = await this.placed(
        scope,
        await this.grouped(scope, index, [found], viewer),
        viewer,
      );
      return row ? { ...row, notes: found.notes, files: found.files } : null;
    }
    const idea = await this.idea(scope, place.productId, id);
    return idea && this.ideaDetail(scope, idea, viewer);
  }

  async workflow(
    place: SiteWorkPlace,
    me: string,
    id: string,
    viewer: Viewer,
  ): Promise<SiteWorkflow | null> {
    const scope = await this.scope(place, me);
    const index = await this.index(place, viewer);
    const found = await this.deps.requests().one(scope, index.root(id), viewer);
    if (found) {
      const [input] = await this.progressRequests(
        scope,
        await this.grouped(scope, index, [found], viewer),
        viewer,
      );
      return input ? this.deps.progress().workflowOf(scope.customerId, input, viewer) : null;
    }
    const idea = await this.idea(scope, place.productId, id);
    if (!idea) return null;
    const drafts = await this.ideaRows([idea], scope);
    const draft = drafts.get(idea.id);
    return draft
      ? this.deps.progress().workflowOf(scope.customerId, progressOf(draft), viewer)
      : null;
  }

  async kindOf(
    place: SiteWorkPlace,
    me: string,
    id: string,
    viewer: Viewer,
  ): Promise<'work_item' | 'idea' | null> {
    const scope = await this.scope(place, me);
    if ((await this.deps.requests().one(scope, id, viewer)) !== null) return 'work_item';
    return (await this.idea(scope, place.productId, id)) === null ? null : 'idea';
  }

  private async sees(
    scope: RequestScope,
    productId: string,
    owner: { kind: string; id: string },
    viewer: Viewer,
  ): Promise<boolean> {
    if (owner.kind === 'work_item')
      return (await this.deps.requests().one(scope, owner.id, viewer)) !== null;
    if (owner.kind === 'idea') return (await this.idea(scope, productId, owner.id)) !== null;
    return false;
  }

  async file(place: SiteWorkPlace, me: string, id: string, viewer: Viewer) {
    const scope = await this.scope(place, me);
    const owners = await this.deps.attachments.ownersOf(id);
    for (const owner of owners) {
      if (!(await this.sees(scope, place.productId, owner, viewer))) continue;
      const read = await this.deps.attachments.read(id);
      return read?.file.customerId === place.customerId ? read : null;
    }
    return null;
  }
}

let implementation: SiteRequests | undefined;

export function registerSiteRequests(service: SiteRequests): void {
  implementation = service;
}

export function getSiteRequests(): SiteRequests {
  if (!implementation) throw new Error('SiteRequests not wired');
  return implementation;
}

export function resetSiteRequests(): void {
  implementation = undefined;
}
