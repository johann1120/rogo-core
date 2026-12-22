import { workItemInputSchema } from '@rogo/api-schemas';
import type {
  SiteArea,
  SiteCreateAreaBody,
  SiteCreateRequestBody,
  SiteEditRequestBody,
  SiteFile,
  SiteNote,
  SiteReason,
  SiteRequestDetail,
} from '@rogo/site-api';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Attachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { FunctionalAreaSuggestions } from '../../../work-tracking/core/ports/FunctionalAreaSuggestions.port.js';
import type { RecordedAuthors } from '../../../work-tracking/core/ports/RecordedAuthors.port.js';
import type {
  RequestUpload,
  RequestWrites,
} from '../../../work-tracking/core/ports/RequestWrites.port.js';
import type { AreaService } from '../areas/AreaService.js';
import type { Idea, Note } from '../domain/types.js';
import type { IFeatureLinkStore } from '../ports/FeatureLinkStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductRequests } from '../requests/ProductRequests.js';
import type { SubjectAttachmentService } from '../subject-files/SubjectAttachmentService.js';
import type { ProductWorkService } from '../work/ProductWorkService.js';
import { chooseProjects, type ProjectChoice } from './site-project-choice.js';
import type { SiteRequests, SiteWorkPlace } from './site-requests.js';
import { type SiteScopePlace, siteProjectsAt } from './site-scope.js';

export interface SiteWriter {
  actor: PersonActor;
  personId: string;
  siteId: string;
}

export class SiteWriteRefused extends Error {
  constructor(
    readonly code: 'NOT_FOUND' | 'INVALID',
    readonly reason?: SiteReason,
    options?: { cause?: unknown },
  ) {
    super(reason ?? code, options);
    this.name = 'SiteWriteRefused';
  }
}

interface IdeaCapture {
  customerId: string;
  opId: string;
  by: string;
  projectId: string;
  title: string;
  body: string;
  fileIds: string[];
}

interface NoteCapture {
  customerId: string;
  opId: string;
  by: string;
  subject: { kind: 'idea'; id: string };
  body: string;
  fileIds: string[];
}

export interface SiteWritesDeps {
  links: Pick<IFeatureLinkStore, 'editRequest'>;
  org: () => Pick<IOrgDirectory, 'products' | 'placeOf' | 'repositories'>;
  suggest: FunctionalAreaSuggestions;
  receipts: IProductReceipts;
  requests: () => Pick<SiteRequests, 'one' | 'memberIds'>;
  work: () => Pick<ProductWorkService, 'create'>;
  captureIdea: (input: IdeaCapture, viewer: Viewer) => Promise<Idea>;
  captureNote: (input: NoteCapture, viewer: Viewer) => Promise<Note>;
  removeNote: (
    input: Omit<NoteCapture, 'body' | 'fileIds'> & { noteId: string },
    viewer: Viewer,
  ) => Promise<{ text: string } | 'gone' | null>;
  requestWrites: () => RequestWrites;
  areas: () => Pick<AreaService, 'create' | 'rename' | 'reparent' | 'archive'>;
  siteAreas: (place: SiteWorkPlace) => Promise<SiteArea[]>;
  attachments: () => Pick<Attachments, 'upload' | 'ofOwner'>;
  subjectFiles: () => Pick<SubjectAttachmentService, 'add' | 'remove'>;
  authors: () => RecordedAuthors;
}

const notFound = () => new SiteWriteRefused('NOT_FOUND');

export interface SiteProjectDraft {
  kind: 'request' | 'bug';
  title: string;
  description: string;
}

export type SiteFileTarget = { kind: 'request'; id: string } | { kind: 'area'; id: string };

export function siteOpId(by: SiteWriter, opId: string): string {
  return `s:${by.siteId}:${by.personId}:${opId}`;
}

export class SiteWrites {
  constructor(private readonly deps: SiteWritesDeps) {}

  private async scope(place: SiteWorkPlace, by: SiteWriter) {
    return {
      customerId: place.customerId,
      projectIds: await siteProjectsAt(this.deps.org(), place),
      me: by.personId,
    };
  }

  private async detail(place: SiteWorkPlace, by: SiteWriter, id: string, viewer: Viewer) {
    const found = await this.deps.requests().one(place, by.personId, id, viewer);
    if (!found) throw notFound();
    return found;
  }

