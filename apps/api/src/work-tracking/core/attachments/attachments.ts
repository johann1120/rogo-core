// Attachments (_plans/target-chat-and-attachments.md, phase 1): the checks on what is uploaded, the
// links, and the sweep of what nothing references (`_rogo/architecture/attachments.md`).
//
// An upload is refused unless it is one of the allowed types, at most ATTACHMENT_MAX_BYTES, and —
// for an image or a PDF — starts with that type's magic bytes; text must be UTF-8 with no NUL. A
// declared type the browser could not name (`application/octet-stream`, empty) is read from the
// filename's extension. The filename is metadata only: the bytes live under the server-minted id.

import { randomUUID } from 'node:crypto';

import {
  ATTACHMENT_CONTENT_TYPES,
  ATTACHMENT_GENERATED_MAX_BYTES,
  ATTACHMENT_GENERATED_TYPES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_PER_OWNER,
  ATTACHMENT_MOCKUP_MAX_BYTES,
  type AttachmentContentType,
  type AttachmentStoredContentType,
} from '@rogo/api-schemas';
import type { Logger } from 'pino';

import { actorId, type PersonActor } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  type AttachmentFile,
  type AttachmentOwner,
  AttachmentRefusedError,
  type AttachmentSweepResult,
  type Attachments,
  type AttachmentUpload,
  type LinkedAttachmentFile,
} from '../ports/Attachments.port.js';
import type { AttachmentStore } from './ports/AttachmentStore.port.js';

// Longer than any pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 5 * 60_000;
const SWEEP_BATCH = 200;
// Bytes with no row younger than this may be an upload between its two writes.
const ORPHAN_GRACE_MS = 60 * 60_000;

const BY_EXTENSION: Record<string, AttachmentContentType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  html: 'text/html',
  log: 'text/x-log',
  json: 'application/json',
  ndjson: 'application/x-ndjson',
  jsonl: 'application/x-ndjson',
};

const isZip = (b: Buffer) => b.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'));

const MAGIC: Partial<Record<AttachmentStoredContentType, (head: Buffer) => boolean>> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': isZip,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': isZip,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  'image/gif': (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')),
  'image/webp': (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

const TEXT_TYPES: ReadonlySet<string> = new Set<AttachmentContentType>([
  'text/plain',
  'text/markdown',
  'text/html',
  'text/csv',
  'text/x-log',
  'application/json',
  'application/x-ndjson',
]);

function isAllowed(type: string): type is AttachmentContentType {
  return (ATTACHMENT_CONTENT_TYPES as readonly string[]).includes(type);
}

function isGenerated(type: string): type is AttachmentStoredContentType {
  return isAllowed(type) || (ATTACHMENT_GENERATED_TYPES as readonly string[]).includes(type);
}

interface UploadRules {
  allowed: (type: string) => type is AttachmentStoredContentType;
  htmlMax: number;
  htmlLabel: string;
}

const ORDINARY: UploadRules = {
  allowed: isAllowed,
  htmlMax: ATTACHMENT_MOCKUP_MAX_BYTES,
  htmlLabel: 'An HTML mockup',
};
const GENERATED: UploadRules = {
  allowed: isGenerated,
  htmlMax: ATTACHMENT_GENERATED_MAX_BYTES,
  htmlLabel: 'A rendered HTML document',
};

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase();
}

// The type the upload is checked as: the declared one without its parameters, or the
// extension's when the browser could not name one.
export function contentTypeOf(declared: string, filename: string): string {
  const bare = (declared.split(';')[0] ?? '').trim().toLowerCase();
  if (bare !== '' && bare !== 'application/octet-stream') return bare;
  return BY_EXTENSION[extensionOf(filename)] ?? bare;
}

// The last path segment, no control characters, at most 255 characters.
export function safeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).at(-1) ?? '';
  let printable = '';
  for (let n = 0; n < base.length; n += 1) {
    const code = base.codePointAt(n) ?? 0;
    if (code > 31 && code !== 127) printable += base.charAt(n);
  }
  const clean = printable.trim().slice(0, 255);
  return clean === '' || clean === '.' || clean === '..' ? 'attachment' : clean;
}

function isText(content: Buffer): boolean {
  if (content.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return true;
  } catch {
    // silent-catch-ok: not UTF-8 is the answer, not a failure
    return false;
  }
}

export interface AttachmentsDeps {
  store: AttachmentStore;
  // How long a file nothing links to is kept.
  retentionHours: number;
  logger?: Pick<Logger, 'info' | 'warn'>;
  now?: () => Date;
  holder?: string;
}

export class AttachmentsService implements Attachments {
  private readonly now: () => Date;
  private readonly holder: string;

  constructor(private readonly deps: AttachmentsDeps) {
    this.now = deps.now ?? (() => new Date());
    this.holder = deps.holder ?? randomUUID();
  }

  upload(by: PersonActor, upload: AttachmentUpload): Promise<AttachmentFile> {
    return this.checkedUpload(by, upload, ORDINARY);
  }

  uploadGenerated(by: PersonActor, upload: AttachmentUpload): Promise<AttachmentFile> {
    return this.checkedUpload(by, upload, GENERATED);
  }

