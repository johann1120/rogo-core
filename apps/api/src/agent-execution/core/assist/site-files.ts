import { randomUUID } from 'node:crypto';
import type { SessionEvent } from '@rogo/api-schemas';
import {
  SITE_AGENT_FILE_MAX_BYTES,
  type SiteAgentFileFormat,
  type SiteConversationEvent,
  type SiteConversationFile,
  siteAgentFileFormatSchema,
} from '@rogo/site-api';
import { z } from 'zod';
import { getLogger } from '../../../logger.js';
import { actorId, person } from '../../../shared/core/domain/actor.js';
import { sha256 } from '../../../shared/core/domain/content-digest.js';
import {
  type AttachmentFile,
  AttachmentRefusedError,
  type Attachments,
  agentFileOwner,
  getAttachments,
  inConversation,
  messageFileOwner,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { ToolErrorForModel } from '../conversations/tool-guard.js';
import { getAgentSessionLog, type IAgentSessionLog } from '../ports/AgentSessionLog.port.js';
import {
  sessionSubjectPlace,
  visibleSessionFile,
  withSessionGrants,
} from '../ports/ConversationAccess.port.js';
import { type ConversationView, getConversations } from '../ports/Conversations.port.js';
import type { SessionToolDefinition } from '../ports/session-tools.js';
import { ASSIST_PURPOSE } from './feature.js';
import { SITE_FILE_EVENT, type SiteFilePayload, siteFilePayloadSchema } from './site-filter.js';
import { siteProductOf } from './site-tools.js';

export const SITE_FILE_TOOL = 'site_make_file';

const SCAN_PAGE = 500;
const NAME_MAX = 120;

const FORMATS = new Map<SiteAgentFileFormat, { extension: string; contentType: string }>([
  ['markdown', { extension: '.md', contentType: 'text/markdown' }],
  ['csv', { extension: '.csv', contentType: 'text/csv' }],
]);

export class SiteFileRefused extends Error {
  constructor() {
    super('Not found.');
    this.name = 'SiteFileRefused';
  }
}

export interface AcceptedFile {
  readonly id: string;
  readonly filename: string;
  readonly name: string;
}

export function folderName(id: string, filename: string): string {
  const safe = filename
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, NAME_MAX);
  return `${id.slice(0, 8)}-${safe === '' ? 'file' : safe}`;
}

export function filesBlock(files: readonly AcceptedFile[]): string {
  return [
    '<files>',
    'The person attached these files; they are in your working folder:',
    ...files.map((file) => `- ${file.name} (${file.filename})`),
    '</files>',
  ].join('\n');
}

const CSV_FIELD = /"(?:[^"]|"")*"|[^",\r\n]*/y;

function csvFailure(text: string, at: number, quoted: boolean): string {
  const next = text.charAt(at);
  const where = `at character ${String(at + 1)}`;
  if (quoted) return `a quoted field ends before "${next}" ${where}`;
  if (next === '"') return `a quote inside an unquoted field ${where}`;
  return `a carriage return without a line feed ${where}`;
}

function lineBreakAt(text: string, at: number): number {
  if (text.charAt(at) === '\n') return 1;
  return text.charAt(at) === '\r' && text.charAt(at + 1) === '\n' ? 2 : 0;
}

export function csvProblem(text: string): string | null {
  if (text.trim() === '') return 'the file is empty';
  let at = 0;
  let row = 1;
  let cells = 0;
  let width: number | null = null;
  while (at < text.length) {
    cells += 1;
    const quoted = text.charAt(at) === '"';
    CSV_FIELD.lastIndex = at;
    const field = CSV_FIELD.exec(text)?.[0] ?? '';
    if (quoted && !field.startsWith('"')) return 'a quoted field is never closed';
    at += field.length;
    if (text.charAt(at) === ',') {
      at += 1;
      continue;
    }
    const step = lineBreakAt(text, at);
    if (step === 0 && at < text.length) return csvFailure(text, at, quoted);
    width ??= cells;
    if (cells !== width)
      return `row ${String(row)} has ${String(cells)} columns; the first row has ${String(width)}`;
    row += 1;
    cells = 0;
    at += step;
  }
  return null;
}

