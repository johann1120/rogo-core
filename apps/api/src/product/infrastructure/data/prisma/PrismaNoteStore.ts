import type { ProductNote } from '@prisma/client';
import { type ProductSubjectRef, subjectKindSchema } from '@rogo/api-schemas';
import type { Note } from '../../../core/domain/types.js';
import type {
  INoteStore,
  NoteAdd,
  NoteEdit,
  NoteMove,
  NoteVersioned,
} from '../../../core/ports/NoteStore.port.js';
import { ProductError } from '../../../core/subjects/errors.js';
import { type ProductDatabase, type ProductTransaction, productWrite } from './product-write.js';

function noteOf(row: ProductNote): Note {
  return {
    id: row.id,
    customerId: row.customerId,
    subject: { kind: subjectKindSchema.parse(row.subjectKind), id: row.subjectId },
    body: row.body,
    by: row.by,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export class PrismaNoteStore implements INoteStore {
  constructor(private readonly db: ProductDatabase) {}
  ownerOf(id: string) {
    return this.db.$transaction(async (tx) => {
      const row = await tx.productNote.findUnique({
        where: { id },
        select: { customerId: true, subjectKind: true, subjectId: true },
      });
      return row
        ? {
            customerId: row.customerId,
            subject: { kind: subjectKindSchema.parse(row.subjectKind), id: row.subjectId },
          }
        : null;
    });
  }
  get(customerId: string, id: string): Promise<Note | null> {
    return this.db.$transaction(async (tx) => {
      const found = await tx.productNote.findFirst({ where: { customerId, id } });
      return found === null ? null : noteOf(found);
    });
  }
  list(customerId: string, subject: ProductSubjectRef): Promise<Note[]> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.productNote.findMany({
        where: { customerId, subjectKind: subject.kind, subjectId: subject.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      return rows.map((row) => noteOf(row));
    });
  }
  add(input: NoteAdd): Promise<Note> {
    return productWrite(this.db, 'note.add', input, async (tx) =>
      noteOf(
        await tx.productNote.create({
          data: {
            customerId: input.customerId,
            subjectKind: input.subject.kind,
            subjectId: input.subject.id,
            body: input.body,
            by: input.by,
          },
        }),
      ),
    );
  }
  edit(input: NoteEdit): Promise<Note> {
    return productWrite(this.db, 'note.edit', input, async (tx) => {
      await this.require(tx, input);
      return noteOf(
        await tx.productNote.update({
          where: { id: input.id },
          data: {
            body: input.body,
            by: input.by,
            version: { increment: 1 },
            updatedAt: new Date(),
          },
        }),
      );
    });
  }
  move(input: NoteMove): Promise<Note> {
    return productWrite(this.db, 'note.move', input, async (tx) => {
      await this.require(tx, input);
      return noteOf(
        await tx.productNote.update({
          where: { id: input.id },
          data: {
            subjectKind: input.toSubject.kind,
            subjectId: input.toSubject.id,
            by: input.by,
            version: { increment: 1 },
            updatedAt: new Date(),
          },
        }),
      );
    });
  }
  delete(input: NoteVersioned): Promise<Note> {
    return productWrite(this.db, 'note.delete', input, async (tx) => {
      const note = await this.require(tx, input);
      await tx.productNote.delete({ where: { id: input.id } });
      return noteOf(note);
    });
  }
  private async require(tx: ProductTransaction, input: NoteVersioned): Promise<ProductNote> {
    const note = await tx.productNote.findFirst({
      where: { id: input.id, customerId: input.customerId },
    });
    if (note === null) throw new ProductError('NOT_FOUND', 'Note not found');
    if (note.version !== input.baseVersion)
      throw new ProductError('STALE', 'Note changed', { current: noteOf(note) });
    return note;
  }
}
