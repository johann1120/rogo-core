import { DomainError } from '../../../../shared/core/domain/errors.js';

export interface WorkItemNote {
  id: string;
  workItemId: string;
  customerId: string;
  body: string;
  createdBy: string;
  createdAt: Date;
}

export interface WorkItemNoteAdd {
  workItemId: string;
  customerId: string;
  body: string;
  createdBy: string;
  opId: string;
}

export const WORK_ITEM_NOTE_MAX = 10_000;

export class WorkItemNoteRefused extends DomainError {
  constructor(readonly code: 'NOT_FOUND' | 'INVALID_NOTE' | 'OP_MISMATCH') {
    super(code);
  }
}

export function validateWorkItemNote(input: WorkItemNoteAdd): WorkItemNoteAdd {
  const body = input.body.trim();
  if (body === '' || body.length > WORK_ITEM_NOTE_MAX || input.opId.trim() === '')
    throw new WorkItemNoteRefused('INVALID_NOTE');
  return { ...input, body };
}

export function sameWorkItemNote(held: WorkItemNote, input: WorkItemNoteAdd): boolean {
  return held.body === input.body && held.createdBy === input.createdBy;
}

export interface IWorkItemNoteStore {
  add(input: WorkItemNoteAdd): Promise<WorkItemNote>;
  ofWorkItem(customerId: string, workItemId: string): Promise<WorkItemNote[]>;
  remove(customerId: string, workItemId: string, noteId: string): Promise<WorkItemNote | null>;
}

let store: IWorkItemNoteStore | undefined;

export function registerWorkItemNoteStore(impl: IWorkItemNoteStore): void {
  store = impl;
}

export function getWorkItemNoteStore(): IWorkItemNoteStore {
  if (!store) throw new Error('IWorkItemNoteStore not wired');
  return store;
}

export function resetWorkItemNoteStore(): void {
  store = undefined;
}
