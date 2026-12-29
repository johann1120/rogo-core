import { attachmentRefsIn } from '@rogo/api-schemas';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { Attachments } from '../ports/Attachments.port.js';
import { FileNamedInTextError, type WorkItemFiles } from '../ports/WorkItemFiles.port.js';
import { WORK_ITEM_OWNER } from './attachments.js';
import type { IWorkItemStore } from './ports/WorkItemStore.port.js';

interface Deps {
  store: () => Pick<IWorkItemStore, 'findById'>;
  attachments: () => Pick<Attachments, 'link' | 'unlink' | 'ofOwner'>;
  changed: (customerId: string, id: string) => Promise<void>;
}

const ANY_TEXT = Viewer.rogo('whether a work item still names a file');

const words = (field: string): string =>
  field.replaceAll(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);

export class WorkItemFilesService implements WorkItemFiles {
  constructor(private readonly deps: Deps) {}

  async present(customerId: string, workItemId: string, viewer: Viewer): Promise<boolean> {
    return (await this.deps.store().findById(customerId, workItemId, viewer)) !== null;
  }

  async link(customerId: string, workItemId: string, fileIds: readonly string[]): Promise<void> {
    const held = await this.heldOf(workItemId);
    const added = fileIds.filter((id) => !held.has(id));
    if (added.length === 0) return;
    await this.deps
      .attachments()
      .link(customerId, { kind: WORK_ITEM_OWNER, id: workItemId }, added);
    await this.deps.changed(customerId, workItemId);
  }

  async refuseNamed(
    customerId: string,
    workItemId: string,
    fileIds: readonly string[],
  ): Promise<void> {
    const item = await this.deps.store().findById(customerId, workItemId, ANY_TEXT);
    if (item === null) return;
    const fields = Object.entries(item)
      .filter(
        ([, value]) =>
          typeof value === 'string' && attachmentRefsIn(value).some((id) => fileIds.includes(id)),
      )
      .map(([field]) => words(field));
    if (fields.length > 0) throw new FileNamedInTextError(fields);
  }

  async unlink(customerId: string, workItemId: string, fileIds: readonly string[]): Promise<void> {
    const held = await this.heldOf(workItemId);
    const removed = fileIds.filter((id) => held.has(id));
    if (removed.length === 0) return;
    await this.refuseNamed(customerId, workItemId, removed);
    await this.deps.attachments().unlink({ kind: WORK_ITEM_OWNER, id: workItemId }, removed);
    await this.deps.changed(customerId, workItemId);
  }

  private async heldOf(workItemId: string): Promise<Set<string>> {
    const files = await this.deps.attachments().ofOwner({ kind: WORK_ITEM_OWNER, id: workItemId });
    return new Set(files.map((file) => file.id));
  }
}
