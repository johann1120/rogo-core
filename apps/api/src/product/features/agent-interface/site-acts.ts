import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import { siteProductAccess } from '../../../organization/core/ports/SiteCallers.port.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getAttachments,
  inConversation,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import type { SiteWorkPlace } from '../../core/site/site-requests.js';
import {
  getSiteWrites,
  type SiteFileTarget,
  type SiteWriter,
} from '../../core/site/site-writes.js';
import { ProductError } from '../../core/subjects/errors.js';
import { act, personOf, reversible } from './common.js';

const unavailable = () => new ProductError('NOT_FOUND', 'Not found');

async function siteWriterOf(
  caller: ToolCaller,
  customerId: string,
  productId: string,
): Promise<{ place: SiteWorkPlace; writer: SiteWriter }> {
  const sub = personOf(caller);
  const subject = parseSiteSubject(sub);
  if (!subject) throw unavailable();
  const site = { id: subject.siteId, customerId };
  const scope = await siteProductAccess(sub, site, productId, 'work.edit');
  if (scope.status !== 200) throw unavailable();
  return {
    place: scope.place,
    writer: { ...subject, actor: { kind: 'person', sub, site, personId: subject.personId } },
  };
}

async function conversationFile(caller: ToolCaller, customerId: string, fileId: string) {
  if (caller.kind !== 'person_via_model' || caller.way !== 'conversation') throw unavailable();
  const attachments = getAttachments();
  const [file, owners] = await Promise.all([attachments.get(fileId), attachments.ownersOf(fileId)]);
  if (file?.customerId !== customerId || !inConversation(owners, caller.conversationId, fileId))
    throw unavailable();
}

function targetOf(args: {
  toKind: 'request' | 'area';
  requestId?: string | undefined;
  areaId?: string | undefined;
}): SiteFileTarget {
  const id = args.toKind === 'area' ? args.areaId : args.requestId;
  if (id === undefined)
    throw new HttpError(
      400,
      'SUBJECT_REQUIRED',
      `Name the ${args.toKind === 'area' ? 'areaId' : 'requestId'}.`,
    );
  return { kind: args.toKind, id };
}

function fileSubject(args: {
  toKind: 'request' | 'area';
  requestId?: string | undefined;
  areaId?: string | undefined;
}) {
  const to = targetOf(args);
  return { kind: to.kind === 'area' ? ('area' as const) : ('work_item' as const), id: to.id };
}

function withoutOperation(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'opId'));
}

export function siteActs() {
  return [
    act(
      'site_file_attach',
      inputs.site_file_attach,
      async (caller, args) => {
        const { place, writer } = await siteWriterOf(caller, args.customerId, args.productId);
        await conversationFile(caller, args.customerId, args.conversationFileId);
        const done = await getSiteWrites().attachFile(
          place,
          writer,
          targetOf(args),
          args.conversationFileId,
          args.opId,
        );
        return reversible(
          { attached: true },
          done.added ? 'site_file_detach' : 'site_file_attach',
          withoutOperation(args),
        );
      },
      fileSubject,
    ),
    act(
      'site_file_detach',
      inputs.site_file_detach,
      async (caller, args) => {
        const { place, writer } = await siteWriterOf(caller, args.customerId, args.productId);
        await conversationFile(caller, args.customerId, args.conversationFileId);
        await getSiteWrites().detachFile(
          place,
          writer,
          targetOf(args),
          args.conversationFileId,
          args.opId,
        );
        return reversible({ detached: true }, 'site_file_attach', withoutOperation(args));
      },
      fileSubject,
    ),
    act(
      'site_note_add',
      inputs.site_note_add,
      async (caller, args) => {
        const { place, writer } = await siteWriterOf(caller, args.customerId, args.productId);
        const note = await getSiteWrites().addNote(place, writer, args.requestId, {
          opId: args.opId,
          text: args.text,
        });
        return reversible({ noteId: note.id }, 'site_note_remove', {
          customerId: args.customerId,
          productId: args.productId,
          requestId: args.requestId,
          requestNoteId: note.id,
          ...(args.destination !== undefined && { destination: args.destination }),
        });
      },
      (args) => ({ kind: 'work_item', id: args.requestId }),
    ),
    act(
      'site_note_remove',
      inputs.site_note_remove,
      async (caller, args) => {
        const { place, writer } = await siteWriterOf(caller, args.customerId, args.productId);
        const removed = await getSiteWrites().removeNote(
          place,
          writer,
          args.requestId,
          args.requestNoteId,
          args.opId,
        );
        if (removed === null) return { removed: false };
        return reversible({ removed: true }, 'site_note_add', {
          customerId: args.customerId,
          productId: args.productId,
          requestId: args.requestId,
          text: removed.text,
          ...(args.destination !== undefined && { destination: args.destination }),
        });
      },
      (args) => ({ kind: 'work_item', id: args.requestId }),
    ),
  ];
}