  async chooseProjects(
    place: SiteScopePlace,
    draft: SiteProjectDraft,
    viewer: Viewer,
  ): Promise<ProjectChoice[]> {
    const org = this.deps.org();
    const customer = await org.placeOf('customer', place.customerId);
    if (!customer?.clientId) throw notFound();
    return chooseProjects(
      org,
      this.deps.suggest,
      {
        clientId: customer.clientId,
        customerId: place.customerId,
        projectIds: await siteProjectsAt(org, place),
        kind: draft.kind,
        title: draft.title,
        description: draft.description,
        functionalAreas: [],
      },
      viewer,
    );
  }

  private async projectsFor(
    place: SiteWorkPlace,
    by: SiteWriter,
    body: SiteCreateRequestBody,
    viewer: Viewer,
  ): Promise<ProjectChoice[]> {
    const { projectIds, customerId } = await this.scope(place, by);
    if (body.projectId !== undefined) {
      if (!projectIds.includes(body.projectId)) throw notFound();
      return [{ projectId: body.projectId, functionalAreas: [] }];
    }
    const opId = siteOpId(by, body.opId) + ':selection';
    const prior = await this.deps.receipts.get(customerId, opId);
    const choices =
      prior?.answer ??
      (await this.chooseProjects(
        place,
        {
          kind: body.kind === 'bug' ? 'bug' : 'request',
          title: body.title,
          description: body.text,
        },
        viewer,
      ));
    if (!Array.isArray(choices) || choices.length === 0) throw new SiteWriteRefused('INVALID');
    const saved = (await this.deps.receipts.remember(
      {
        customerId,
        opId,
        by: by.actor.sub,
        context: { productId: place.productId, body },
      },
      choices,
    )) as ProjectChoice[];
    if (saved.some((part) => !projectIds.includes(part.projectId))) throw notFound();
    return saved;
  }

  private async areasAt(place: SiteWorkPlace, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const areas = await this.deps.siteAreas(place);
    const visible = new Set(areas.map((area) => area.id));
    if (ids.some((id) => !visible.has(id))) throw notFound();
  }

  async editRequest(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    body: SiteEditRequestBody,
    viewer: Viewer,
  ) {
    const found = await this.detail(place, by, id, viewer);
    if (found.id !== id || !found.version) throw notFound();
    await this.areasAt(place, body.areaIds);
    const scope = await this.scope(place, by);
    const writes = this.deps.requestWrites();
    const ids = await ProductRequests.edit(
      this.deps.links,
      writes,
      {
        ...body,
        customerId: place.customerId,
        productId: place.productId,
        requestId: id,
        opId: siteOpId(by, body.opId),
        by: by.actor.sub,
        areaIds: [...new Set(body.areaIds)].toSorted((a, b) => a.localeCompare(b)),
      },
      scope.projectIds,
    );
    await writes.edited(place.customerId, ids);
    return this.detail(place, by, id, viewer);
  }

  async createRequest(
    place: SiteWorkPlace,
    by: SiteWriter,
    body: SiteCreateRequestBody,
    viewer: Viewer,
  ): Promise<SiteRequestDetail> {
    await this.areasAt(place, body.areaIds);
    const opId = siteOpId(by, body.opId);
    const { customerId, productId } = place;
    const customer = await this.deps.org().placeOf('customer', customerId);
    if (!customer?.clientId) throw notFound();
    const choices = await this.projectsFor(place, by, body, viewer);
    const first = choices[0];
    if (!first) throw notFound();
    const { projectId } = first;
    if (body.kind === 'idea') {
      const idea = await this.deps.captureIdea(
        {
          customerId,
          opId,
          by: by.actor.sub,
          projectId,
          title: body.title,
          body: body.text,
          fileIds: [],
        },
        viewer,
      );
      return this.detail(place, by, idea.id, viewer);
    }

    const draft = workItemInputSchema.safeParse({
      kind: body.kind,
      status: 'todo',
      customerId,
      clientId: customer.clientId,
      projectIds: [projectId],
      title: body.title,
      description: body.text,
      functionalAreas: first.functionalAreas,
      ...(body.kind === 'bug' && {
        severity: body.severity ?? 'medium',
        expected: body.expected ?? 'Not said.',
      }),
    });
    if (!draft.success) throw new SiteWriteRefused('INVALID');
    const item = await this.deps.work().create(
      {
        customerId,
        opId,
        productId,
        projectId,
        areaIds: [...body.areaIds],
        keepAttachmentIds: [],
        by: { kind: 'person', sub: by.actor.sub },
        draft: draft.data,
        ...(choices.length > 1 && {
          parts: choices.map((choice) => ({
            ...choice,
            title: body.title,
            text: '',
            after: [],
          })),
        }),
      },
      viewer,
    );
    return this.detail(place, by, item.id, viewer);
  }

