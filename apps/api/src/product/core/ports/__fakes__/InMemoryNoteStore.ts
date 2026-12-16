import { randomUUID } from 'node:crypto';
import type { ProductSubjectRef } from '@rogo/api-schemas';
import { type Note, subjectKey } from '../../domain/types.js';
import { ProductError } from '../../subjects/errors.js';
import type { INoteStore, NoteAdd, NoteEdit, NoteMove, NoteVersioned } from '../NoteStore.port.js';
import { ProductMemory } from './ProductMemory.js';

export class InMemoryNoteStore implements INoteStore {
  constructor(readonly memory = new ProductMemory()) {}
  async ownerOf(id: string) {
    const row = this.memory.state.notes.get(id);
    return row ? { customerId: row.customerId, subject: { ...row.subject } } : null;
  }
  get(customerId: string, id: string): Promise<Note | null> {
    const found = this.memory.state.notes.get(id);
    return Promise.resolve(found?.customerId === customerId ? structuredClone(found) : null);
  }
  list(customerId: string, subject: ProductSubjectRef): Promise<Note[]> {
    return Promise.resolve(
      structuredClone(
        [...this.memory.state.notes.values()]
          .filter(
            (note) =>
              note.customerId === customerId && subjectKey(note.subject) === subjectKey(subject),
          )
          .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
      ),
    );
  }
  add(input: NoteAdd): Promise<Note> {
    return this.memory.write('note.add', input, () => {
      const now = new Date().toISOString();
      const note: Note = {
        id: randomUUID(),
        customerId: input.customerId,
        subject: structuredClone(input.subject),
        body: input.body,
        by: input.by,
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      this.memory.state.notes.set(note.id, note);
      return note;
    });
  }
  edit(input: NoteEdit): Promise<Note> {
    return this.memory.write('note.edit', input, () => this.change(input, { body: input.body }));
  }
  move(input: NoteMove): Promise<Note> {
    return this.memory.write('note.move', input, () =>
      this.change(input, { subject: structuredClone(input.toSubject) }),
    );
  }
  delete(input: NoteVersioned): Promise<Note> {
    return this.memory.write('note.delete', input, () => {
      const note = this.require(input);
      this.memory.state.notes.delete(note.id);
      return note;
    });
  }
  private require(input: NoteVersioned): Note {
    const note = this.memory.state.notes.get(input.id);
    if (note?.customerId !== input.customerId)
      throw new ProductError('NOT_FOUND', 'Note not found');
    if (note.version !== input.baseVersion)
      throw new ProductError('STALE', 'Note changed', { current: structuredClone(note) });
    return note;
  }
  private change(input: NoteVersioned, changes: Partial<Pick<Note, 'body' | 'subject'>>): Note {
    const note = this.require(input);
    const answer = {
      ...note,
      ...changes,
      version: note.version + 1,
      by: input.by,
      updatedAt: new Date().toISOString(),
    };
    this.memory.state.notes.set(note.id, answer);
    return answer;
  }
}