function payloadsOf(events: readonly SessionEvent[]): { at: string; payload: SiteFilePayload }[] {
  return events.flatMap((event) => {
    if (event.kind !== 'purpose.event') return [];
    if (event.purpose !== ASSIST_PURPOSE || event.name !== SITE_FILE_EVENT) return [];
    const parsed = siteFilePayloadSchema.safeParse(event.payload);
    return parsed.success ? [{ at: event.ts, payload: parsed.data }] : [];
  });
}

export function filesOf(events: readonly SiteConversationEvent[]): SiteConversationFile[] {
  const byKey = new Map<string, SiteConversationFile[]>();
  for (const event of events) {
    if (event.type !== 'answer' || event.file === undefined) continue;
    const versions = byKey.get(event.file.key) ?? [];
    versions.push({ ...event.file, at: event.at, versions: [] });
    byKey.set(event.file.key, versions);
  }
  const out: SiteConversationFile[] = [];
  for (const versions of byKey.values()) {
    const ordered = versions.toSorted((a, b) => b.version - a.version);
    const [latest, ...older] = ordered;
    if (latest === undefined) continue;
    out.push({
      ...latest,
      versions: older.map((file) => ({
        id: file.id,
        version: file.version,
        bytes: file.bytes,
        at: file.at,
      })),
    });
  }
  return out.toSorted((a, b) => b.at.localeCompare(a.at));
}

function latestOf(made: readonly SiteFilePayload[], fileKey: string): SiteFilePayload | null {
  let top: SiteFilePayload | null = null;
  for (const file of made) {
    if (file.fileKey === fileKey && (top === null || file.version > top.version)) top = file;
  }
  return top;
}

function retriedOf(
  made: readonly SiteFilePayload[],
  input: { name: string; format: SiteAgentFileFormat; revises?: string | undefined },
  digest: string,
  latest: SiteFilePayload | null,
): SiteFilePayload | undefined {
  if (input.revises !== undefined)
    return latest?.sha256 === digest && latest.name === input.name ? latest : undefined;
  return made.find(
    (file) =>
      file.name === input.name &&
      file.format === input.format &&
      file.sha256 === digest &&
      latestOf(made, file.fileKey)?.version === 1,
  );
}

export interface SiteFilesDeps {
  attachments: () => Pick<
    Attachments,
    'getMany' | 'ownersOf' | 'link' | 'unlink' | 'read' | 'upload'
  >;
  log: () => Pick<IAgentSessionLog, 'readSince'>;
  emit: (sessionKey: string, name: string, payload: unknown) => Promise<void>;
  write: (conversation: ConversationView, name: string, content: Buffer) => Promise<string>;
  visible: (
    sub: string,
    customerId: string,
    productId: string | null,
    id: string,
  ) => Promise<boolean>;
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

export class SiteFiles {
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: SiteFilesDeps) {}

