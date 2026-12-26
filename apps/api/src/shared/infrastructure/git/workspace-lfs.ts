import { constants, promises as disk } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../core/domain/content-digest.js';
import { scrubSecrets } from '../../core/domain/secret-scrub.js';

interface Pointer {
  hash: string;
  size: number;
}

type GitReader = (args: string[], input?: Buffer) => Promise<Buffer>;

function checkContent(data: Buffer) {
  if (data.includes(0)) return;
  const text = data.toString();
  if (text !== scrubSecrets(text)) throw new Error('Possible credential in workspace history');
}

function inspectBlob(data: Buffer) {
  checkContent(data);
  if (!data.subarray(0, 42).toString().startsWith('version https://git-lfs.github.com/spec/'))
    return;
  const fields = data.toString().split('\n');
  const hash = fields[1]?.slice('oid sha256:'.length);
  const size = Number(fields[2]?.slice('size '.length));
  if (!hash || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(size) || size < 0)
    throw new Error('Unsupported LFS pointer');
  return { hash, size };
}

export async function inspectHistory(bytes: GitReader, roots: string[]) {
  const ids = await bytes(
    ['rev-list', '--objects', '--no-object-names', '--stdin'],
    Buffer.from(`${roots.join('\n')}\n`),
  );
  const inventory = await bytes(['cat-file', '--batch-check'], ids);
  const pointers = new Map<string, Pointer>();
  let batch: string[] = [];
  let size = 0;
  for (const line of inventory.toString().trimEnd().split('\n')) {
    const [id, kind, length] = line.split(' ');
    if (!id || !Number.isSafeInteger(Number(length))) throw new Error('Invalid object size');
    if (kind === 'tree') continue;
    if (batch.length > 0 && size + Number(length) > 16 * 1024 * 1024) {
      inspectBatch(
        await bytes(['cat-file', '--batch'], Buffer.from(`${batch.join('\n')}\n`)),
        pointers,
      );
      batch = [];
      size = 0;
    }
    batch.push(id);
    size += Number(length);
  }
  if (batch.length > 0)
    inspectBatch(
      await bytes(['cat-file', '--batch'], Buffer.from(`${batch.join('\n')}\n`)),
      pointers,
    );
  return pointers;
}

function inspectBatch(data: Buffer, pointers: Map<string, Pointer>) {
  let start = 0;
  while (start < data.length) {
    const end = data.indexOf(10, start);
    const [id, kind, count] = data.toString('ascii', start, end).split(' ');
    const next = end + 1 + Number(count);
    if (!id || end < start || !Number.isSafeInteger(next) || next >= data.length)
      throw new Error('Invalid Git batch response');
    const content = data.subarray(end + 1, next);
    if (kind === 'blob') {
      const pointer = inspectBlob(content);
      if (pointer) pointers.set(id, pointer);
    } else if (kind !== 'tree') checkContent(content);
    start = next + 1;
  }
}

function objectPath(gitDir: string, hash: string) {
  return path.join(gitDir, 'lfs', 'objects', hash.slice(0, 2), hash.slice(2, 4), hash);
}

function verify(pointer: Pointer, data: Buffer) {
  if (data.length !== pointer.size || sha256(data) !== pointer.hash)
    throw new Error('Missing or corrupt LFS payload');
  checkContent(data);
}

export async function loadLfs(gitDir: string, pointers: Map<string, Pointer>) {
  const entries = new Map<string, string>();
  for (const pointer of pointers.values()) {
    if (entries.has(pointer.hash)) continue;
    const name = objectPath(gitDir, pointer.hash);
    const file = await disk.realpath(name).catch((error: unknown) => {
      throw new Error('Missing LFS payload', { cause: error });
    });
    if (file !== name) throw new Error('Missing or linked LFS payload');
    const data = await disk.readFile(file);
    verify(pointer, data);
    entries.set(pointer.hash, data.toString('base64'));
  }
  return Object.fromEntries(entries);
}

export async function restoreLfs(
  pointers: Map<string, Pointer>,
  lfs: Record<string, string>,
  worktree: string,
  origin: string,
  listing: string,
  linked = false,
) {
  const objects = new Map(Object.entries(lfs));
  const hashes = new Set([...pointers.values()].map((p) => p.hash));
  if (objects.size !== hashes.size) throw new Error('Unexpected LFS inventory');
  for (const pointer of pointers.values()) {
    const value = objects.get(pointer.hash);
    if (value === undefined) throw new Error('Missing LFS payload');
    const data = Buffer.from(value, 'base64');
    verify(pointer, data);
    if (!hashes.delete(pointer.hash)) continue;
    for (const repo of linked ? [origin] : [path.join(worktree, '.git'), origin]) {
      const dest = objectPath(repo, pointer.hash);
      await disk.mkdir(path.dirname(dest), { mode: 0o700, recursive: true });
      await disk.writeFile(dest, data, { flag: 'wx', mode: 0o600 });
    }
  }
  for (const line of listing.split('\0')) {
    const pointer = pointers.get(line.slice(12, 52));
    if (!pointer) continue;
    const filename = path.join(worktree, line.slice(line.indexOf('\t') + 1));
    if ((await disk.realpath(filename)) !== filename) throw new Error('Unsafe LFS destination');
    const handle = await disk.open(
      filename,
      constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW,
    );
    try {
      await handle.writeFile(Buffer.from(objects.get(pointer.hash) ?? '', 'base64'));
    } finally {
      await handle.close();
    }
  }
}
