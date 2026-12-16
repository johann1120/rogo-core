import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { Note, ProductWrite } from '../domain/types.js';

export interface NoteAdd extends ProductWrite {
  context?: unknown;
  subject: ProductSubjectRef;
  body: string;
}
export interface NoteVersioned extends ProductWrite {
  id: string;
  baseVersion: number;
}
export interface NoteEdit extends NoteVersioned {
  body: string;
}
export interface NoteMove extends NoteVersioned {
  toSubject: ProductSubjectRef;
}
export interface INoteStore {
  ownerOf(id: string): Promise<Pick<Note, 'customerId' | 'subject'> | null>;
  get(customerId: string, id: string): Promise<Note | null>;
  list(customerId: string, subject: ProductSubjectRef): Promise<Note[]>;
  add(input: NoteAdd): Promise<Note>;
  edit(input: NoteEdit): Promise<Note>;
  delete(input: NoteVersioned): Promise<Note>;
  move(input: NoteMove): Promise<Note>;
}

let implementation: INoteStore | undefined;
export function registerNoteStore(port: INoteStore): void {
  implementation = port;
}
export function getNoteStore(): INoteStore {
  if (implementation === undefined)
    throw new Error('NoteStore not wired. Call wireInfrastructurePorts() first.');
  return implementation;
}
export function resetNoteStore(): void {
  implementation = undefined;
}