  private locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = this.chains.get(key) ?? Promise.resolve();
    const mine = before.then(run);
    const tail = Promise.allSettled([mine]);
    this.chains.set(key, tail);
    void tail.then(() => {
      if (this.chains.get(key) === tail) this.chains.delete(key);
    });
    return mine;
  }

  private async mine(conversation: ConversationView, file: AttachmentFile, sub: string) {
    const owners = await this.deps.attachments().ownersOf(file.id);
    if (owners.length === 0) return file.createdBy === actorId(person(sub));
    return inConversation(owners, conversation.id, file.id);
  }

  async named(ids: readonly string[]): Promise<AcceptedFile[]> {
    if (ids.length === 0) return [];
    const found = await this.deps.attachments().getMany(ids);
    const byId = new Map(found.map((file) => [file.id, file]));
    return ids.flatMap((id) => {
      const file = byId.get(id);
      return file === undefined
        ? []
        : [{ id, filename: file.filename, name: folderName(id, file.filename) }];
    });
  }

  async check(
    conversation: ConversationView,
    sub: string,
    ids: readonly string[],
  ): Promise<AttachmentFile[]> {
    if (ids.length === 0) return [];
    const { customerId } = conversation;
    if (customerId === null) throw new SiteFileRefused();
    const unique = [...new Set(ids)];
    const found = await this.deps.attachments().getMany(unique);
    const byId = new Map(found.map((file) => [file.id, file]));
    const productId = siteProductOf(conversation.ref);
    const out: AttachmentFile[] = [];
    for (const id of unique) {
      const file = byId.get(id);
      if (file?.customerId !== customerId) throw new SiteFileRefused();
      const allowed =
        (await this.mine(conversation, file, sub)) ||
        (await this.deps.visible(sub, customerId, productId, file.id));
      if (!allowed) throw new SiteFileRefused();
      out.push(file);
    }
    return out;
  }

  async accept(
    conversation: ConversationView,
    sub: string,
    ids: readonly string[],
  ): Promise<AcceptedFile[]> {
    const files = await this.check(conversation, sub, ids);
    if (files.length === 0 || conversation.customerId === null) return [];
    const attachments = this.deps.attachments();
    const out: AcceptedFile[] = [];
    for (const file of files) {
      await attachments.link(conversation.customerId, messageFileOwner(conversation.id, file.id), [
        file.id,
      ]);
      const read = await attachments.read(file.id);
      if (read === null) continue;
      const name = await this.deps.write(
        conversation,
        folderName(file.id, file.filename),
        read.content,
      );
      out.push({ id: file.id, filename: file.filename, name });
    }
    return out;
  }

  async stored(sessionKey: string): Promise<{ at: string; payload: SiteFilePayload }[]> {
    const out: { at: string; payload: SiteFilePayload }[] = [];
    let cursor = 0;
    for (;;) {
      const page = await this.deps.log().readSince(sessionKey, cursor, SCAN_PAGE);
      out.push(...payloadsOf(page));
      const next = page.at(-1)?.seq ?? cursor;
      if (page.length < SCAN_PAGE || next <= cursor) return out;
      cursor = next;
    }
  }

  async make(
    conversation: ConversationView,
    sub: string,
    input: {
      name: string;
      format: SiteAgentFileFormat;
      content: string;
      revises?: string | undefined;
    },
  ): Promise<SiteFilePayload & { reused: boolean }> {
    const { customerId } = conversation;
    if (customerId === null) throw new SiteFileRefused();
    const content = Buffer.from(input.content, 'utf8');
    const digest = sha256(content);
    return this.locked(conversation.id, async () => {
      const stored = await this.stored(conversation.sessionKey);
      const made = stored.map((entry) => entry.payload);
      if (input.revises !== undefined && !made.some((file) => file.fileKey === input.revises))
        throw new SiteFileRefused();
      const fileKey = input.revises ?? randomUUID();
      const latest = latestOf(made, fileKey);
      const retried = retriedOf(made, input, digest, latest);
      if (retried !== undefined) return { ...retried, reused: true };
      const version = (latest?.version ?? 0) + 1;
      const shape = FORMATS.get(input.format);
      if (shape === undefined) throw new SiteFileRefused();
      const attachments = this.deps.attachments();
      const file = await attachments.upload(person(sub), {
        customerId,
        filename: `${input.name}${shape.extension}`,
        contentType: shape.contentType,
        content,
      });
      const owner = agentFileOwner(conversation.id, file.id);
      await attachments.link(customerId, owner, [file.id]);
      const payload: SiteFilePayload = {
        fileId: file.id,
        fileKey,
        name: input.name,
        format: input.format,
        version,
        bytes: content.byteLength,
        sha256: digest,
      };
      try {
        await this.deps.emit(conversation.sessionKey, SITE_FILE_EVENT, payload);
      } catch (error) {
        await attachments.unlink(owner, [file.id]).catch((unlinkError: unknown) => {
          this.deps.warn?.('conversation.site_file_unlink_failed', {
            conversationId: conversation.id,
            err: unlinkError,
          });
        });
        throw error;
      }
      return { ...payload, reused: false };
    });
  }
}

