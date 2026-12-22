import type { ProductSubjectRef } from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getDescriptionService } from '../descriptions/DescriptionService.js';
import type { ProductWrite } from '../domain/types.js';
import { getIdeaService } from '../ideas/IdeaService.js';
import { getNoteService } from '../notes/NoteService.js';
import { getNoteStore } from '../ports/NoteStore.port.js';
import { getSubjectAttachmentService } from '../subject-files/SubjectAttachmentService.js';

export interface CaptureInput extends ProductWrite {
  body: string;
  fileIds: string[];
}
// Each durable step has its own receipt. Retrying a lost reply resumes the same capture.
export async function captureIdea(
  input: CaptureInput & { projectId: string; title: string },
  viewer: Viewer,
) {
  const { body, fileIds, ...write } = input;
  const idea = await getIdeaService().create({ ...write, context: { body, fileIds } }, viewer);
  const subject = { kind: 'idea' as const, id: idea.id };
  await getDescriptionService().write(
    {
      customerId: input.customerId,
      by: input.by,
      opId: `${input.opId}:description`,
      subject,
      body,
      baseRevision: 0,
      source: 'person',
      sourceNoteIds: [],
    },
    viewer,
  );
  await linkFiles(input, subject, viewer);
  return idea;
}
export async function captureNote(
  input: CaptureInput & { subject: ProductSubjectRef },
  viewer: Viewer,
) {
  const { fileIds, ...write } = input;
  const note = await getNoteService().add({ ...write, context: { fileIds } }, viewer);
  await linkFiles(input, input.subject, viewer);
  return note;
}
async function linkFiles(input: CaptureInput, subject: ProductSubjectRef, viewer: Viewer) {
  for (const fileId of input.fileIds)
    await getSubjectAttachmentService().add(
      {
        customerId: input.customerId,
        by: input.by,
        opId: `${input.opId}:file:${fileId}`,
        subject,
        fileId,
      },
      viewer,
    );
}

export async function removeNote(
  input: ProductWrite & { subject: ProductSubjectRef; noteId: string },
  viewer: Viewer,
): Promise<{ text: string } | 'gone' | null> {
  const note = await getNoteStore().get(input.customerId, input.noteId);
  if (note === null) return 'gone';
  if (note.subject.kind !== input.subject.kind || note.subject.id !== input.subject.id) return null;
  if (note.by !== input.by) return null;
  await getNoteService().delete(
    {
      customerId: input.customerId,
      opId: input.opId,
      by: input.by,
      id: input.noteId,
      baseVersion: note.version,
    },
    viewer,
    input.subject,
  );
  return { text: note.body };
}
