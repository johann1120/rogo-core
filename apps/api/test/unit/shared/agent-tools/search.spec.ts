/* eslint-disable security/detect-non-literal-fs-filename -- paths in a temp tree the spec made */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import { workspaceFileReader } from '../../../../src/change-requests/core/structured-contract/worktree-read.js';
import { listRepoFiles } from '../../../../src/governance/core/code-map-driven-governance/area-map.js';
import { runToolTable } from '../../../../src/infrastructure/run-tools.js';
import type { GitRunFacts } from '../../../../src/shared/core/ports/run-git.js';
import {
  listFilesTool,
  SEARCH_BOUNDS,
  searchFilesTool,
  unboundedPattern,
  workingTreeReadTools,
} from '../../../../src/shared/features/agent-tools/search.js';

const CTX = {} as SessionToolContext;

const FILES: Record<string, string> = {
  'README.md': 'Rogo reads the tree.\n',
  'src/a.ts': 'export const a = 1;\nconst retryLimit = 3;\n',
  'src/deep/b.ts': 'import { a } from "../a";\n// RetryLimit is read here\n',
  'src/deep/b.spec.ts': "it('reads the retry limit', () => {});\n",
  'docs/notes.md': 'retryLimit is three.\n',
  'dist/out.js': 'const retryLimit = 3;\n',
  'bin/blob.bin': 'retryLimit\0\0',
};
const LISTED = Object.keys(FILES)
  .filter((file) => !file.startsWith('dist/'))
  .toSorted((a, b) => a.localeCompare(b));

function facts(over: Partial<GitRunFacts> = {}): GitRunFacts {
  return {
    readWorking: (file) => Promise.resolve(new Map(Object.entries(FILES)).get(file) ?? null),
    listWorking: () => Promise.resolve(LISTED),
    responseLimit: responseLimitOf(4000),
    ...over,
  };
}

const call = (
  entry: typeof searchFilesTool,
  input: Record<string, unknown>,
  given: GitRunFacts = facts(),
) => bindEntry(entry, given).handler(input, CTX) as Promise<Record<string, unknown>>;

describe('list_files', () => {
  it('lists the working tree sorted, without what the listing leaves out', async () => {
    expect(await call(listFilesTool, {})).toEqual({
      total: LISTED.length,
      paths: LISTED,
      next: null,
    });
  });

  it('narrows by prefix, segment by segment, and by glob', async () => {
    expect((await call(listFilesTool, { prefix: 'src/deep' }))['paths']).toEqual([
      'src/deep/b.spec.ts',
      'src/deep/b.ts',
    ]);
    expect((await call(listFilesTool, { prefix: 'sr' }))['paths']).toEqual([]);
    expect((await call(listFilesTool, { glob: '*.md' }))['paths']).toEqual([
      'docs/notes.md',
      'README.md',
    ]);
    expect((await call(listFilesTool, { glob: 'src/**/*.spec.ts' }))['paths']).toEqual([
      'src/deep/b.spec.ts',
    ]);
  });

  it('lists an ignored file only when it is asked for by its own path', async () => {
    expect((await call(listFilesTool, { prefix: 'dist' }))['paths']).toEqual([]);
    expect((await call(listFilesTool, { prefix: 'dist/out.js' }))['paths']).toEqual([
      'dist/out.js',
    ]);
  });

  it('pages a long listing within the result ceiling', async () => {
    const many = Array.from({ length: 900 }, (_, n) => `src/file-${String(n).padStart(4, '0')}.ts`);
    const given = facts({ listWorking: () => Promise.resolve(many) });
    const first = await call(listFilesTool, {}, given);
    const shown = first['paths'] as string[];
    expect(shown.length).toBeLessThan(many.length);
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(4000);
    const second = await call(listFilesTool, { page: first['next'] }, given);
    expect((second['paths'] as string[])[0]).toBe(many[shown.length]);
  });

  it('refuses a path or a glob that leaves the repository', async () => {
    await expect(call(listFilesTool, { prefix: '../etc' })).rejects.toThrow(
      /inside the repository/,
    );
    await expect(call(listFilesTool, { prefix: '/etc/passwd' })).rejects.toThrow(
      /inside the repository/,
    );
    await expect(call(listFilesTool, { glob: '../**' })).rejects.toThrow(/glob/);
  });
});

