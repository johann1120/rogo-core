import type { ProductSubjectRef } from '@rogo/api-schemas';
import { getDescriptionService } from '../descriptions/DescriptionService.js';
import type { ProductWrite } from '../domain/types.js';
import { getIdeaService } from '../ideas/IdeaService.js';
import { getNoteService } from '../notes/NoteService.js';
import { getSubjectAttachmentService } from '../subject-files/SubjectAttachmentService.js';

export interface CaptureInput extends ProductWrite {
  body: string;
  fileIds: string[];
}
// Each durable step has its own receipt. Retrying a lost reply resumes the same capture.
export async function captureIdea(input: CaptureInput & { projectId: string; title: string }) {
  const { body, fileIds, ...write } = input;
  const idea = await getIdeaService().create({ ...write, context: { body, fileIds } });
  const subject = { kind: 'idea' as const, id: idea.id };
  await getDescriptionService().write({
    customerId: input.customerId,
    by: input.by,
    opId: `${input.opId}:description`,
    subject,
    body,
    baseRevision: 0,
    source: 'person',
    sourceNoteIds: [],
  });
  await linkFiles(input, subject);
  return idea;
}
export async function captureNote(input: CaptureInput & { subject: ProductSubjectRef }) {
  const { fileIds, ...write } = input;
  const note = await getNoteService().add({ ...write, context: { fileIds } });
  await linkFiles(input, input.subject);
  return note;
}
async function linkFiles(input: CaptureInput, subject: ProductSubjectRef) {
  for (const fileId of input.fileIds)
    await getSubjectAttachmentService().add({
      customerId: input.customerId,
      by: input.by,
      opId: `${input.opId}:file:${fileId}`,
      subject,
      fileId,
    });
}
