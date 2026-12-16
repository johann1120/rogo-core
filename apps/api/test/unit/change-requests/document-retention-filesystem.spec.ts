/* eslint-disable security/detect-non-literal-fs-filename -- Every filesystem path belongs to this spec's owned temporary tree. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const REPO = 'repo-1';
const CR = 'cr-1';
const PREFIX = '_rogo/change-requests/CR-1-test/';

describe('document retention filesystem containment', () => {
  let scratch: string;
  let root: string;
  let outside: string;
  let git: SimpleGitService;
  beforeEach(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'rogo-retention-containment-'));
    git = new SimpleGitService(
      scratch,
      new FakeGitAuthProvider(),
      () => Promise.resolve('repos/app'),
      () => Promise.resolve('cr-1-test'),
    );
    root = await git.resolveWorktreePath(REPO, CR);
    outside = path.join(scratch, 'outside');
    await mkdir(root, { recursive: true });
    await mkdir(outside);
    await writeFile(path.join(outside, 'secret.txt'), 'outside original');
  });
  afterEach(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  it('lists every uncommitted nested document with its full relative path and reads exact UTF-8', async () => {
    await git.writeFile(root, `${PREFIX}steps/review/cycle-2/result.json`, '{"result":"λ"}');
    await git.writeFile(root, `${PREFIX}design/design.md`, 'design');
    await git.writeFile(root, 'src/other.ts', 'unrelated');
    const files = await git.listWorktreeFiles(root, PREFIX);
    expect(files).toEqual([
      `${PREFIX}design/design.md`,
      `${PREFIX}steps/review/cycle-2/result.json`,
    ]);
    expect(await git.readFile(REPO, CR, files[1] ?? '')).toBe('{"result":"λ"}');
    expect(await git.listWorktreeFiles(root, `${PREFIX}missing/`)).toEqual([]);
  });

  it('refuses traversal, absolute folders and a prefix that resolves to the root', async () => {
    for (const prefix of ['../outside', outside, '']) {
      await expect(git.listWorktreeFiles(root, prefix)).rejects.toThrow();
    }
    expect(await git.readFile(REPO, CR, '../secret.txt')).toBeNull();
    expect(await git.readFile(REPO, CR, path.join(outside, 'secret.txt'))).toBeNull();
  });

  it('refuses escaping directory and file links for listings and reads', async () => {
    await mkdir(path.join(root, PREFIX), { recursive: true });
    await symlink(outside, path.join(root, PREFIX, 'linked-folder'));
    await expect(git.listWorktreeFiles(root, `${PREFIX}linked-folder/`)).rejects.toThrow('escapes');
    await expect(git.listWorktreeFiles(root, PREFIX)).rejects.toThrow('symbolic-link');
    expect(await git.readFile(REPO, CR, `${PREFIX}linked-folder/secret.txt`)).toBeNull();
    await symlink(path.join(outside, 'secret.txt'), path.join(root, PREFIX, 'linked-file.md'));
    expect(await git.readFile(REPO, CR, `${PREFIX}linked-file.md`)).toBeNull();
  });

  it('allows reads through a contained file link but listing refuses links instead of hiding a document', async () => {
    await git.writeFile(root, `${PREFIX}original.md`, 'contained');
    await symlink(path.join(root, PREFIX, 'original.md'), path.join(root, PREFIX, 'alias.md'));
    expect(await git.readFile(REPO, CR, `${PREFIX}alias.md`)).toBe('contained');
    await expect(git.listWorktreeFiles(root, PREFIX)).rejects.toThrow('symbolic-link');
  });

  it('never writes through a directory or file link into another folder', async () => {
    await mkdir(path.join(root, PREFIX), { recursive: true });
    await symlink(outside, path.join(root, PREFIX, 'linked-folder'));
    await expect(
      git.writeFile(root, `${PREFIX}linked-folder/secret.txt`, 'overwritten'),
    ).rejects.toThrow('symbolic link');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, PREFIX, 'linked-file.md'));
    await expect(git.writeFile(root, `${PREFIX}linked-file.md`, 'overwritten')).rejects.toThrow(
      'symbolic link',
    );
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('outside original');
  });

  it('refuses even contained write links and lexical escape paths', async () => {
    await git.writeFile(root, `${PREFIX}original.md`, 'contained original');
    await symlink(path.join(root, PREFIX, 'original.md'), path.join(root, PREFIX, 'alias.md'));
    await expect(git.writeFile(root, `${PREFIX}alias.md`, 'replacement')).rejects.toThrow(
      'symbolic link',
    );
    for (const relative of ['../escape.txt', path.join(outside, 'escape.txt'), '']) {
      await expect(git.writeFile(root, relative, 'replacement')).rejects.toThrow();
    }
    expect(await git.readFile(REPO, CR, `${PREFIX}original.md`)).toBe('contained original');
  });
});