describe('search_files', () => {
  it('finds a text as path, line number and line, in the listed files only', async () => {
    expect(await call(searchFilesTool, { query: 'retryLimit' })).toEqual({
      files: LISTED.length,
      matches: [
        { path: 'docs/notes.md', line: 1, text: 'retryLimit is three.' },
        { path: 'src/a.ts', line: 2, text: 'const retryLimit = 3;' },
      ],
      notSearched: ['bin/blob.bin'],
      next: null,
    });
  });

  it('matches either case when asked, and reads the query as a text unless told otherwise', async () => {
    const either = await call(searchFilesTool, { query: 'retrylimit', ignoreCase: true });
    expect((either['matches'] as { path: string }[]).map((match) => match.path)).toEqual([
      'docs/notes.md',
      'src/a.ts',
      'src/deep/b.ts',
    ]);
    expect((await call(searchFilesTool, { query: 'a = 1;' }))['matches']).toHaveLength(1);
    expect((await call(searchFilesTool, { query: 'a.=.1' }))['matches']).toHaveLength(0);
    expect((await call(searchFilesTool, { query: 'a.=.1', regex: true }))['matches']).toHaveLength(
      1,
    );
  });

  it('narrows by prefix and glob, and searches an ignored file asked for by its path', async () => {
    const specs = await call(searchFilesTool, { query: 'retry', glob: '*.spec.ts' });
    expect(specs).toMatchObject({ files: 1, matches: [{ path: 'src/deep/b.spec.ts', line: 1 }] });
    const built = await call(searchFilesTool, { query: 'retryLimit', prefix: 'dist/out.js' });
    expect(built['matches']).toEqual([
      { path: 'dist/out.js', line: 1, text: 'const retryLimit = 3;' },
    ]);
  });

  it('carries a search on from `next`: within the result ceiling, and file by file', async () => {
    const lines = Array.from({ length: 600 }, (_, n) => `needle ${String(n)}`).join('\n');
    const given = facts({
      readWorking: (file) => Promise.resolve(file === 'big.txt' ? lines : 'needle last'),
      listWorking: () => Promise.resolve(['big.txt', 'z.txt']),
    });
    const seen: string[] = [];
    let page: unknown;
    for (let turn = 0; turn < 40; turn += 1) {
      const answer = await call(searchFilesTool, { query: 'needle', page }, given);
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(4000);
      const matches = answer['matches'] as { text: string }[];
      expect(matches.length).toBeLessThanOrEqual(SEARCH_BOUNDS.matches);
      seen.push(...matches.map((match) => match.text));
      page = answer['next'];
      if (page === null) break;
    }
    expect(page).toBeNull();
    expect(seen).toHaveLength(601);
    expect(seen.at(-1)).toBe('needle last');
  });

  it('reads a bounded number of files a call', async () => {
    const many = Array.from({ length: SEARCH_BOUNDS.files + 5 }, (_, n) => `f${String(n)}.txt`);
    const read: string[] = [];
    const given = facts({
      readWorking: (file) => {
        read.push(file);
        return Promise.resolve('nothing');
      },
      listWorking: () => Promise.resolve(many),
    });
    const first = await call(searchFilesTool, { query: 'needle' }, given);
    expect(read).toHaveLength(SEARCH_BOUNDS.files);
    expect(first).toMatchObject({ matches: [], next: String(SEARCH_BOUNDS.files) });
    expect(
      await call(searchFilesTool, { query: 'needle', page: first['next'] }, given),
    ).toMatchObject({ next: null });
  });

  it('bounds the work of a regular expression: what it may hold, and how much of a line it reads', async () => {
    expect(unboundedPattern(String.raw`\bretry\w+\s*=\s?\d+`)).toBeNull();
    expect(unboundedPattern('(a|b)?c[)*+]')).toBeNull();
    expect(unboundedPattern('(a+)+$')).toMatch(/repeated group/);
    expect(unboundedPattern('(a|aa){2,}')).toMatch(/repeated group/);
    expect(unboundedPattern(String.raw`(\w)\1`)).toMatch(/backreference/);
    expect(unboundedPattern('a*b*c*d*')).toMatch(/repetitions/);
    await expect(call(searchFilesTool, { query: '(a+)+$', regex: true })).rejects.toThrow(
      /repeated group/,
    );
    await expect(call(searchFilesTool, { query: '[a-', regex: true })).rejects.toThrow(
      /not a regular expression/,
    );
    const long = `${'a'.repeat(SEARCH_BOUNDS.lineChars + 50)}needle`;
    const given = facts({
      readWorking: () => Promise.resolve(long),
      listWorking: () => Promise.resolve(['long.txt']),
    });
    const started = Date.now();
    expect((await call(searchFilesTool, { query: 'needle' }, given))['matches']).toEqual([]);
    expect(
      (await call(searchFilesTool, { query: 'a*a*a*b', regex: true }, given))['matches'],
    ).toEqual([]);
    expect(Date.now() - started).toBeLessThan(SEARCH_BOUNDS.budgetMs * 2);
    const shown = (await call(searchFilesTool, { query: 'aaa' }, given))['matches'] as {
      text: string;
    }[];
    expect(shown[0]?.text).toHaveLength(SEARCH_BOUNDS.shownChars);
  });

  it('refuses a path that leaves the repository', async () => {
    await expect(call(searchFilesTool, { query: 'x', prefix: '../other' })).rejects.toThrow(
      /inside the repository/,
    );
  });
});

