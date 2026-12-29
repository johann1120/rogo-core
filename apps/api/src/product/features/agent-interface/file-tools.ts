import {
  PRODUCT_ACT_INPUTS as acts,
  attachmentTypeOf,
  PRODUCT_READ_INPUTS as reads,
} from '@rogo/api-schemas';
import type { z } from 'zod';
import { SessionToolImage } from '../../../agent-execution/core/ports/session-tools.js';
import type { CatalogTool } from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { catalogTool } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ToolCaller } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAttachmentAccess } from '../../../work-tracking/core/ports/AttachmentAccess.port.js';
import { getAttachmentContent } from '../../../work-tracking/core/ports/AttachmentContent.port.js';
import {
  type AttachmentFile,
  type AttachmentOwner,
  getAttachments,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { getProductReceipts } from '../../core/ports/ProductReceipts.port.js';
import { requireReadableFile } from '../../core/subject-files/file-subjects.js';
import { ProductError } from '../../core/subjects/errors.js';
import { act, personOf } from './common.js';
import { fileSubjectOf } from './file-args.js';

const READ = { effect: 'read' as const, card: false, callers: 'any' as const };

const aboutFile = ({ id, filename, contentType, bytes, createdAt }: AttachmentFile) => ({
  id,
  filename,
  contentType,
  bytes,
  createdAt: createdAt.toISOString(),
});

function listedOwner(args: z.infer<typeof reads.file_list>): AttachmentOwner {
  const { subjectKind } = args;
  if (subjectKind !== 'change_request') return fileSubjectOf({ ...args, subjectKind });
  if (args.changeRequestId === undefined)
    throw new HttpError(400, 'SUBJECT_REQUIRED', 'Name the changeRequestId.');
  return { kind: 'change_request', id: args.changeRequestId };
}

async function listFiles(
  _caller: ToolCaller,
  args: z.infer<typeof reads.file_list>,
  viewer: Viewer,
) {
  const files = await getAttachmentAccess().ofOwner(args.customerId, listedOwner(args), viewer);
  if (files === null) throw new ProductError('NOT_FOUND', 'Not found');
  return { files: files.map((file) => aboutFile(file)) };
}

async function readFile(
  _caller: ToolCaller,
  { customerId, fileId, path, offset }: z.infer<typeof reads.file_read>,
  viewer: Viewer,
) {
  await requireReadableFile(getAttachmentAccess(), customerId, fileId, viewer);
  const read = await getAttachments().read(fileId);
  if (read === null) throw new ProductError('NOT_FOUND', 'Attachment not found');
  const view = await getAttachmentContent().view(read, {
    ...(path !== undefined && { path }),
    ...(offset !== undefined && { offset }),
  });
  if (view.kind === 'picture')
    return new SessionToolImage(view.name, view.content.toString('base64'), view.contentType);
  const { kind, name, contentType, bytes } = view;
  const about = { fileId, kind, name, contentType, bytes };
  if (view.kind === 'text') return { ...about, ...view.page };
  if (view.kind === 'archive')
    return { ...about, files: view.files, says: 'Read one of these with `path`.' };
  return {
    ...about,
    says: 'This file cannot be shown as text or a picture. In your editor, save it with file_download.',
  };
}

async function uploadText(caller: ToolCaller, args: z.infer<typeof acts.file_upload>) {
  const { customerId, opId, filename, text } = args;
  const by = personOf(caller);
  const content = Buffer.from(text, 'utf8');
  const write = { customerId, opId, by, context: { filename, sha256: sha256(content) } };
  const receipts = getProductReceipts();
  const prior = await receipts.get(customerId, opId);
  if (prior !== null) return receipts.remember(write, prior.answer);
  const file = await getAttachments().upload(
    { kind: 'person', sub: by },
    { customerId, filename, contentType: attachmentTypeOf(filename) ?? 'text/plain', content },
  );
  return receipts.remember(write, {
    file: aboutFile(file),
    says: 'Uploaded, attached to nothing yet: it is deleted after a day unless you attach it. Name its id in `attachmentIds` when you create, edit or propose a work item, or use attachment_add.',
  });
}

async function removeFile(
  caller: ToolCaller,
  { customerId, fileId, opId }: z.infer<typeof acts.file_remove>,
  viewer: Viewer,
) {
  const write = { customerId, opId, by: personOf(caller), context: { fileId } };
  const receipts = getProductReceipts();
  const prior = await receipts.get(customerId, opId);
  if (prior !== null) return receipts.remember(write, prior.answer);
  await requireReadableFile(getAttachmentAccess(), customerId, fileId, viewer);
  await getAttachments().remove(fileId);
  return receipts.remember(write, { removed: fileId });
}

export function fileReads(): CatalogTool[] {
  return [
    catalogTool(
      'file_list',
      READ,
      {
        description:
          'The files attached to a work item, an idea, an area, a project, a product or a change request: id, name, type and size of each.',
        run: listFiles,
      },
      reads.file_list,
    ),
    catalogTool(
      'file_read',
      READ,
      {
        description:
          'Read an attached file: text in parts (`offset` reads on from `nextOffset`), a picture as a picture, a zip as the list of what is in it, and with `path` one file inside the zip.',
        run: readFile,
      },
      reads.file_read,
    ),
  ];
}

const ofCustomer = (args: { customerId: string }) => ({
  kind: 'customer' as const,
  id: args.customerId,
});

export function fileActs() {
  return [
    act(
      'file_upload',
      'Upload text you wrote as a file, to attach to a request: `text` with a `filename`. For a file or a folder on the person’s computer, use `path` in their editor instead. Answers the file’s id.',
      acts.file_upload,
      uploadText,
      ofCustomer,
      {
        describe: ({ filename }) => `Upload ${filename}.`,
      },
    ),
    act(
      'file_remove',
      'Delete an uploaded file that is attached to nothing. An attached one is refused: take it off with attachment_remove first.',
      acts.file_remove,
      removeFile,
      ofCustomer,
      {
        describe: () => 'Delete an uploaded file attached to nothing.',
      },
    ),
  ];
}
