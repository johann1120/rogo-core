/* eslint-disable security/detect-non-literal-fs-filename -- isolated generated repository fixture paths. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { GitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { SAFE_BARE } from '../../src/shared/infrastructure/git/safe-bare.js';

export interface GitBlobFixture {
  root: string;
  work: string;
  bare: string;
  execution: GitExecution;
  service: SimpleGitService;
  git(args: string[], cwd?: string): Promise<string>;
  file(name: string, content: string | Uint8Array): Promise<void>;
  commit(): Promise<string>;
  refresh(): Promise<void>;
  close(): Promise<void>;
}

export async function gitBlobFixture(): Promise<GitBlobFixture> {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-blob-parity-'));
  const work = path.join(root, 'work');
  const bare = path.join(root, 'repo.git');
  await mkdir(work);
  // Test-only capacity lets the old per-file implementation characterize Git
  // rather than returning null because its 150 before-reads exceed the queue.
  const execution = new GitExecution({ queued: 2048, queuedPerRepository: 2048 });
  const git = (args: string[], cwd = work): Promise<string> =>
    execution.client(cwd, SAFE_BARE).raw(args);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Blob Fixture']);
  await git(['config', 'user.email', 'blob@example.test']);
  await git(['config', 'diff.renames', 'true']);
  const service = new SimpleGitService(
    root,
    new FakeGitAuthProvider(),
    () => Promise.resolve('repo'),
    () => Promise.resolve('unused'),
    undefined,
    'test',
    undefined,
    execution,
  );
  return {
    root,
    work,
    bare,
    execution,
    service,
    git,
    file: async (name, content) => {
      await mkdir(path.dirname(path.join(work, name)), { recursive: true });
      await writeFile(path.join(work, name), content);
    },
    commit: async () => {
      await git(['add', '-A']);
      await git(['commit', '--allow-empty', '-m', 'fixture']);
      return (await git(['rev-parse', 'HEAD'])).trim();
    },
    refresh: async () => {
      await rm(bare, { recursive: true, force: true });
      await execution.client(root, SAFE_BARE).raw(['clone', '--bare', work, bare]);
    },
    close: () => rm(root, { recursive: true, force: true }),
  };
}

export async function legacyShow(
  fixture: GitBlobFixture,
  revision: string,
  name: string,
): Promise<string | null> {
  try {
    return await fixture.git(['show', `${revision}:${name}`], fixture.bare);
  } catch {
    // silent-catch-ok: the baseline's missing/non-file Git outcome is exactly null.
    return null;
  }
}

export async function legacyTreeEvidence(fixture: GitBlobFixture, from: string, to: string) {
  const diff = await fixture.git(
    ['diff', '--no-ext-diff', '--no-renames', from, to, '--'],
    fixture.bare,
  );
  const names = await fixture.git(
    ['diff', '--name-only', '--no-renames', '-z', from, to, '--'],
    fixture.bare,
  );
  const changes = [];
  for (const name of names.split('\0').filter(Boolean))
    changes.push({
      path: name,
      before: await legacyShow(fixture, from, name),
      after: await legacyShow(fixture, to, name),
    });
  return { diff, changes };
}

export async function mixedBlobHistory(
  fixture: GitBlobFixture,
): Promise<{ from: string; to: string }> {
  await fixture.file('modify.txt', '  old\n');
  await fixture.file('delete.txt', 'deleted\n');
  await fixture.file('rename-old.txt', 'rename stays whole\n');
  await fixture.file('binary.bin', new Uint8Array([0, 255, 13, 10]));
  await fixture.file('space 雪\n"quote".txt', 'old unusual\n');
  await fixture.file('empty.txt', '');
  await fixture.file('file-dir', 'used to be a file\n');
  await symlink('modify.txt', path.join(fixture.work, 'link'));
  const from = await fixture.commit();
  await fixture.file('modify.txt', 'new\t \n');
  await fixture.file('add.txt', 'added\n');
  await fixture.file('binary.bin', new Uint8Array([0, 254, 0, 10]));
  await fixture.file('space 雪\n"quote".txt', 'new unusual\n');
  await fixture.file('empty.txt', ' \t\n');
  await rm(path.join(fixture.work, 'delete.txt'));
  await rm(path.join(fixture.work, 'rename-old.txt'));
  await fixture.file('rename-new.txt', 'rename stays whole\n');
  await rm(path.join(fixture.work, 'file-dir'));
  await fixture.file('file-dir/child.txt', 'now a directory\n');
  await rm(path.join(fixture.work, 'link'));
  await symlink('add.txt', path.join(fixture.work, 'link'));
  const to = await fixture.commit();
  await fixture.refresh();
  return { from, to };
}
