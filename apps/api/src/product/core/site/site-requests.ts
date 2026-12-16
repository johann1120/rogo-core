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
import type { Attachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { RecordedAuthors } from '../../../work-tracking/core/ports/RecordedAuthors.port.js';
import type {
  RequestCursor,
  RequestReads,
  RequestRow,
  RequestScope,
} from '../../../work-tracking/core/ports/RequestReads.port.js';
import type { AreaSynchronizationService } from '../areas/AreaSynchronizationService.js';
import type { Idea } from '../domain/types.js';
import type { IAreaStore } from '../ports/AreaStore.port.js';
import type { IDescriptionStore } from '../ports/DescriptionStore.port.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IIdeaStore } from '../ports/IdeaStore.port.js';
import type { INoteStore } from '../ports/NoteStore.port.js';
import { visibleSiteAreas } from './site-areas.js';
import { siteProjectsAt } from './site-scope.js';

export interface SiteWorkPlace {
  customerId: string;
  productId: string;
  projectIds: readonly string[] | null;
  canAnswer?: (projectId: string) => Promise<boolean>;
}

export interface SiteRequestsDeps {
  requests: () => RequestReads;
  progress: () => RequestProgress;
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
  warn?: (message: string, fields: Record<string, unknown>) => void;
  now?: () => Date;
}

const DAY = 86_400_000;
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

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

type ReadScope = RequestScope & { canAnswer?: SiteWorkPlace['canAnswer'] };

type Areas = (workItemId: string) => string[];

type Unplaced = Omit<SiteRequest, 'status'>;

interface Draft {
  request: Unplaced;
  state: ProgressRequest['state'];
  changeRequestIds: readonly string[];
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
    return { customerId: place.customerId, projectIds, me, canAnswer: place.canAnswer };
  }

  private async areasOf(place: SiteWorkPlace): Promise<Areas> {
    const [links, areas] = await Promise.all([
      this.deps.links.ofProduct(place.customerId, place.productId),
      visibleSiteAreas(this.deps, place),
    ]);
    const visible = new Set(areas.map((area) => area.id));
    const byItem = new Map(links.map((link) => [link.workItemId, link.areaIds]));
    return (workItemId) => (byItem.get(workItemId) ?? []).filter((id) => visible.has(id));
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

  private async ideas(place: SiteWorkPlace, scope: RequestScope): Promise<Draft[]> {
    const ideas = await this.deps.ideas.list(place.customerId, { productId: place.productId });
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
  ): Promise<ProgressRequest[]> {
    const asking = await this.asking(scope.customerId, drafts);
    const { canAnswer } = scope;
    return Promise.all(
      drafts.map(async (draft) => {
        const request = progressOf(draft);
        if (asking.has(request.id)) {
          const projects = draft.request.projectIds.filter((id) => scope.projectIds.includes(id));
          const answers = canAnswer ? await Promise.all(projects.map((id) => canAnswer(id))) : [];
          request.question = answers.some(Boolean) ? 'you' : 'delivery';
        }
        return request;
      }),
    );
  }

  private async placed(scope: ReadScope, drafts: readonly Draft[]): Promise<SiteRequest[]> {
    const statuses = await this.deps
      .progress()
      .statusOf(scope.customerId, await this.progressRequests(scope, drafts));
    return drafts.flatMap((draft) => {
      const status = statuses.get(draft.request.id);
      return status ? [{ ...draft.request, status }] : [];
    });
  }

  async list(place: SiteWorkPlace, me: string): Promise<SiteRequestsReply> {
    const scope = await this.scope(place, me);
    const now = this.deps.now?.() ?? new Date();
    const since = new Date(now.getTime() - SITE_DONE_DAYS * DAY);
    const first = { completedAt: since.toISOString(), id: FIRST_ID };
    const [rows, areas, ideas, older] = await Promise.all([
      this.deps.requests().current(scope, since),
      this.areasOf(place),
      this.ideas(place, scope),
      this.deps.requests().completedBefore(scope, first, 1),
    ]);
    return {
      requests: await this.placed(scope, [...rows.map((row) => requestOf(row, areas)), ...ideas]),
      olderDone: older.length > 0 ? encodeCursor(first) : null,
    };
  }

  async olderDone(
    place: SiteWorkPlace,
    me: string,
    cursor: string,
    limit: number,
  ): Promise<SiteRequestsReply> {
    const scope = await this.scope(place, me);
    const [rows, areas] = await Promise.all([
      this.deps.requests().completedBefore(scope, decodeCursor(cursor), limit + 1),
      this.areasOf(place),
    ]);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const more = rows.length > limit && last?.completedAt;
    return {
      requests: await this.placed(
        scope,
        page.map((row) => requestOf(row, areas)),
      ),
      olderDone: more ? encodeCursor({ completedAt: more, id: last.id }) : null,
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

  private async ideaDetail(scope: RequestScope, idea: Idea): Promise<SiteRequestDetail | null> {
    const subject = { kind: 'idea' as const, id: idea.id };
    const [rows, notes, files] = await Promise.all([
      this.ideaRows([idea], scope),
      this.deps.notes.list(scope.customerId, subject),
      this.deps.attachments.ofOwner(subject),
    ]);
    const draft = rows.get(idea.id);
    if (!draft) return null;
    const [row] = await this.placed(scope, [draft]);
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

  async one(place: SiteWorkPlace, me: string, id: string): Promise<SiteRequestDetail | null> {
    const scope = await this.scope(place, me);
    const found = await this.deps.requests().one(scope, id);
    if (found) {
      const areas = await this.areasOf(place);
      const [row] = await this.placed(scope, [requestOf(found, areas)]);
      return row ? { ...row, notes: found.notes, files: found.files } : null;
    }
    const idea = await this.idea(scope, place.productId, id);
    return idea && this.ideaDetail(scope, idea);
  }

  async workflow(place: SiteWorkPlace, me: string, id: string): Promise<SiteWorkflow | null> {
    const scope = await this.scope(place, me);
    const found = await this.deps.requests().one(scope, id);
    if (found) {
      const [input] = await this.progressRequests(scope, [requestOf(found, () => [])]);
      return input ? this.deps.progress().workflowOf(scope.customerId, input) : null;
    }
    const idea = await this.idea(scope, place.productId, id);
    if (!idea) return null;
    const drafts = await this.ideaRows([idea], scope);
    const draft = drafts.get(idea.id);
    return draft ? this.deps.progress().workflowOf(scope.customerId, progressOf(draft)) : null;
  }

  async kindOf(place: SiteWorkPlace, me: string, id: string): Promise<'work_item' | 'idea' | null> {
    const scope = await this.scope(place, me);
    if ((await this.deps.requests().one(scope, id)) !== null) return 'work_item';
    return (await this.idea(scope, place.productId, id)) === null ? null : 'idea';
  }

  private async sees(
    scope: RequestScope,
    productId: string,
    owner: { kind: string; id: string },
  ): Promise<boolean> {
    if (owner.kind === 'work_item')
      return (await this.deps.requests().one(scope, owner.id)) !== null;
    if (owner.kind === 'idea') return (await this.idea(scope, productId, owner.id)) !== null;
    return false;
  }

  async file(place: SiteWorkPlace, me: string, id: string) {
    const scope = await this.scope(place, me);
    const owners = await this.deps.attachments.ownersOf(id);
    for (const owner of owners) {
      if (!(await this.sees(scope, place.productId, owner))) continue;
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
