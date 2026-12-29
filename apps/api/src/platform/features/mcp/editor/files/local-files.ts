import { constants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';

import {
  ATTACHMENT_ARCHIVE_MAX_BYTES,
  ATTACHMENT_ARCHIVE_MAX_FILES,
  ATTACHMENT_ARCHIVE_TYPE,
  ATTACHMENT_MAX_BYTES,
  attachmentTypeOf,
} from '@rogo/api-schemas';
import { ZipFile } from 'yazl';

import { BridgeToolError } from '../bridge.js';

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
]);
const SECRET_FOLDERS: ReadonlySet<string> = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  'secrets',
]);
const SECRET_FILES: ReadonlySet<string> = new Set([
  '.npmrc',
  '.netrc',
  '.pgpass',
  '.htpasswd',
  '.git-credentials',
  '.pypirc',
  'credentials',
  'credentials.json',
  'auth.json',
  'service-account.json',
]);
const SECRET_ENDINGS = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.p8',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ppk',
] as const;

export interface LocalFile {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Buffer;
  readonly included: number;
  readonly leftOut: readonly string[];
}

function secretFile(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('.env') ||
    /^id_(rsa|dsa|ecdsa|ed25519)/.test(lower) ||
    SECRET_FILES.has(lower) ||
    SECRET_ENDINGS.some((ending) => lower.endsWith(ending))
  );
}

function refuseSecret(target: string): void {
  const segments = target.split(path.sep).map((part) => part.toLowerCase());
  if (segments.some((part) => SECRET_FOLDERS.has(part)) || secretFile(path.basename(target)))
    throw new BridgeToolError(
      'SECRET_FILE',
      `${target} looks like a file of secrets (an environment or key file). It is never uploaded.`,
    );
}

const tooLarge = (what: string): BridgeToolError => new BridgeToolError('TOO_LARGE', what);

async function readRegular(file: string, most: number): Promise<Buffer | null> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) return null;
    const chunk = Buffer.alloc(64 * 1024);
    const parts: Buffer[] = [];
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
      if (bytesRead === 0) return Buffer.concat(parts);
      total += bytesRead;
      if (total > most) throw tooLarge(`${file} is over the limit of ${String(most)} bytes.`);
      parts.push(Buffer.from(chunk.subarray(0, bytesRead)));
    }
  } finally {
    await handle.close();
  }
}

interface Collected {
  readonly files: { path: string; content: Buffer }[];
  readonly leftOut: string[];
  bytes: number;
}

async function collect(root: string, folder: string, into: Collected): Promise<void> {
  const entries = await readdir(path.join(root, folder), { withFileTypes: true });
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const relative = path.posix.join(folder, entry.name);
    const lower = entry.name.toLowerCase();
    if (entry.isDirectory()) {
      if (SKIPPED_FOLDERS.has(lower) || SECRET_FOLDERS.has(lower))
        into.leftOut.push(`${relative}/`);
      else await collect(root, relative, into);
      continue;
    }
    if (!entry.isFile() || secretFile(entry.name)) {
      into.leftOut.push(relative);
      continue;
    }
    if (into.files.length === ATTACHMENT_ARCHIVE_MAX_FILES)
      throw tooLarge(
        `The folder holds more than ${String(ATTACHMENT_ARCHIVE_MAX_FILES)} files. Upload a smaller part of it.`,
      );
    const content = await readRegular(
      path.join(root, relative),
      ATTACHMENT_ARCHIVE_MAX_BYTES - into.bytes,
    );
    if (content === null) {
      into.leftOut.push(relative);
      continue;
    }
    into.bytes += content.byteLength;
    into.files.push({ path: relative, content });
  }
}

async function zipped(folder: string): Promise<LocalFile> {
  const found: Collected = { files: [], leftOut: [], bytes: 0 };
  await collect(folder, '', found);
  if (found.files.length === 0)
    throw new BridgeToolError('EMPTY', `${folder} holds nothing that can be uploaded.`);
  const zip = new ZipFile();
  for (const file of found.files) zip.addBuffer(file.content, file.path);
  zip.end();
  const content = await buffer(zip.outputStream);
  if (content.byteLength > ATTACHMENT_MAX_BYTES)
    throw tooLarge(
      `The folder is ${String(content.byteLength)} bytes zipped; the limit is ${String(ATTACHMENT_MAX_BYTES)}.`,
    );
  return {
    filename: `${path.basename(folder)}.zip`,
    contentType: ATTACHMENT_ARCHIVE_TYPE,
    content,
    included: found.files.length,
    leftOut: found.leftOut,
  };
}

function typeOf(filename: string, content: Buffer): string {
  const known = attachmentTypeOf(filename);
  if (known !== undefined) return known;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return content.includes(0) ? 'application/octet-stream' : 'text/plain';
  } catch {
    // silent-catch-ok: not UTF-8 is the answer, not a failure
    return 'application/octet-stream';
  }
}

async function statOf(target: string): Promise<Stats> {
  try {
    return await lstat(target);
  } catch {
    // silent-catch-ok: the refusal says it
    throw new BridgeToolError('NOT_FOUND', `There is no ${target} on this computer.`);
  }
}

export async function localFile(named: string): Promise<LocalFile> {
  if (!path.isAbsolute(named))
    throw new BridgeToolError('VALIDATION_FAILED', '`path` is the full path, from the root.');
  const target = path.resolve(named);
  refuseSecret(target);
  const stats = await statOf(target);
  if (stats.isSymbolicLink())
    throw new BridgeToolError('LINK', `${target} is a link. Name the file or folder itself.`);
  refuseSecret(await realpath(target));
  if (stats.isDirectory()) return zipped(target);
  const content = stats.isFile() ? await readRegular(target, ATTACHMENT_MAX_BYTES) : null;
  if (content === null)
    throw new BridgeToolError('VALIDATION_FAILED', `${target} is not a file or a folder.`);
  const filename = path.basename(target);
  return {
    filename,
    contentType: typeOf(filename, content),
    content,
    included: 1,
    leftOut: [],
  };
}
