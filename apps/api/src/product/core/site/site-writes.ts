import { workItemInputSchema } from '@rogo/api-schemas';
import type {
  SiteArea,
  SiteCreateAreaBody,
  SiteCreateRequestBody,
  SiteFile,
  SiteNote,
  SiteReason,
  SiteRequestDetail,
} from '@rogo/site-api';
import type { IOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import type { Attachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import type { RecordedAuthors } from '../../../work-tracking/core/ports/RecordedAuthors.port.js';
import type {
  RequestUpload,
  RequestWrites,
} from '../../../work-tracking/core/ports/RequestWrites.port.js';
import type { AreaService } from '../areas/AreaService.js';
import type { Idea, Note } from '../domain/types.js';
import type { SubjectAttachmentService } from '../subject-files/SubjectAttachmentService.js';
import type { ProductWorkService } from '../work/ProductWorkService.js';
import type { SiteRequests, SiteWorkPlace } from './site-requests.js';
import { siteProjectsAt } from './site-scope.js';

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
  org: () => Pick<IOrgDirectory, 'products' | 'placeOf'>;
  requests: () => Pick<SiteRequests, 'one'>;
  work: () => Pick<ProductWorkService, 'create'>;
  captureIdea: (input: IdeaCapture) => Promise<Idea>;
  captureNote: (input: NoteCapture) => Promise<Note>;
  requestWrites: () => RequestWrites;
  areas: () => Pick<AreaService, 'create' | 'rename' | 'reparent' | 'archive'>;
  siteAreas: (place: SiteWorkPlace) => Promise<SiteArea[]>;
  attachments: () => Pick<Attachments, 'upload' | 'ofOwner'>;
  subjectFiles: () => Pick<SubjectAttachmentService, 'add'>;
  authors: () => RecordedAuthors;
}

const notFound = () => new SiteWriteRefused('NOT_FOUND');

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

  private async detail(place: SiteWorkPlace, by: SiteWriter, id: string) {
    const found = await this.deps.requests().one(place, by.personId, id);
    if (!found) throw notFound();
    return found;
  }

  private async projectOf(place: SiteWorkPlace, by: SiteWriter, asked: string | undefined) {
    const { projectIds } = await this.scope(place, by);
    const [only] = projectIds;
    const narrowed = place.projectIds !== null && projectIds.length === 1 ? only : undefined;
    const projectId = asked ?? narrowed;
    if (projectId === undefined) throw new SiteWriteRefused('INVALID', 'project_required');
    if (!projectIds.includes(projectId)) throw notFound();
    return projectId;
  }

  private async areasAt(place: SiteWorkPlace, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const areas = await this.deps.siteAreas(place);
    const visible = new Set(areas.map((area) => area.id));
    if (ids.some((id) => !visible.has(id))) throw notFound();
  }

  async createRequest(
    place: SiteWorkPlace,
    by: SiteWriter,
    body: SiteCreateRequestBody,
  ): Promise<SiteRequestDetail> {
    const projectId = await this.projectOf(place, by, body.projectId);
    await this.areasAt(place, body.areaIds);
    const opId = siteOpId(by, body.opId);
    const { customerId, productId } = place;
    if (body.kind === 'idea') {
      const idea = await this.deps.captureIdea({
        customerId,
        opId,
        by: by.actor.sub,
        projectId,
        title: body.title,
        body: body.text,
        fileIds: [],
      });
      return this.detail(place, by, idea.id);
    }
    const customer = await this.deps.org().placeOf('customer', customerId);
    if (!customer?.clientId) throw notFound();
    const draft = workItemInputSchema.safeParse({
      kind: body.kind,
      status: 'todo',
      customerId,
      clientId: customer.clientId,
      projectIds: [projectId],
      title: body.title,
      description: body.text,
      functionalAreas: [],
      ...(body.kind === 'bug' && {
        severity: body.severity ?? 'medium',
        expected: body.expected ?? 'Not said.',
      }),
    });
    if (!draft.success) throw new SiteWriteRefused('INVALID');
    const item = await this.deps.work().create({
      customerId,
      opId,
      productId,
      projectId,
      areaIds: [...body.areaIds],
      keepAttachmentIds: [],
      by: { kind: 'person', sub: by.actor.sub },
      draft: draft.data,
    });
    return this.detail(place, by, item.id);
  }

  async addNote(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    input: { opId: string; text: string },
  ): Promise<SiteNote> {
    const found = await this.detail(place, by, id);
    const opId = siteOpId(by, input.opId);
    if (found.kind !== 'idea') {
      const note = await this.deps
        .requestWrites()
        .addNote(await this.scope(place, by), id, by.actor, { opId, text: input.text });
      if (!note) throw notFound();
      return note;
    }
    const note = await this.deps.captureNote({
      customerId: place.customerId,
      opId,
      by: by.actor.sub,
      subject: { kind: 'idea', id },
      body: input.text,
      fileIds: [],
    });
    const author = await this.deps.authors().resolve([note.by], by.personId);
    return { id: note.id, text: note.body, createdBy: author(note.by), createdAt: note.createdAt };
  }

  async addFile(
    place: SiteWorkPlace,
    by: SiteWriter,
    id: string,
    upload: RequestUpload,
  ): Promise<SiteFile> {
    const found = await this.detail(place, by, id);
    if (found.kind !== 'idea') {
      const file = await this.deps
        .requestWrites()
        .addFile(await this.scope(place, by), id, by.actor, upload);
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
      await this.deps.subjectFiles().add({
        customerId: place.customerId,
        by: by.actor.sub,
        opId: siteOpId(by, `file-${digest.slice(0, 40)}`),
        subject,
        fileId: file.id,
      });
    return {
      id: file.id,
      name: file.filename,
      contentType: file.contentType,
      bytes: file.bytes,
      createdAt: file.createdAt.toISOString(),
    };
  }

  async putAfter(place: SiteWorkPlace, by: SiteWriter, id: string, afterId: string): Promise<void> {
    const done = await this.deps
      .requestWrites()
      .putAfter(await this.scope(place, by), id, afterId, by.actor);
    if (!done) throw notFound();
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