  async addNote(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    input: { opId: string; text: string },
    viewer: Viewer,
  ): Promise<SiteNote> {
    const found = await this.detail(place, by, id, viewer);
    const opId = siteOpId(by, input.opId);
    if (found.kind !== 'idea') {
      const note = await this.deps
        .requestWrites()
        .addNote(
          await this.scope(place, by),
          found.id,
          by.actor,
          { opId, text: input.text },
          viewer,
        );
      if (!note) throw notFound();
      return note;
    }
    const note = await this.deps.captureNote(
      {
        customerId: place.customerId,
        opId,
        by: by.actor.sub,
        subject: { kind: 'idea', id },
        body: input.text,
        fileIds: [],
      },
      viewer,
    );
    const author = await this.deps.authors().resolve([note.by], by.personId);
    return { id: note.id, text: note.body, createdBy: author(note.by), createdAt: note.createdAt };
  }

  async addFile(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    upload: RequestUpload,
    viewer: Viewer,
  ): Promise<SiteFile> {
    const found = await this.detail(place, by, id, viewer);
    if (found.kind !== 'idea') {
      const file = await this.deps
        .requestWrites()
        .addFile(await this.scope(place, by), found.id, by.actor, upload, viewer);
      if (!file) throw notFound();
      return file;
    }
    const subject = { kind: 'idea' as const, id };
    const digest = sha256(upload.content);
    const held = await this.deps.attachments().ofOwner(subject);
    const same = held.find((file) => file.sha256 === digest && file.filename === upload.filename);
    const file =
      same ??
      (await this.deps.attachments().upload(by.actor, { customerId: place.customerId, ...upload }));
    if (!same)
      await this.deps.subjectFiles().add(
        {
          customerId: place.customerId,
          by: by.actor.sub,
          opId: siteOpId(by, `file-${digest.slice(0, 40)}`),
          subject,
          fileId: file.id,
        },
        viewer,
      );
    return {
      id: file.id,
      name: file.filename,
      contentType: file.contentType,
      bytes: file.bytes,
      createdAt: file.createdAt.toISOString(),
    };
  }

  async putAfter(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    afterId: string,
    viewer: Viewer,
  ): Promise<void> {
    const scope = await this.scope(place, by);
    const [later, earlier] = await Promise.all(
      [id, afterId].map(async (key) => {
        const request = await this.detail(place, by, key, viewer);
        return this.deps.requests().memberIds(place, request.id, viewer);
      }),
    );
    if (!later || !earlier) throw notFound();
    if (later.some((key) => earlier.includes(key)))
      throw new SiteWriteRefused('INVALID', 'order_loop');
    for (const member of later)
      for (const predecessor of earlier)
        if (
          !(await this.deps.requestWrites().putAfter(scope, member, predecessor, by.actor, viewer))
        )
          throw notFound();
  }

  private async ownerOf(
    place: SiteWorkPlace,
    by: SiteWriter,
    to: SiteFileTarget,
    viewer: Viewer,
  ): Promise<{ kind: 'work_item' | 'idea' | 'area'; id: string; label: string }> {
    if (to.kind === 'area') {
      const area = await this.area(place, to.id);
      return { kind: 'area', id: area.id, label: area.name };
    }
    const found = await this.detail(place, by, to.id, viewer);
    return { kind: found.kind === 'idea' ? 'idea' : 'work_item', id: found.id, label: found.title };
  }

  async attachFile(
    place: SiteWorkPlace,
    by: SiteWriter,
    to: SiteFileTarget,
    fileId: string,
    opId: string,
    viewer: Viewer,
  ): Promise<{ added: boolean }> {
    const owner = await this.ownerOf(place, by, to, viewer);
    const held = await this.deps.attachments().ofOwner({ kind: owner.kind, id: owner.id });
    if (held.some((file) => file.id === fileId)) return { added: false };
    if (owner.kind === 'work_item') {
      if (
        !(await this.deps
          .requestWrites()
          .linkFile(await this.scope(place, by), owner.id, fileId, viewer))
      )
        throw notFound();
      return { added: true };
    }
    await this.deps.subjectFiles().add(
      {
        ...this.write(place, by, opId),
        subject: { kind: owner.kind, id: owner.id },
        fileId,
      },
      viewer,
    );
    return { added: true };
  }

