// Git's tool layer (model-step-tools 4.1): `diff`, `file_at`, `history`, `read_file` over a run's
// `RunGitReads` — each a call into the reads, a named scope resolved by the run, numbered lines, a
// long answer paged within the run's ceiling, a path out of the repository refused.

import { describe, expect, it } from 'vitest';

import { responseLimitOf } from '../../../../src/agent-execution/core/ports/session-tool-pager.js';
import type { SessionToolContext } from '../../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type { GitRunFacts, RunGitReads } from '../../../../src/shared/core/ports/run-git.js';
import {
  diffTool,
  fileAtTool,
  historyTool,
  readFileTool,
} from '../../../../src/shared/features/agent-tools/git.js';

const CTX = {} as SessionToolContext;
const LONG = Array.from({ length: 4000 }, (_, n) => `line ${String(n + 1)} ${'x'.repeat(20)}`).join(
  '\n',
);

const asked: string[] = [];
const git: RunGitReads = {
  changedFiles: (from, to) => {
    asked.push(`changed ${from}..${String(to)}`);
    return Promise.resolve([{ path: 'src/a.ts', op: 'M', additions: 2, deletions: 1 }]);
  },
  fileDiff: (from, to, path) => {
    asked.push(`diff ${from}..${String(to)} ${path}`);
    return Promise.resolve({
      diff: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-a\n+b\n`,
      truncated: false,
    });
  },
  fileAt: (ref, path) => Promise.resolve(path === 'gone.ts' ? null : `${ref}:${path}\nsecond`),
  history: (from, to) =>
    Promise.resolve({ count: 1, commits: [{ sha: `${from}-${to}`, subject: 'fix' }] }),
  parentOf: (sha) => Promise.resolve(`${sha}^`),
  readWorking: (path) => Promise.resolve(path === 'long.ts' ? LONG : 'one\ntwo\nthree'),
};
const facts: GitRunFacts = {
  git,
  readWorking: (path) => git.readWorking(path),
  resolveScope: (scope) =>
    Promise.resolve(
      scope === 'phase' ? { from: 'phase-start', to: null } : { from: 'base', to: null },
    ),
  responseLimit: responseLimitOf(4000),
};

const call = (entry: typeof diffTool, input: Record<string, unknown>) =>
  bindEntry(entry, facts).handler(input, CTX);

describe('git tools', () => {
  it('diff: the change against its base by default, a scope or refs, a file paged by hunk', async () => {
    asked.length = 0;
    expect(await call(diffTool, {})).toMatchObject({
      from: 'base',
      to: null,
      files: [{ path: 'src/a.ts' }],
    });
    await call(diffTool, { scope: 'phase', path: 'src/a.ts' });
    await call(diffTool, { from: 'abc1', to: 'def2', path: 'src/a.ts' });
    expect(asked).toEqual([
      'changed base..null',
      'diff phase-start..null src/a.ts',
      'diff abc1..def2 src/a.ts',
    ]);
  });

  it('file_at: a file at a ref, numbered; null when it is not there', async () => {
    expect(await call(fileAtTool, { path: 'src/a.ts', ref: 'abc1' })).toMatchObject({
      content: '1: abc1:src/a.ts\n2: second',
    });
    expect(await call(fileAtTool, { path: 'gone.ts' })).toEqual({
      path: 'gone.ts',
      ref: 'base',
      content: null,
    });
  });

  it('history: a range, or one commit with its files', async () => {
    expect(await call(historyTool, { from: 'abc1', to: 'def2' })).toMatchObject({
      commits: [{ sha: 'abc1-def2' }],
    });
    expect(await call(historyTool, { sha: 'abc1' })).toMatchObject({
      sha: 'abc1',
      parent: 'abc1^',
      files: [{ path: 'src/a.ts' }],
    });
  });

  it('read_file: numbered lines, narrowed, and a long file paged to the end', async () => {
    expect(await call(readFileTool, { path: 'src/a.ts', fromLine: 2, lineCount: 1 })).toMatchObject(
      {
        content: '2: two',
        lines: 3,
      },
    );
    const pages: string[] = [];
    let page: string | null | undefined;
    do {
      const answer = (await call(readFileTool, { path: 'long.ts', ...(page ? { page } : {}) })) as {
        content: string;
        next: string | null;
      };
      expect(JSON.stringify(answer).length).toBeLessThanOrEqual(4100);
      pages.push(answer.content);
      page = answer.next;
    } while (page !== null);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join('').split('\n').at(-1)).toMatch(/^4000: line 4000/u);
  });

  it('refuses a path that climbs out of the repository', async () => {
    await expect(call(readFileTool, { path: '../secret' })).rejects.toThrow(
      /not a repository-relative path/u,
    );
    await expect(call(diffTool, { path: '/etc/passwd' })).rejects.toThrow(
      /not a repository-relative path/u,
    );
  });
});
