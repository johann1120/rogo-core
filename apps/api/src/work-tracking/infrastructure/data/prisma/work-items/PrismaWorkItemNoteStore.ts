import { Prisma, type PrismaClient } from '@prisma/client';
import {
  type IWorkItemNoteStore,
  sameWorkItemNote,
  validateWorkItemNote,
  type WorkItemNote,
  type WorkItemNoteAdd,
  WorkItemNoteRefused,
} from '../../../../core/work-items/ports/WorkItemNoteStore.port.js';

const fields = {
  id: true,
  workItemId: true,
  customerId: true,
  body: true,
  createdBy: true,
  createdAt: true,
} as const;

function unique(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export class PrismaWorkItemNoteStore implements IWorkItemNoteStore {
  constructor(private readonly db: Pick<PrismaClient, 'workItemNote' | 'workItem'>) {}

  private async held(note: WorkItemNoteAdd): Promise<WorkItemNote | null> {
    const row = await this.db.workItemNote.findUnique({
      where: { workItemId_opId: { workItemId: note.workItemId, opId: note.opId } },
      select: fields,
    });
    if (row && !sameWorkItemNote(row, note)) throw new WorkItemNoteRefused('OP_MISMATCH');
    return row;
  }

  async add(input: WorkItemNoteAdd): Promise<WorkItemNote> {
    const note = validateWorkItemNote(input);
    const owner = await this.db.workItem.findUnique({
      where: { id: note.workItemId },
      select: { customerId: true },
    });
    if (owner?.customerId !== note.customerId) throw new WorkItemNoteRefused('NOT_FOUND');
    const before = await this.held(note);
    if (before) return before;
    try {
      return await this.db.workItemNote.create({ data: note, select: fields });
    } catch (error) {
      if (!unique(error)) throw error;
      const raced = await this.held(note);
      if (raced) return raced;
      throw error;
    }
  }

  async remove(
    customerId: string,
    workItemId: string,
    noteId: string,
  ): Promise<WorkItemNote | null> {
    const row = await this.db.workItemNote.findFirst({
      where: { id: noteId, customerId, workItemId },
      select: fields,
    });
    if (row === null) return null;
    const removed = await this.db.workItemNote.deleteMany({
      where: { id: noteId, customerId, workItemId },
    });
    return removed.count === 0 ? null : row;
  }

  ofWorkItem(customerId: string, workItemId: string): Promise<WorkItemNote[]> {
    return this.db.workItemNote.findMany({
      where: { customerId, workItemId },
      select: fields,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}