  async detachFile(
    place: SiteWorkPlace,
    by: SiteWriter,
    to: SiteFileTarget,
    fileId: string,
    opId: string,
    viewer: Viewer,
  ): Promise<void> {
    const owner = await this.ownerOf(place, by, to, viewer);
    if (owner.kind === 'work_item') {
      if (
        !(await this.deps
          .requestWrites()
          .unlinkFile(await this.scope(place, by), owner.id, fileId, viewer))
      )
        throw notFound();
      return;
    }
    const held = await this.deps.attachments().ofOwner({ kind: owner.kind, id: owner.id });
    if (!held.some((file) => file.id === fileId)) return;
    await this.deps.subjectFiles().remove(
      {
        ...this.write(place, by, opId),
        subject: { kind: owner.kind, id: owner.id },
        fileId,
      },
      viewer,
    );
  }

  async removeNote(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    noteId: string,
    opId: string,
    viewer: Viewer,
  ): Promise<{ text: string } | null> {
    const found = await this.detail(place, by, id, viewer);
    const removed =
      found.kind === 'idea'
        ? await this.deps.removeNote(
            {
              customerId: place.customerId,
              opId: siteOpId(by, opId),
              by: by.actor.sub,
              subject: { kind: 'idea', id: found.id },
              noteId,
            },
            viewer,
          )
        : await this.deps
            .requestWrites()
            .removeNote(await this.scope(place, by), found.id, by.actor, noteId, viewer);
    if (removed === null) throw notFound();
    return removed === 'gone' ? null : removed;
  }

  async targetLabel(
    place: SiteWorkPlace,
    by: SiteWriter,
    to: SiteFileTarget,
    viewer: Viewer,
  ): Promise<string> {
    const owner = await this.ownerOf(place, by, to, viewer);
    return owner.kind === 'area' ? `the area ${owner.label}` : `the request ${owner.label}`;
  }

  private async area(place: SiteWorkPlace, id: string): Promise<SiteArea> {
    const areas = await this.deps.siteAreas(place);
    const found = areas.find((area) => area.id === id);
    if (!found) throw notFound();
    return found;
  }

  private write(place: SiteWorkPlace, by: SiteWriter, opId: string) {
    return { customerId: place.customerId, opId: siteOpId(by, opId), by: by.actor.sub };
  }

  async createArea(
    place: SiteWorkPlace,
    by: SiteWriter,
    input: SiteCreateAreaBody,
  ): Promise<SiteArea> {
    if (input.parentId !== null) await this.area(place, input.parentId);
    const area = await this.deps.areas().create({
      ...this.write(place, by, input.opId),
      productId: place.productId,
      title: input.name,
      parentId: input.parentId,
      ...(input.parentVersion !== undefined && { parentVersion: input.parentVersion }),
    });
    return this.area({ ...place, projectIds: null }, area.id);
  }

  async renameArea(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    input: { opId: string; version: number; name: string },
  ): Promise<SiteArea> {
    await this.area(place, id);
    await this.deps.areas().rename({
      ...this.write(place, by, input.opId),
      id,
      baseVersion: input.version,
      title: input.name,
    });
    return this.area(place, id);
  }

  async moveArea(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    input: { opId: string; version: number; parentId: string | null },
  ): Promise<SiteArea> {
    await this.area(place, id);
    if (input.parentId !== null) await this.area(place, input.parentId);
    await this.deps.areas().reparent({
      ...this.write(place, by, input.opId),
      id,
      baseVersion: input.version,
      parentId: input.parentId,
    });
    return this.area({ ...place, projectIds: null }, id);
  }

  async archiveArea(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    input: { opId: string; version: number; archived: boolean },
  ): Promise<SiteArea> {
    await this.area(place, id);
    await this.deps.areas().archive({
      ...this.write(place, by, input.opId),
      id,
      baseVersion: input.version,
      archived: input.archived,
    });
    return this.area(place, id);
  }
}

let implementation: SiteWrites | undefined;

export function registerSiteWrites(service: SiteWrites): void {
  implementation = service;
}

export function getSiteWrites(): SiteWrites {
  if (!implementation) throw new Error('SiteWrites not wired');
  return implementation;
}

export function resetSiteWrites(): void {
  implementation = undefined;
}
