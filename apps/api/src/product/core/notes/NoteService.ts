import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { productChange } from '../activity/changed.js';
import type { ProductWrite } from '../domain/types.js';
import type { INoteStore } from '../ports/NoteStore.port.js';
import type { IProductReceipts } from '../ports/ProductReceipts.port.js';
import { ProductError } from '../subjects/errors.js';
import type { SubjectService } from '../subjects/SubjectService.js';

export class NoteService {
  constructor(
    private readonly deps: {
      store: INoteStore;
      subjects: SubjectService;
      receipts: IProductReceipts;
    },
  ) {}
  async add(input: Parameters<INoteStore['add']>[0], viewer: Viewer) {
    if (!(await this.replay(input)))
      await this.deps.subjects.resolve(
        input.customerId,
        input.subject.kind,
        input.subject.id,
        viewer,
      );
    return productChange(input.customerId, this.deps.store.add(input));
  }
  async edit(
    input: Parameters<INoteStore['edit']>[0],
    viewer: Viewer,
    subject?: ProductSubjectRef,
  ) {
    await this.check(input, viewer, subject);
    return productChange(input.customerId, this.deps.store.edit(input));
  }
  async delete(
    input: Parameters<INoteStore['delete']>[0],
    viewer: Viewer,
    subject?: ProductSubjectRef,
  ) {
    await this.check(input, viewer, subject);
    return productChange(input.customerId, this.deps.store.delete(input));
  }
  async move(
    input: Parameters<INoteStore['move']>[0],
    viewer: Viewer,
    subject?: ProductSubjectRef,
  ) {
    if (!(await this.replay(input))) {
      await this.check(input, viewer, subject);
      await this.deps.subjects.resolve(
        input.customerId,
        input.toSubject.kind,
        input.toSubject.id,
        viewer,
      );
    }
    return productChange(input.customerId, this.deps.store.move(input));
  }
  private async replay(input: ProductWrite) {
    return (await this.deps.receipts.get(input.customerId, input.opId)) !== null;
  }
  private async check(
    input: ProductWrite & { id: string },
    viewer: Viewer,
    subject?: ProductSubjectRef,
  ) {
    if (await this.replay(input)) return;
    const note = await this.deps.store.get(input.customerId, input.id);
    if (
      note === null ||
      (subject !== undefined &&
        (note.subject.kind !== subject.kind || note.subject.id !== subject.id))
    )
      throw new ProductError('NOT_FOUND', 'Note not found');
    await this.deps.subjects.resolve(input.customerId, note.subject.kind, note.subject.id, viewer);
  }
}
let implementation: NoteService | undefined;
export function registerNoteService(service: NoteService): void {
  implementation = service;
}
export function getNoteService(): NoteService {
  if (!implementation) throw new Error('NoteService not wired');
  return implementation;
}
export function resetNoteService(): void {
  implementation = undefined;
}
