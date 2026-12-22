import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';
import { getDescriptionService } from '../../core/descriptions/DescriptionService.js';
import { getNoteService } from '../../core/notes/NoteService.js';
import { getDescriptionStore } from '../../core/ports/DescriptionStore.port.js';
import { getNoteStore } from '../../core/ports/NoteStore.port.js';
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

export function contentActs() {
  return [
    act(
      'description_edit',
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
      true,
    ),
    act(
      'description_restore',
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
      true,
    ),
    act(
      'note_add',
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
      true,
    ),
    act(
      'note_edit',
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
      true,
    ),
    act(
      'note_delete',
      inputs.note_delete,
      (caller, args, viewer) =>
        getNoteService().delete({ ...writeOf(caller, args), id: args.noteId }, viewer, refOf(args)),
      (args) => refOf(args),
      false,
      'note.delete',
    ),
    act(
      'note_move',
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
      true,
    ),
    act(
      'attachment_add',
      inputs.attachment_add,
      async (caller, args, viewer) => {
        const subject = refOf(args);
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
        return reversible(result, held ? 'attachment_add' : 'attachment_remove', {
          customerId: args.customerId,
          ...argsOf(subject),
          fileId: args.fileId,
        });
      },
      (args) => refOf(args),
      true,
    ),
    act(
      'attachment_remove',
      inputs.attachment_remove,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const result = await getSubjectAttachmentService().remove(
          {
            ...writeOf(caller, args),
            subject,
          },
          viewer,
        );
        return reversible(result, 'attachment_add', {
          customerId: args.customerId,
          ...argsOf(subject),
          fileId: args.fileId,
        });
      },
      (args) => refOf(args),
      true,
    ),
    act(
      'attachment_move',
      inputs.attachment_move,
      async (caller, args, viewer) => {
        const subject = refOf(args);
        const destination = destinationOf(args);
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
            ...argsOf(subject),
            fileId: args.fileId,
          });
        return reversible(result, 'attachment_move', {
          customerId: args.customerId,
          ...argsOf(destination),
          fileId: args.fileId,
          toKind: subject.kind,
          [`to${subject.kind.charAt(0).toUpperCase()}${subject.kind.slice(1)}Id`]: subject.id,
        });
      },
      (args) => refOf(args),
      true,
    ),
  ];
}