  private async checkedUpload(
    by: PersonActor,
    upload: AttachmentUpload,
    rules: UploadRules,
  ): Promise<AttachmentFile> {
    const filename = safeFilename(upload.filename);
    const { content } = upload;
    if (content.byteLength === 0) {
      throw new AttachmentRefusedError('EMPTY', 'The file is empty.');
    }
    if (content.byteLength > ATTACHMENT_MAX_BYTES) {
      throw new AttachmentRefusedError(
        'TOO_LARGE',
        `The file is ${String(content.byteLength)} bytes; the limit is ${String(ATTACHMENT_MAX_BYTES)}.`,
      );
    }
    const contentType = contentTypeOf(upload.contentType, filename);
    if (!rules.allowed(contentType)) {
      throw new AttachmentRefusedError(
        'UNSUPPORTED_TYPE',
        `A file of type "${contentType || 'unknown'}" cannot be attached.`,
      );
    }
    if (contentType === 'text/html' && content.byteLength > rules.htmlMax) {
      throw new AttachmentRefusedError(
        'TOO_LARGE',
        `${rules.htmlLabel} is at most ${String(rules.htmlMax)} bytes.`,
      );
    }
    // eslint-disable-next-line security/detect-object-injection -- an allowed type, checked above
    const magic = MAGIC[contentType];
    if (magic !== undefined && !magic(content)) {
      throw new AttachmentRefusedError(
        'CONTENT_MISMATCH',
        `The file is not the ${contentType} it says it is.`,
      );
    }
    if (TEXT_TYPES.has(contentType) && !isText(content)) {
      throw new AttachmentRefusedError('CONTENT_MISMATCH', 'The file is not UTF-8 text.');
    }
    return this.deps.store.create(
      {
        id: randomUUID(),
        customerId: upload.customerId,
        filename,
        contentType,
        bytes: content.byteLength,
        sha256: sha256(content),
        createdBy: actorId(by),
      },
      content,
    );
  }

  get(id: string): Promise<AttachmentFile | null> {
    return this.deps.store.get(id);
  }

  getMany(ids: readonly string[]): Promise<AttachmentFile[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.deps.store.getMany([...new Set(ids)]);
  }

  async read(id: string): Promise<{ file: AttachmentFile; content: Buffer } | null> {
    const file = await this.deps.store.get(id);
    if (file === null) return null;
    const content = await this.deps.store.content(id);
    return content === null ? null : { file, content };
  }

  ownersOf(id: string): Promise<AttachmentOwner[]> {
    return this.deps.store.ownersOf(id);
  }

  ofOwner(owner: AttachmentOwner): Promise<LinkedAttachmentFile[]> {
    return this.deps.store.ofOwner(owner);
  }

  async link(customerId: string, owner: AttachmentOwner, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const outcome = await this.deps.store.link(customerId, owner, ids, ATTACHMENT_MAX_PER_OWNER);
    if (outcome.ok) return;
    if ('missing' in outcome) {
      throw new AttachmentRefusedError(
        'NOT_FOUND',
        outcome.missing.length === 1
          ? 'That attachment is not one of the customer’s.'
          : 'Those attachments are not the customer’s.',
        outcome.missing,
      );
    }
    throw new AttachmentRefusedError(
      'TOO_MANY',
      `At most ${String(ATTACHMENT_MAX_PER_OWNER)} files can be attached; this would be ${String(outcome.tooMany)}.`,
    );
  }

  unlink(owner: AttachmentOwner, ids?: readonly string[]): Promise<void> {
    return this.deps.store.unlink(owner, ids, this.now());
  }

  async remove(id: string): Promise<void> {
    const outcome = await this.deps.store.remove(id);
    if (outcome === 'missing')
      throw new AttachmentRefusedError('NOT_FOUND', `No attachment ${id}.`);
    if (outcome === 'linked') {
      throw new AttachmentRefusedError(
        'LINKED',
        'The file belongs to something; remove it there first.',
      );
    }
  }

  async sweep(): Promise<AttachmentSweepResult | null> {
    const { store } = this.deps;
    if (!(await store.takeLease(this.holder, LEASE_MS))) return null;
    try {
      await store.migrateLegacyContent(SWEEP_BATCH);
      const now = this.now().getTime();
      const before = new Date(now - this.deps.retentionHours * 60 * 60_000);
      let removed = 0;
      for (const id of await store.unreferencedBefore(before, SWEEP_BATCH)) {
        // A link made since the read keeps it: `remove` deletes only a file with none.
        if ((await store.remove(id)) === 'removed') removed += 1;
      }
      const orphanIds = await store.orphanContent(new Date(now - ORPHAN_GRACE_MS));
      for (const id of orphanIds) await store.removeContent(id);
      const blobsRemoved = await store.collectOrphanBlobs(new Date(now - ORPHAN_GRACE_MS));
      const result = { removed, orphans: orphanIds.length + blobsRemoved };
      if (removed + result.orphans > 0) this.deps.logger?.info(result, 'attachments.swept');
      return result;
    } finally {
      await store.releaseLease(this.holder);
    }
  }
}
