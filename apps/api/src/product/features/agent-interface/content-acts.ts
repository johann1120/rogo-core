import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { lackingSaid } from '../../../change-requests/core/ports/RequestFiles.port.js';
import { getAttachmentAccess } from '../../../work-tracking/core/ports/AttachmentAccess.port.js';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import { getDescriptionService } from '../../core/descriptions/DescriptionService.js';
import { getNoteService } from '../../core/notes/NoteService.js';
import { getDescriptionStore } from '../../core/ports/DescriptionStore.port.js';
import { getNoteStore } from '../../core/ports/NoteStore.port.js';
import { requireReadableFile } from '../../core/subject-files/file-subjects.js';
import { getSubjectAttachmentService } from '../../core/subject-files/SubjectAttachmentService.js';
import { ProductError } from '../../core/subjects/errors.js';
import {
  act,
  argsOf,
  destinationOf,
  refOf,
  rememberBefore,
  reversible,
  writeOf,
} from './common.js';
import {
  fileArgsOf,
  fileDestinationArgsOf,
  fileDestinationOf,
  fileSubjectOf,
} from './file-args.js';

export function contentActs() {
  return [
    act(
      'description_edit',
      'Write the description of a product, project, area or idea. `body` replaces the whole text, so read it first with subject_read; `baseRevision` is the revision you read, 0 when there is none. `sourceNoteIds` names the notes it was written from. Every revision is kept.',
      inputs.description_edit,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const before = await rememberBefore(caller, args, () =>
          getDescriptionStore().get(args.customerId, subject),
        );
        const result = await getDescriptionService().write(
          {
            ...writeOf(caller, args),
            subject,
            source: 'ask',
          },
          viewer,
        );
        return reversible(
          result,
          'description_edit',
          {
            customerId: args.customerId,
            ...argsOf(subject),
            baseRevision: result.revision,
            body: before?.body ?? '',
            sourceNoteIds: [],
          },
          { before: before?.body ?? '', after: result.body },
        );
      },
      (args) => refOf(args),
      { alone: true },
    ),
    act(
      'description_restore',
      'Bring back an earlier revision of a description, as a new revision. subject_read shows the current one; `baseRevision` is that revision.',
      inputs.description_restore,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const before = await rememberBefore(caller, args, () =>
          getDescriptionStore().get(args.customerId, subject),
        );
        const result = await getDescriptionService().restore(
          { ...writeOf(caller, args), subject },
          viewer,
        );
        return reversible(
          result,
          'description_edit',
          {
            customerId: args.customerId,
            ...argsOf(subject),
            baseRevision: result.revision,
            body: before?.body ?? '',
            sourceNoteIds: [],
          },
          { before: before?.body ?? '', after: result.body },
        );
      },
      (args) => refOf(args),
      { alone: true },
    ),
    act(
      'note_add',
      'Add a note to a product, project, area or idea.',
      inputs.note_add,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const result = await getNoteService().add({ ...writeOf(caller, args), subject }, viewer);
        return reversible(result, 'note_delete', {
          customerId: args.customerId,
          ...argsOf(subject),
          noteId: result.id,
          baseVersion: result.version,
        });
      },
      (args) => refOf(args),
      { alone: true },
    ),
    act(
      'note_edit',
      'Change the text of a note; `body` replaces it. `baseVersion` is the version you read; a newer one is refused.',
      inputs.note_edit,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const before = await rememberBefore(caller, args, () =>
          getNoteStore().get(args.customerId, args.noteId),
        );
        if (before === null) throw new ProductError('NOT_FOUND', 'Note not found');
        const result = await getNoteService().edit(
          { ...writeOf(caller, args), id: args.noteId },
          viewer,
          subject,
        );
        return reversible(
          result,
          'note_edit',
          {
            customerId: args.customerId,
            ...argsOf(subject),
            noteId: result.id,
            baseVersion: result.version,
            body: before.body,
          },
          { before: before.body, after: result.body },
        );
      },
      (args) => refOf(args),
      { alone: true },
    ),
    act(
      'note_delete',
      'Delete a note. `baseVersion` is the version you read; a newer one is refused.',
      inputs.note_delete,
      (caller, args, viewer) =>
        getNoteService().delete({ ...writeOf(caller, args), id: args.noteId }, viewer, refOf(args)),
      (args) => refOf(args),
      { replayReceipt: 'note.delete' },
    ),
    act(
      'note_move',
      'Move a note to another product, project, area or idea (`toKind` and the matching `to…Id`). `baseVersion` is the version you read; a newer one is refused.',
      inputs.note_move,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const result = await getNoteService().move(
          { ...writeOf(caller, args), id: args.noteId, toSubject: destinationOf(args) },
          viewer,
          subject,
        );
        return reversible(result, 'note_move', {
          customerId: args.customerId,
          ...argsOf(result.subject),
          noteId: result.id,
          baseVersion: result.version,
          toKind: subject.kind,
          [`to${subject.kind.charAt(0).toUpperCase()}${subject.kind.slice(1)}Id`]: subject.id,
        });
      },
      (args) => refOf(args),
      { alone: true },
    ),
    act(
      'attachment_add',
      'Attach an uploaded file (file_upload gives its id) to a work item, area, idea, project or product. Work already running does not get it by itself; the answer names the change requests that lack it, and cr_files_refresh gives it to them.',
      inputs.attachment_add,
      async (caller, args, viewer) => {
        const subject = fileSubjectOf(args);
        await requireReadableFile(getAttachmentAccess(), args.customerId, args.fileId, viewer);
        const held = await rememberBefore(caller, args, async () => {
          const files = await getAttachments().ofOwner(subject);
          return files.some((file) => file.id === args.fileId);
        });
        const result = await getSubjectAttachmentService().add(
          {
            ...writeOf(caller, args),
            subject,
          },
          viewer,
        );
        const note =
          subject.kind === 'work_item' ? await lackingSaid(subject.id, [args.fileId], viewer) : '';
        return {
          ...reversible(result, held ? 'attachment_add' : 'attachment_remove', {
            customerId: args.customerId,
            ...fileArgsOf(subject),
            fileId: args.fileId,
          }),
          ...(note !== '' && { note: note.trim() }),
        };
      },
      (args) => fileSubjectOf(args),
      { alone: true },
    ),
    act(
      'attachment_remove',
      'Take a file off a work item, area, idea, project or product. The file itself is kept; file_remove deletes one attached to nothing.',
      inputs.attachment_remove,
      async (caller, args, viewer) => {
        const subject = fileSubjectOf(args);
        const result = await getSubjectAttachmentService().remove(
          {
            ...writeOf(caller, args),
            subject,
          },
          viewer,
        );
        return reversible(result, 'attachment_add', {
          customerId: args.customerId,
          ...fileArgsOf(subject),
          fileId: args.fileId,
        });
      },
      (args) => fileSubjectOf(args),
      { alone: true },
    ),
    act(
      'attachment_move',
      'Move an attached file from one work item, area, idea, project or product to another (`toKind` and the matching `to…Id`).',
      inputs.attachment_move,
      async (caller, args, viewer) => {
        const subject = fileSubjectOf(args);
        const destination = fileDestinationOf(args);
        await requireReadableFile(getAttachmentAccess(), args.customerId, args.fileId, viewer);
        const held = await rememberBefore(caller, args, async () => {
          const files = await getAttachments().ofOwner(destination);
          return files.some((file) => file.id === args.fileId);
        });
        const result = await getSubjectAttachmentService().move(
          {
            ...writeOf(caller, args),
            subject,
            toSubject: destination,
          },
          viewer,
        );
        if (held)
          return reversible(result, 'attachment_add', {
            customerId: args.customerId,
            ...fileArgsOf(subject),
            fileId: args.fileId,
          });
        return reversible(result, 'attachment_move', {
          customerId: args.customerId,
          ...fileArgsOf(destination),
          fileId: args.fileId,
          ...fileDestinationArgsOf(subject),
        });
      },
      (args) => fileSubjectOf(args),
      { alone: true },
    ),
  ];
}
