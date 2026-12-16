/* eslint-disable security/detect-non-literal-fs-filename -- isolated generated Git fixture paths. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { batchedPathChurn } from '../../src/shared/infrastructure/git/GitChurnBatch.js';
import {
  GitExecution,
  type GitExecutionRequest,
} from '../../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const execution = new GitExecution({ queued: 1024, queuedPerRepository: 1024 });
let root: string;
let work: string;
let bare: string;
let head: string;
let service: SimpleGitService;
const days = (day: number) => `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`;
async function git(args: string[], directory = work, day?: number): Promise<string> {
  const date = day === undefined ? undefined : days(day);
  return (
    await execution.execFile(args, {
      cwd: directory,
      ...(date === undefined
        ? {}
        : { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }),
    })
  ).stdout.trim();
}
async function file(name: string, body: string): Promise<void> {
  const target = path.join(work, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, body);
}
async function commit(name: string, day: number): Promise<string> {
  await git(['add', '-A']);
  await git(['commit', '--allow-empty', '-m', name], work, day);
  return git(['rev-parse', 'HEAD']);
}
async function independent(paths: readonly string[], since: Date, reference = head) {
  return Promise.all(
    [...new Set(paths)].map(async (entry) => ({
      path: entry,
      commits90d: Number(
        await git(
          [
            '-c',
            'safe.bareRepository=all',
            'rev-list',
            '--count',
            `--since=${since.toISOString()}`,
            reference,
            '--',
            entry,
          ],
          bare,
        ),
      ),
    })),
  );
}
const ordinary = [
  'dir/a.ts',
  'dir',
  'dir/',
  './dir',
  'dir/deep',
  'hidden.ts',
  'topic.ts',
  'missing',
  '雪.txt',
  'line\nbreak.txt',
  'quote".txt',
  String.raw`back\slash.txt`,
  'x[1].ts',
  'x1.ts',
  'binary.bin',
  'bad-�.txt',
  '.',
  'dir/a.ts',
];
const patterns = [
  'dir/*.ts',
  ':(glob)dir/*.ts',
  ':(glob)dir/**/*.ts',
  ':(literal)x[1].ts',
  String.raw`x\[1\].ts`,
  String.raw`:(literal)back\slash.txt`,
  ':(icase)CASE/lower.ts',
  ':(top)dir',
  ':!dir',
  ':^dir',
  ':(exclude,glob)dir/**',
  ':',
  ':(attr:selected)*',
  ':(attr:stateSet)*',
  ':(attr:stateSet=set)*',
  ':(attr:-stateUnset)*',
  ':(attr:stateUnset=unset)*',
  ':(attr:!stateUnspecified)*',
  ':(attr:stateUnspecified=unspecified)*',
  ':(exclude,attr:stateSet=set)dir/**',
  ':(attr:type=ts)*',
  ':(attr:-selected)dir/**',
  ':(attr:!notset)*',
  ':(glob)dir/*',
  ':(glob)dir/**',
  ':(glob)**/*.ts',
  ':(glob)**/b.ts',
  'dir/*/',
  '*[[:digit:]]*',
  '*[![:digit:]]*',
  '*[[:space:]]*',
  '*[[:punct:]]*',
  '*[[:upper:]]*',
  '*[[:lower:]]*',
  '*[[:alpha:]]*',
  '*[[:cntrl:]]*',
  '*[[:alnum:]]*',
  '*[[:xdigit:]]*',
  '*[[:graph:]]*',
  '*[[:print:]]*',
  '*[[:blank:]]*',
  '*?',
  'dir/../topic.ts',
  './',
  ':(literal).',
  ':!missing',
  ':!x[1].ts',
  ':(icase)case/*.ts',
  ':(icase,glob)CASE/*.ts',
  ':(top).',
  ':(top)./dir',
  ':(prefix:0)./dir',
  ':(prefix:4,icase)dir/*.ts',
  ':(attr:type=ts,top)*',
  String.raw`:(attr:type=t\,s)*`,
  ':(attr).',
  ':(icase)*[[:upper:]]*',
  ':(icase)*[[:lower:]]*',
  '*open[',
  '*[',
  'open[',
  '*[[:bogus:]]*',
  String.raw`*[\d]*`,
  String.raw`*[\b]*`,
];

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-churn-parity-'));
  work = path.join(root, 'work');
  bare = path.join(root, 'target.git');
  await mkdir(work);
  await git(['init', '-b', 'main']);
  await git(['config', 'user.name', 'Churn Fixture']);
  await git(['config', 'user.email', 'churn@example.test']);
  for (const name of [
    'dir/a.ts',
    'dir/deep/b.ts',
    'x[1].ts',
    'x1.ts',
    'space name.txt',
    '雪.txt',
    'line\nbreak.txt',
    'quote".txt',
    String.raw`back\slash.txt`,
    'case/LOWER.TS',
    'open[',
    '*[[:bogus:]]*',
    String.raw`*[\d]*`,
    String.raw`*[\b]*`,
  ])
    await file(name, 'root\n');
  await writeFile(path.join(work, 'binary.bin'), Buffer.from([0, 255, 1]));
  if (process.platform !== 'darwin')
    await writeFile(
      Buffer.concat([Buffer.from(`${work}/bad-`), Buffer.from([255]), Buffer.from('.txt')]),
      'invalid path bytes\n',
    );
  const first = await commit('root', 10);
  await file('dir/a.ts', 'main\n');
  await file('x1.ts', 'changed wildcard sibling\n');
  await commit('main change', 12);
  await git(['branch', 'topic', first]);
  await git(['checkout', 'topic']);
  await file('dir/a.ts', 'topic\n');
  await file('topic.ts', 'topic\n');
  await commit('topic change', 11);
  await git(['checkout', 'main']);
  await expect(
    execution.execFile(['merge', '--no-ff', '--no-commit', 'topic'], { cwd: work }),
  ).rejects.toMatchObject({ code: 1 });
  await file('dir/a.ts', 'resolved\n');
  await commit('merge resolution', 13);
  await git(['checkout', '-b', 'ignored']);
  await file('hidden.ts', 'ignored branch\n');
  await commit('ignored branch', 14);
  await git(['checkout', 'main']);
  await git(['merge', '--no-ff', '-s', 'ours', '-m', 'take first parent', 'ignored'], work, 15);
  const octopusBase = await git(['rev-parse', 'HEAD']);
  await git(['checkout', '-b', 'octopus-one']);
  await file('octopus/one.ts', 'one\n');
  await commit('one', 16);
  await git(['checkout', '-b', 'octopus-two', octopusBase]);
  await file('octopus/two.ts', 'two\n');
  await commit('two', 17);
  await git(['checkout', 'main']);
  await git(['merge', '--no-ff', '-m', 'octopus', 'octopus-one', 'octopus-two'], work, 18);
  for (const name of [
    'dir/deep/b.ts',
    'space name.txt',
    'x[1].ts',
    'x1.ts',
    '雪.txt',
    'line\nbreak.txt',
    String.raw`back\slash.txt`,
    'case/LOWER.TS',
    'open[',
    '*[[:bogus:]]*',
    String.raw`*[\d]*`,
    String.raw`*[\b]*`,
  ]) {
    await file(name, `independent change ${name}`);
    await commit(`per-file ${name}`, 18);
  }
  // A newer-dated ancestor behind an older commit must remain hidden by --since,
  // rather than changing the old command into --since-as-filter behavior.
  await file('skew.ts', 'newer ancestor\n');
  await commit('newer timestamp', 25);
  await file('skew.ts', 'older barrier\n');
  await commit('older timestamp', 19);
  for (let i = 0; i < 205; i++) await file(`chunk/${String(i).padStart(3, '0')}.ts`, 'chunk\n');
  await file('dir/a.ts', 'last\n');
  head = await commit('chunk and last', 26);
  await git(['clone', '--bare', work, bare], root);
  await writeFile(
    path.join(bare, 'info', 'attributes'),
    '* selected stateSet=set stateUnset=unset stateUnspecified=unspecified\n*.ts type=ts\ndir/* -selected\n',
  );
  service = new SimpleGitService(
    root,
    new FakeGitAuthProvider(),
    () => Promise.resolve('target'),
    () => Promise.resolve('unused'),
    undefined,
    'test',
    undefined,
    execution,
  );
}, 30_000);
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('path churn preserved independent Git contract', () => {
  for (const cutoff of [
    new Date(days(1)),
    new Date(days(13)),
    new Date(days(20)),
    new Date('2027-01-01T00:00:00Z'),
  ]) {
    it(`preserves files, directories, merges, root, unusual bytes and cutoff ${cutoff.toISOString()}`, async () => {
      const expected = await independent(ordinary, cutoff);
      expect(await service.pathChurn('repo', head, ordinary, cutoff)).toEqual(expected);
      expect(await batchedPathChurn(execution, bare, head, ordinary, cutoff)).toEqual(expected);
      if (cutoff.getTime() === new Date(days(1)).getTime())
        expect(expected.find((row) => row.path === 'hidden.ts')?.commits90d).toBe(0);
      expect(expected.find((row) => row.path === 'bad-�.txt')?.commits90d).toBe(0);
    });
  }
  it('preserves individual wildcard, magic, attribute, exclusion and all-path pathspec semantics', async () => {
    const cutoff = new Date(days(1));
    expect(await batchedPathChurn(execution, bare, head, patterns, cutoff)).toEqual(
      await independent(patterns, cutoff),
    );
    expect(await service.pathChurn('repo', head, patterns, cutoff)).toEqual(
      await independent(patterns, cutoff),
    );
  });
  it('preserves stable deduplication across more than two hundred requested paths', async () => {
    const paths = [
      ...Array.from({ length: 205 }, (_, i) => `chunk/${String(i).padStart(3, '0')}.ts`),
      'dir',
      'chunk/000.ts',
      'missing',
    ];
    const cutoff = new Date(days(1));
    expect(await batchedPathChurn(execution, bare, head, paths, cutoff)).toEqual(
      await independent(paths, cutoff),
    );
    expect(await service.pathChurn('repo', head, paths, cutoff)).toEqual(
      await independent(paths, cutoff),
    );
  });
  it('preserves empty input, symbolic commit reference and invalid reference failure', async () => {
    const cutoff = new Date(days(1));
    expect(await service.pathChurn('repo', 'not-a-commit', [], cutoff)).toEqual([]);
    expect(await batchedPathChurn(execution, bare, 'not-a-commit', [], cutoff)).toEqual([]);
    expect(await batchedPathChurn(execution, bare, 'HEAD', ['dir'], cutoff)).toEqual(
      await independent(['dir'], cutoff, 'HEAD'),
    );
    await expect(
      batchedPathChurn(execution, bare, 'not-a-commit', ['dir'], cutoff),
    ).rejects.toBeInstanceOf(Error);
    expect(await service.pathChurn('repo', 'HEAD', ['dir'], cutoff)).toEqual(
      await independent(['dir'], cutoff, 'HEAD'),
    );
    await expect(service.pathChurn('repo', 'not-a-commit', ['dir'], cutoff)).rejects.toBeInstanceOf(
      Error,
    );
  });
  it('preserves single-string revision ranges, including two positive symmetric-range tips', async () => {
    for (const reference of ['HEAD~3..HEAD', 'topic...octopus-one', 'HEAD^']) {
      expect(
        await batchedPathChurn(execution, bare, reference, ordinary, new Date(days(1))),
      ).toEqual(await independent(ordinary, new Date(days(1)), reference));
    }
  });
  it('starts two history reads for two hundred and five distinct paths through the executor', async () => {
    const paths = Array.from({ length: 205 }, (_, i) => `chunk/${String(i).padStart(3, '0')}.ts`);
    const starts: GitExecutionRequest[] = [];
    const tracked = {
      execute: (request: GitExecutionRequest) => {
        starts.push(request);
        return execution.execute(request);
      },
    };
    expect(await batchedPathChurn(tracked, bare, head, paths, new Date(days(1)))).toEqual(
      await independent(paths, new Date(days(1))),
    );
    expect(starts).toHaveLength(2);
    expect(starts.every((request) => request.args.includes('log'))).toBe(true);
    expect(
      starts.map((request) => request.args.slice(request.args.indexOf('--') + 1).length),
    ).toEqual([200, 5]);
  });
  it('preserves rejection of absolute pathspecs outside the bare repository tree', async () => {
    const paths = [path.join(bare, 'dir')];
    await expect(independent(paths, new Date(days(1)))).rejects.toBeInstanceOf(Error);
    await expect(
      batchedPathChurn(execution, bare, head, paths, new Date(days(1))),
    ).rejects.toBeInstanceOf(Error);
  });
  it('retains the fixture attributes for the reader whose metadata is current, not historical', async () => {
    expect(await readFile(path.join(bare, 'info', 'attributes'), 'utf8')).toContain('type=ts');
  });
});
