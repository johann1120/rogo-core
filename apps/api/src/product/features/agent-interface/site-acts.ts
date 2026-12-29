import { PRODUCT_ACT_INPUTS as inputs } from '@rogo/api-schemas';
import type { SiteControlName } from '@rogo/site-api';
import type { z } from 'zod';
import { siteProductAccess } from '../../../organization/core/ports/SiteCallers.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import type { Permission } from '../../../shared/core/domain/permission.js';
import { parseSiteSubject } from '../../../shared/core/domain/site-subject.js';
import { inConversation as calledInConversation } from '../../../shared/core/domain/tool-caller.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getAttachments,
  inConversation,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { ControlRefused, getRequestControls } from '../../core/site/request-controls.js';
import type { SiteWorkPlace } from '../../core/site/site-requests.js';
import { getSiteWorkProposals } from '../../core/site/site-work-proposals.js';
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
  viewer: Viewer,
  permission: Permission = 'work.edit',
): Promise<{ place: SiteWorkPlace; writer: SiteWriter }> {
  const sub = personOf(caller);
  const subject = parseSiteSubject(sub);
  if (!subject) throw unavailable();
  const site = { id: subject.siteId, customerId };
  const scope = await siteProductAccess(viewer, site, productId, permission);
  if (scope.status !== 200) throw unavailable();
  return {
    place: scope.place,
    writer: { ...subject, actor: { kind: 'person', sub, site, personId: subject.personId } },
  };
}

async function conversationFile(caller: ToolCaller, customerId: string, fileId: string) {
  if (!calledInConversation(caller)) throw unavailable();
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

async function controlled<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof ControlRefused)) throw error;
    if (error.reason === 'not_found') throw unavailable();
    if (error.reason === 'stale_version')
      throw new HttpError(409, 'STALE', 'It changed since this was proposed. Read it again.');
    throw new HttpError(400, 'NOT_OFFERED', error.message);
  }
}

const INVERSE = new Map<SiteControlName, SiteControlName>([
  ['hold', 'resume'],
  ['resume', 'hold'],
]);

type ControlArgs = z.output<typeof inputs.site_request_start>;

const CONTROL_DESCRIPTIONS: Readonly<Record<SiteControlName, string>> = {
  start: 'Start the work on a request that waits to be started.',
  hold: 'Pause the work on a request; site_request_resume carries on.',
  resume: 'Carry on with the work on a request that is on hold.',
  cancel: 'Cancel a request and stop its work. The request is kept, as cancelled.',
  release: 'Let work that stopped for a person’s approval go on.',
  close: 'Mark a request as done once its work is merged.',
};

function controlAct(name: SiteControlName, description: string) {
  return act(
    `site_request_${name}`,
    description,
    inputs[`site_request_${name}`],
    async (caller, args: ControlArgs, viewer) => {
      const { place, writer } = await siteWriterOf(
        caller,
        args.customerId,
        args.productId,
        viewer,
        'work.control',
      );
      const done = await controlled(() =>
        getRequestControls().act(
          place,
          writer,
          args.requestId,
          name,
          {
            opId: args.opId,
            version: args.version,
          },
          viewer,
        ),
      );
      const result = { act: done.act, done: done.done };
      const inverse = INVERSE.get(name);
      if (inverse === undefined) return result;
      return reversible(result, `site_request_${inverse}`, {
        customerId: args.customerId,
        productId: args.productId,
        requestId: args.requestId,
        version: done.controls.version,
        ...(args.destination !== undefined && { destination: args.destination }),
      });
    },
    (args) => ({ kind: 'work_item', id: args.requestId }),
  );
}

function proposalSubject(args: { productId: string }) {
  return { kind: 'product' as const, id: args.productId };
}

export function siteActs() {
  return [
    ...(Object.entries(CONTROL_DESCRIPTIONS) as [SiteControlName, string][]).map(
      ([name, description]) => controlAct(name, description),
    ),
    act(
      'site_proposal_accept',
      'Accept a proposed request on a customer’s site, which files it as work. `projectId` says where it goes when the proposal names no project.',
      inputs.site_proposal_accept,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
          'work.control',
        );
        const accepted = await controlled(() =>
          getSiteWorkProposals().accept(
            place,
            writer,
            args.proposalId,
            {
              opId: args.opId,
              ...(args.projectId !== undefined && { projectId: args.projectId }),
            },
            viewer,
          ),
        );
        return { status: accepted.status, workItem: accepted.workItem };
      },
      proposalSubject,
    ),
    act(
      'site_proposal_decline',
      'Decline a proposed request on a customer’s site, with an optional reason.',
      inputs.site_proposal_decline,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
          'work.control',
        );
        const declined = await controlled(() =>
          getSiteWorkProposals().decline(
            place,
            writer,
            args.proposalId,
            {
              opId: args.opId,
              ...(args.reason !== undefined && { reason: args.reason }),
            },
            viewer,
          ),
        );
        return { status: declined.status };
      },
      proposalSubject,
    ),
    act(
      'site_file_attach',
      'Attach a file from this conversation to a request or an area (`toKind`).',
      inputs.site_file_attach,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
        );
        await conversationFile(caller, args.customerId, args.conversationFileId);
        const done = await getSiteWrites().attachFile(
          place,
          writer,
          targetOf(args),
          args.conversationFileId,
          args.opId,
          viewer,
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
      'Take a file from this conversation off a request or an area (`toKind`).',
      inputs.site_file_detach,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
        );
        await conversationFile(caller, args.customerId, args.conversationFileId);
        await getSiteWrites().detachFile(
          place,
          writer,
          targetOf(args),
          args.conversationFileId,
          args.opId,
          viewer,
        );
        return reversible({ detached: true }, 'site_file_attach', withoutOperation(args));
      },
      fileSubject,
    ),
    act(
      'site_note_add',
      'Add a note to a request, for the people working on it.',
      inputs.site_note_add,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
        );
        const note = await getSiteWrites().addNote(
          place,
          writer,
          args.requestId,
          {
            opId: args.opId,
            text: args.text,
          },
          viewer,
        );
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
      'Remove a note from a request.',
      inputs.site_note_remove,
      async (caller, args, viewer) => {
        const { place, writer } = await siteWriterOf(
          caller,
          args.customerId,
          args.productId,
          viewer,
        );
        const removed = await getSiteWrites().removeNote(
          place,
          writer,
          args.requestId,
          args.requestNoteId,
          args.opId,
          viewer,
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
