import { randomUUID } from 'node:crypto';
import {
  type IWorkItemNoteStore,
  sameWorkItemNote,
  validateWorkItemNote,
  type WorkItemNote,
  type WorkItemNoteAdd,
  WorkItemNoteRefused,
} from '../WorkItemNoteStore.port.js';

export class FakeWorkItemNoteStore implements IWorkItemNoteStore {
  private readonly notes: (WorkItemNote & { opId: string })[] = [];
  private last = 0;

  constructor(
    private readonly customerOf: (workItemId: string) => string | null | Promise<string | null>,
  ) {}

  async add(input: WorkItemNoteAdd): Promise<WorkItemNote> {
    const note = validateWorkItemNote(input);
    if ((await this.customerOf(note.workItemId)) !== note.customerId)
      throw new WorkItemNoteRefused('NOT_FOUND');
    const held = this.notes.find(
      (row) => row.workItemId === note.workItemId && row.opId === note.opId,
    );
    if (held) {
      if (!sameWorkItemNote(held, note)) throw new WorkItemNoteRefused('OP_MISMATCH');
      return this.copy(held);
    }
    this.last = Math.max(this.last + 1, Date.now());
    const { opId, ...fields } = note;
    const added = { id: randomUUID(), ...fields, createdAt: new Date(this.last), opId };
    this.notes.push(added);
    return this.copy(added);
  }

  ofWorkItem(customerId: string, workItemId: string): Promise<WorkItemNote[]> {
    return Promise.resolve(
      this.notes
        .filter((row) => row.customerId === customerId && row.workItemId === workItemId)
        .map((row) => this.copy(row)),
    );
  }

  remove(customerId: string, workItemId: string, noteId: string): Promise<WorkItemNote | null> {
    const at = this.notes.findIndex(
      (row) => row.customerId === customerId && row.workItemId === workItemId && row.id === noteId,
    );
    if (at === -1) return Promise.resolve(null);
    const [removed] = this.notes.splice(at, 1);
    return Promise.resolve(removed === undefined ? null : this.copy(removed));
  }

  private copy({ opId: _opId, ...note }: WorkItemNote & { opId: string }): WorkItemNote {
    return structuredClone(note);
  }
}