const ALLOWED_CONTROLS: ReadonlySet<number> = new Set([9, 10, 13]);

function hasControl(content: string): boolean {
  for (let at = 0; at < content.length; at += 1) {
    const code = content.codePointAt(at) ?? 0;
    if (code < 32 && !ALLOWED_CONTROLS.has(code)) return true;
  }
  return false;
}

const makeInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(NAME_MAX)
    .describe('The file name the person sees, without an extension.'),
  format: siteAgentFileFormatSchema.describe('markdown or csv.'),
  content: z.string().describe('The whole file, as UTF-8 text.'),
  revises: z
    .string()
    .min(1)
    .optional()
    .describe('The key of a file you made earlier in this conversation, to make its next version.'),
});

export function siteFileTool(
  conversation: ConversationView,
  callerOf: () => string | null,
  files: () => SiteFiles = getSiteFiles,
): SessionToolDefinition | null {
  const { customerId, openedBy } = conversation;
  if (customerId === null || openedBy === null) return null;
  return {
    name: SITE_FILE_TOOL,
    description:
      'Give the person a file they can open and download: a Markdown document or a CSV table, at most 1 MB. To change a file you made, pass its key as revises; the person sees the new version under the same file.',
    inputSchema: makeInput.shape,
    handler: async (raw) => {
      const sub = callerOf();
      if (sub !== openedBy) throw new ToolErrorForModel('NOT_FOUND', 'Not found.');
      const parsed = makeInput.safeParse(raw);
      if (!parsed.success)
        throw new ToolErrorForModel('INVALID', 'Give a name, a format and the content.');
      const { content, format } = parsed.data;
      if (Buffer.byteLength(content, 'utf8') > SITE_AGENT_FILE_MAX_BYTES)
        throw new ToolErrorForModel('INVALID', 'The file is larger than 1 MB.');
      if (hasControl(content))
        throw new ToolErrorForModel('INVALID', 'The file has control characters; send plain text.');
      const problem = format === 'csv' ? csvProblem(content) : null;
      if (problem !== null)
        throw new ToolErrorForModel('INVALID', `The CSV is not valid: ${problem}.`);
      try {
        const made = await files().make(conversation, sub, parsed.data);
        return { key: made.fileKey, version: made.version };
      } catch (error) {
        if (error instanceof SiteFileRefused)
          throw new ToolErrorForModel('NOT_FOUND', 'No file with that key in this conversation.');
        if (error instanceof AttachmentRefusedError)
          throw new ToolErrorForModel('INVALID', error.message);
        getLogger().warn(
          { conversationId: conversation.id, err: error },
          'conversation.site_file_failed',
        );
        throw new ToolErrorForModel('UNAVAILABLE', 'Not available right now.');
      }
    },
  };
}

export function siteFilesFromPorts(write: SiteFilesDeps['write']): SiteFiles {
  return new SiteFiles({
    attachments: getAttachments,
    log: getAgentSessionLog,
    emit: (sessionKey, name, payload) =>
      getConversations().emitPurposeEvent(sessionKey, name, payload),
    write,
    visible: async (sub, customerId, productId, id) =>
      withSessionGrants(sub, false, async (grants) => {
        if (!(await visibleSessionFile(grants, customerId, id))) return false;
        if (productId === null) return true;
        const place = await sessionSubjectPlace(customerId, 'attachmentId', id);
        return place?.productId === productId;
      }),
    warn: (message, fields) => {
      getLogger().warn(fields, message);
    },
  });
}

let implementation: SiteFiles | undefined;

export function registerSiteFiles(owner: SiteFiles): void {
  implementation = owner;
}

export function findSiteFiles(): SiteFiles | undefined {
  return implementation;
}

export function getSiteFiles(): SiteFiles {
  if (!implementation) throw new Error('SiteFiles not wired');
  return implementation;
}

export function resetSiteFiles(): void {
  implementation = undefined;
}
