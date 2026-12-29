import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseCli } from '../../../src/platform/features/mcp/editor/args.js';
import type { Upstream } from '../../../src/platform/features/mcp/editor/bridge.js';
import { fileTools } from '../../../src/platform/features/mcp/editor/files/file-tools.js';
import {
  answerFiles,
  filesOn,
} from '../../../src/platform/features/mcp/editor/files/files-elsewhere.js';
import { localFile } from '../../../src/platform/features/mcp/editor/files/local-files.js';
import { filesHere } from '../../../src/platform/features/mcp/editor/files/person-files.js';
import { ZipArchiveReader } from '../../../src/work-tracking/infrastructure/data/archive/attachments/ZipArchiveReader.js';

let root: string;
let outside: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'rogo-local-files-'));
  outside = mkdtempSync(path.join(tmpdir(), 'rogo-outside-'));
});
afterEach(() => {
  for (const folder of [root, outside]) rmSync(folder, { recursive: true, force: true });
});

const put = (relative: string, content = relative): string => {
  const target = path.join(root, relative);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
};

describe('a folder on the person’s computer', () => {
  it('is zipped with its links, secrets and build output left out and named', async () => {
    put('app/src/index.html', '<h1>Sample</h1>');
    put('app/README.md', 'Read me');
    put('app/.env', 'KEY=1');
    put('app/.env.local', 'KEY=1');
    put('app/config/server.pem', 'key');
    put('app/node_modules/left/index.js');
    put('app/.git/config');
    writeFileSync(path.join(outside, 'private.txt'), 'private');
    symlinkSync(path.join(outside, 'private.txt'), path.join(root, 'app/linked.txt'));
    symlinkSync(outside, path.join(root, 'app/linked-folder'));

    const local = await localFile(path.join(root, 'app'));
    expect(local).toMatchObject({
      filename: 'app.zip',
      contentType: 'application/zip',
      included: 2,
    });
    const files = await new ZipArchiveReader().unpack(local.content);
    expect(files.map((file) => file.path).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'README.md',
      'src/index.html',
    ]);
    expect(local.leftOut.toSorted((a, b) => a.localeCompare(b))).toEqual(
      [
        '.env',
        '.env.local',
        '.git/',
        'config/server.pem',
        'linked-folder',
        'linked.txt',
        'node_modules/',
      ].toSorted((a, b) => a.localeCompare(b)),
    );
  });

  it('is refused when nothing in it may be uploaded', async () => {
    put('app/.env', 'KEY=1');
    await expect(localFile(path.join(root, 'app'))).rejects.toMatchObject({ code: 'EMPTY' });
  });
});

describe('one file on the person’s computer', () => {
  it('is refused when it is a link, a secret, reached through a secret folder, or relative', async () => {
    const real = put('notes.md');
    const link = path.join(root, 'link.md');
    symlinkSync(real, link);
    mkdirSync(path.join(outside, '.ssh'));
    writeFileSync(path.join(outside, '.ssh', 'notes'), 'x');
    symlinkSync(path.join(outside, '.ssh'), path.join(root, 'plain'));

    const codes: unknown[] = [];
    for (const named of [link, put('.env'), put('id_rsa'), path.join(root, 'plain/notes'), 'a.md'])
      await localFile(named).catch((error: unknown) =>
        codes.push((error as { code: string }).code),
      );
    expect(codes).toEqual([
      'LINK',
      'SECRET_FILE',
      'SECRET_FILE',
      'SECRET_FILE',
      'VALIDATION_FAILED',
    ]);
  });

  it('reads a file of no known type as text only when it is text', async () => {
    expect((await localFile(put('Makefile', 'all:'))).contentType).toBe('text/plain');
    const binary = path.join(root, 'blob');
    writeFileSync(binary, Buffer.from([255, 254, 0]));
    expect((await localFile(binary)).contentType).toBe('application/octet-stream');
  });
});

describe('a download', () => {
  it('saves nothing when the bytes are not the stored ones', async () => {
    const tool = fileTools(filesHere).find((one) => one.name === 'file_download');
    const upstream: Upstream = {
      offered: new Set(),
      call: () => Promise.reject(new Error('not called')),
      request: () =>
        Promise.resolve(new Response('cut', { headers: { 'repr-digest': 'sha-256=:x:' } })),
    };
    const target = path.join(root, 'saved.txt');
    const args = {
      customerId: '00000000-0000-4000-8000-000000000001',
      fileId: '00000000-0000-4000-8000-000000000002',
      path: target,
    };
    await expect(tool?.run(args, upstream)).rejects.toMatchObject({ code: 'DIGEST_MISMATCH' });
    await expect(localFile(target)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('a session on another computer', () => {
  const elsewhere = filesOn('mac02', (_host, message) => answerFiles(message, filesHere));

  it('reads a file and a folder there, byte for byte', async () => {
    const binary = path.join(root, 'picture.png');
    writeFileSync(binary, Buffer.from([10, 0, 255, 10, 13]));
    put('app/index.html', '<h1>Sample</h1>');
    put('app/.env', 'KEY=1');
    expect(await elsewhere.read(binary)).toEqual(await localFile(binary));
    expect(await elsewhere.read(path.join(root, 'app'))).toMatchObject({
      filename: 'app.zip',
      included: 1,
      leftOut: ['.env'],
    });
  });

  it('is refused there as it is here', async () => {
    await expect(elsewhere.read(put('.env'))).rejects.toMatchObject({ code: 'SECRET_FILE' });
    await expect(elsewhere.read(path.join(root, 'none'))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('saves a download there and never over a file', async () => {
    const content = Buffer.from([0, 10, 255]);
    const target = path.join(root, 'saved.bin');
    expect(await elsewhere.save(root, 'saved.bin', content)).toBe(target);
    expect((await localFile(target)).content).toEqual(content);
    await expect(elsewhere.save(target, 'saved.bin', content)).rejects.toMatchObject({
      code: 'EXISTS',
    });
  });

  it('names the computer it cannot reach, and refuses a file that did not arrive whole', async () => {
    const away = filesOn('mac02', () => Promise.reject(new Error('timed out')));
    await expect(away.read('/a')).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      message: 'The files on mac02 could not be reached: timed out',
    });
    const cut = filesOn('mac02', async (_host, message) =>
      (await answerFiles(message, filesHere)).subarray(0, -1),
    );
    await expect(cut.read(put('notes.md'))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('is named by --files-host, a plain computer name', () => {
    const args = ['serve', '--env', 'local', '--client', 'codex'];
    expect(parseCli([...args, '--files-host', 'mac02']).filesHost).toBe('mac02');
    expect(() => parseCli([...args, '--files-host=-oProxyCommand=x'])).toThrow('--files-host');
  });
});
