import { randomUUID } from 'node:crypto';
import { type FileHandle, open, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { attachmentWireSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import { sha256 } from '../../../../../shared/core/domain/content-digest.js';
import { type BridgeTool, BridgeToolError, type Upstream } from '../bridge.js';
import { localFile } from './local-files.js';

const ATTACHMENTS_PATH = '/api/attachments';
const LEFT_OUT_SHOWN = 50;

const uploadInput = z.object({
  customerId: z.uuid().describe('The customer the file is for.'),
  path: z
    .string()
    .min(1)
    .optional()
    .describe('A file or a folder on this computer, by its full path. A folder is sent as a zip.'),
  text: z.string().min(1).optional().describe('Text you wrote, instead of `path`.'),
  filename: z.string().min(1).max(255).optional().describe('The name of the file `text` becomes.'),
  opId: z.string().min(1).max(200).optional().describe('Repeat it to retry an upload of `text`.'),
});
const downloadInput = z.object({
  customerId: z.uuid(),
  fileId: z.uuid(),
  path: z
    .string()
    .min(1)
    .describe('Where to save it on this computer: a full path, or an existing folder.'),
});

const refusalSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

function parsed<T>(schema: z.ZodType<T>, args: Record<string, unknown>): T {
  const result = schema.safeParse(args);
  if (result.success) return result.data;
  throw new BridgeToolError('VALIDATION_FAILED', z.prettifyError(result.error));
}

const inputSchemaOf = (schema: z.ZodObject): BridgeTool['inputSchema'] =>
  z.toJSONSchema(schema, { io: 'input' }) as BridgeTool['inputSchema'];

async function refusalOf(response: Response): Promise<BridgeToolError> {
  const text = await response.text();
  try {
    const { error } = refusalSchema.parse(JSON.parse(text));
    return new BridgeToolError(error.code, error.message);
  } catch (error) {
    const refusal = new BridgeToolError(
      'UNAVAILABLE',
      `The api answered ${String(response.status)}.`,
    );
    refusal.cause = error;
    return refusal;
  }
}

async function uploadPath(
  customerId: string,
  named: string,
  filename: string | undefined,
  upstream: Upstream,
): Promise<string> {
  const local = await localFile(named);
  const query = new URLSearchParams({
    customerId,
    filename: filename ?? local.filename,
    contentType: local.contentType,
  });
  const response = await upstream.request(`${ATTACHMENTS_PATH}?${query.toString()}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(local.content),
  });
  if (!response.ok) throw await refusalOf(response);
  const { data } = z.object({ data: attachmentWireSchema }).parse(await response.json());
  const more = local.leftOut.length - LEFT_OUT_SHOWN;
  return JSON.stringify({
    file: {
      id: data.id,
      filename: data.filename,
      contentType: data.contentType,
      bytes: data.bytes,
    },
    filesIncluded: local.included,
    leftOut: local.leftOut.slice(0, LEFT_OUT_SHOWN),
    ...(more > 0 && { leftOutMore: more }),
    says: 'Uploaded, attached to nothing yet: it is deleted after a day unless you attach it. Name its id in `attachmentIds` when you create, edit or propose a work item, or use attachment_add.',
  });
}

const fileUpload: BridgeTool = {
  name: 'file_upload',
  description:
    'Upload a file to attach to a request: `path`, a file or a folder on this computer (a folder is sent as a zip, without .git, node_modules, build output, links, and environment or key files; the answer lists what was left out), or `text` you wrote with a `filename`. Its contents never pass through you when you name a `path`. Answers the file’s id.',
  inputSchema: inputSchemaOf(uploadInput),
  run: async (args, upstream) => {
    const { customerId, path: named, text, filename, opId } = parsed(uploadInput, args);
    if ((named === undefined) === (text === undefined))
      throw new BridgeToolError('VALIDATION_FAILED', 'Name either `path` or `text`.');
    if (named !== undefined) return uploadPath(customerId, named, filename, upstream);
    if (filename === undefined)
      throw new BridgeToolError('VALIDATION_FAILED', '`text` needs a `filename`.');
    const answer = await upstream.call('file_upload', {
      customerId,
      text,
      filename,
      opId: opId ?? randomUUID(),
    });
    return JSON.stringify(answer);
  },
};

function nameFrom(response: Response): string {
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(
    response.headers.get('content-disposition') ?? '',
  )?.[1];
  const name = path.basename(decodeURIComponent(encoded ?? '').replaceAll('\\', '/'));
  return name === '' || name === '.' || name === '..' ? 'attachment' : name;
}

async function isFolder(target: string): Promise<boolean> {
  try {
    const stats = await stat(target);
    return stats.isDirectory();
  } catch {
    // silent-catch-ok: nothing there yet is the usual case, and the save says when it cannot write
    return false;
  }
}

async function openNew(target: string): Promise<FileHandle> {
  try {
    return await open(target, 'wx');
  } catch (error) {
    const { code } = error as { code?: string };
    if (code === 'EEXIST')
      throw new BridgeToolError('EXISTS', `${target} is there already. Name another path.`);
    throw new BridgeToolError('NOT_SAVED', `${target} cannot be written (${code ?? 'unknown'}).`);
  }
}

async function saveNew(target: string, content: Buffer): Promise<void> {
  const handle = await openNew(target);
  try {
    await handle.writeFile(content);
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  } finally {
    await handle.close();
  }
}

const fileDownload: BridgeTool = {
  name: 'file_download',
  description:
    'Save an attached file on this computer exactly as it was uploaded, a PDF or an Office file included. Never replaces a file that is already there.',
  inputSchema: inputSchemaOf(downloadInput),
  run: async (args, upstream) => {
    const { customerId, fileId, path: named } = parsed(downloadInput, args);
    if (!path.isAbsolute(named))
      throw new BridgeToolError('VALIDATION_FAILED', '`path` is the full path, from the root.');
    const query = new URLSearchParams({ customerId });
    const response = await upstream.request(`${ATTACHMENTS_PATH}/${fileId}?${query.toString()}`);
    if (!response.ok) throw await refusalOf(response);
    const content = Buffer.from(await response.arrayBuffer());
    const digest = Buffer.from(sha256(content), 'hex').toString('base64');
    if (response.headers.get('repr-digest') !== `sha-256=:${digest}:`)
      throw new BridgeToolError(
        'DIGEST_MISMATCH',
        'The file did not arrive as it was stored, so nothing was saved. Try again.',
      );
    const target = (await isFolder(named))
      ? path.join(named, nameFrom(response))
      : path.resolve(named);
    await saveNew(target, content);
    return JSON.stringify({ savedTo: target, bytes: content.byteLength });
  },
};

export const FILE_TOOLS: readonly BridgeTool[] = [fileUpload, fileDownload];
