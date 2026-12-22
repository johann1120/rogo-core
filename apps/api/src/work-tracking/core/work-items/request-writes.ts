import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { AttachmentRefusedError, type Attachments } from '../ports/Attachments.port.js';
import type { RecordedAuthors } from '../ports/RecordedAuthors.port.js';
import type { RequestFile, RequestNote, RequestScope } from '../ports/RequestReads.port.js';
import {
  type RequestEdit,
  type RequestNoteInput,
  type RequestUpload,
  type RequestWriteRefusal,
  RequestWriteRefused,
  type RequestWrites,
} from '../ports/RequestWrites.port.js';
import { WORK_ITEM_OWNER } from './attachments.js';
import { ChainRefusedError } from './errors.js';
import { type IWorkItemNoteStore, WorkItemNoteRefused } from './ports/WorkItemNoteStore.port.js';
import type { IWorkItemStore } from './ports/WorkItemStore.port.js';
import { siteKindOf } from './site-kinds.js';

interface Deps {
  store: () => Pick<IWorkItemStore, 'findById' | 'editRequest'>;
  notes: () => IWorkItemNoteStore;
  attachments: () => Pick<Attachments, 'upload' | 'link' | 'unlink' | 'ofOwner'>;
  authors: () => RecordedAuthors;
  putAfter: (
    customerId: string,
    id: string,
    afterId: string,
    by: PersonActor,
    viewer: Viewer,
  ) => Promise<unknown>;
  changed: (customerId: string, id: string) => Promise<void>;
}

const FILE_REFUSALS = new Map<string, RequestWriteRefusal>([
  ['EMPTY', 'EMPTY_FILE'],
  ['TOO_LARGE', 'FILE_TOO_LARGE'],
  ['UNSUPPORTED_TYPE', 'FILE_TYPE'],
  ['CONTENT_MISMATCH', 'FILE_TYPE'],
  ['TOO_MANY', 'TOO_MANY_FILES'],
]);

function refusalOf(error: unknown): RequestWriteRefusal | null {
  if (error instanceof WorkItemNoteRefused)
    return error.code === 'OP_MISMATCH' ? 'OPERATION_REUSED' : 'INVALID_NOTE';
  if (error instanceof AttachmentRefusedError) return FILE_REFUSALS.get(error.refusal) ?? null;
  if (error instanceof ChainRefusedError)
    return error.refusal === 'ORDER_CYCLE' ? 'ORDER_LOOP' : 'NOT_ORDERABLE';
  return null;
}

async function refusing<T>(act: () => Promise<T>): Promise<T> {
  try {
    return await act();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal === null) throw error;
    throw new RequestWriteRefused(refusal, { cause: error });
  }
}

export class WorkItemRequestWrites implements RequestWrites {
  constructor(private readonly deps: Deps) {}

  async edited(customerId: string, ids: string[]) {
    await Promise.all(ids.map((id) => this.deps.changed(customerId, id)));
  }

  edit(tx: unknown, edit: RequestEdit) {
    return this.deps.store().editRequest(tx, edit);
  }

  private async visible(scope: RequestScope, id: string, viewer: Viewer): Promise<boolean> {
    const item = await this.deps.store().findById(scope.customerId, id, viewer);
    return (
      item !== null &&
      siteKindOf(item.kind) !== null &&
      item.projectIds.some((project) => scope.projectIds.includes(project))
    );
  }

  async addNote(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    input: RequestNoteInput,
    viewer: Viewer,
  ): Promise<RequestNote | null> {
    if (!(await this.visible(scope, id, viewer))) return null;
    const note = await refusing(() =>
      this.deps.notes().add({
        workItemId: id,
        customerId: scope.customerId,
        body: input.text,
        createdBy: by.sub,
        opId: input.opId,
      }),
    );
    await this.deps.changed(scope.customerId, id);
    const author = await this.deps.authors().resolve([note.createdBy], scope.me);
    return {
      id: note.id,
      text: note.body,
      createdBy: author(note.createdBy),
      createdAt: note.createdAt.toISOString(),
    };
  }

  async addFile(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    upload: RequestUpload,
    viewer: Viewer,
  ): Promise<RequestFile | null> {
    if (!(await this.visible(scope, id, viewer))) return null;
    const owner = { kind: WORK_ITEM_OWNER, id };
    const digest = sha256(upload.content);
    const held = await this.deps.attachments().ofOwner(owner);
    const same = held.find((file) => file.sha256 === digest && file.filename === upload.filename);
    const file =
      same ??
      (await refusing(async () => {
        const stored = await this.deps
          .attachments()
          .upload(by, { customerId: scope.customerId, ...upload });
        await this.deps.attachments().link(scope.customerId, owner, [stored.id]);
        return stored;
      }));
    if (!same) await this.deps.changed(scope.customerId, id);
    return {
      id: file.id,
      name: file.filename,
      contentType: file.contentType,
      bytes: file.bytes,
      createdAt: file.createdAt.toISOString(),
    };
  }

  async linkFile(
    scope: RequestScope,
    id: string,
    fileId: string,
    viewer: Viewer,
  ): Promise<boolean> {
    if (!(await this.visible(scope, id, viewer))) return false;
    const owner = { kind: WORK_ITEM_OWNER, id };
    const held = await this.deps.attachments().ofOwner(owner);
    if (held.some((file) => file.id === fileId)) return true;
    await refusing(() => this.deps.attachments().link(scope.customerId, owner, [fileId]));
    await this.deps.changed(scope.customerId, id);
    return true;
  }

  async unlinkFile(
    scope: RequestScope,
    id: string,
    fileId: string,
    viewer: Viewer,
  ): Promise<boolean> {
    if (!(await this.visible(scope, id, viewer))) return false;
    const owner = { kind: WORK_ITEM_OWNER, id };
    const held = await this.deps.attachments().ofOwner(owner);
    if (!held.some((file) => file.id === fileId)) return true;
    await this.deps.attachments().unlink(owner, [fileId]);
    await this.deps.changed(scope.customerId, id);
    return true;
  }

  async removeNote(
    scope: RequestScope,
    id: string,
    by: PersonActor,
    noteId: string,
    viewer: Viewer,
  ): Promise<{ text: string } | 'gone' | null> {
    if (!(await this.visible(scope, id, viewer))) return null;
    const notes = await this.deps.notes().ofWorkItem(scope.customerId, id);
    const note = notes.find((row) => row.id === noteId);
    if (note === undefined) return 'gone';
    if (note.createdBy !== by.sub) return null;
    const removed = await this.deps.notes().remove(scope.customerId, id, noteId);
    if (removed === null) return 'gone';
    await this.deps.changed(scope.customerId, id);
    return { text: removed.body };
  }

  async putAfter(
    scope: RequestScope,
    id: string,
    afterId: string,
    by: PersonActor,
    viewer: Viewer,
  ): Promise<boolean> {
    const [later, earlier] = await Promise.all([
      this.visible(scope, id, viewer),
      this.visible(scope, afterId, viewer),
    ]);
    if (!later || !earlier) return false;
    await refusing(() => this.deps.putAfter(scope.customerId, id, afterId, by, viewer));
    return true;
  }
}