describe('the working-tree tools over a real directory', () => {
  let root: string;
  let outside: string;
  const tool = (name: string) => {
    const found = workingTreeReadTools({
      readWorking: workspaceFileReader(root),
      listWorking: () => listRepoFiles(root),
      responseLimit: responseLimitOf(4000),
    }).find((entry) => entry.name === name);
    if (found === undefined) throw new Error(`no tool ${name}`);
    return (input: Record<string, unknown>) =>
      found.handler(input, CTX) as Promise<Record<string, unknown>>;
  };

  beforeAll(() => {
    outside = mkdtempSync(path.join(tmpdir(), 'search-outside-'));
    writeFileSync(path.join(outside, 'secret.txt'), 'needle outside\n');
    root = mkdtempSync(path.join(tmpdir(), 'search-tree-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    mkdirSync(path.join(root, 'dist'), { recursive: true });
    writeFileSync(path.join(root, '.gitignore'), 'dist/\n');
    writeFileSync(path.join(root, 'src/a.ts'), 'const needle = 1;\n');
    writeFileSync(path.join(root, 'dist/a.js'), 'const needle = 1;\n');
    symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'src/link.txt'));
    symlinkSync(outside, path.join(root, 'src/out'));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('are read_file, search_files and list_files', () => {
    expect(
      workingTreeReadTools({
        readWorking: workspaceFileReader(root),
        listWorking: () => listRepoFiles(root),
        responseLimit: responseLimitOf(4000),
      }).map((entry) => entry.name),
    ).toEqual(['read_file', 'search_files', 'list_files']);
  });

  it('read, search and list the tree, ignored and build output left out', async () => {
    expect((await tool('list_files')({}))['paths']).toEqual(['.gitignore', 'src/a.ts']);
    expect((await tool('search_files')({ query: 'needle' }))['matches']).toEqual([
      { path: 'src/a.ts', line: 1, text: 'const needle = 1;' },
    ]);
    expect((await tool('read_file')({ path: 'src/a.ts' }))['content']).toBe('1: const needle = 1;');
  });

  it('never read through a symlink that leaves the tree', async () => {
    expect((await tool('read_file')({ path: 'src/link.txt' }))['content']).toBeNull();
    expect((await tool('read_file')({ path: 'src/out/secret.txt' }))['content']).toBeNull();
    expect(
      (await tool('search_files')({ query: 'needle', prefix: 'src/link.txt' }))['matches'],
    ).toEqual([]);
    expect((await tool('list_files')({ prefix: 'src/out' }))['paths']).toEqual([]);
  });
});

describe('the run tool table', () => {
  it('registers search_files and list_files beside read_file', () => {
    const names = runToolTable().names();
    expect(names).toEqual(expect.arrayContaining(['read_file', 'search_files', 'list_files']));
  });
});
