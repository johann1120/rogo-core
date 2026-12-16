// A git failure that means "broken" is logged (failure-logging-and-diagnosis 5.4): the cases that
// need no process — an error built in place — classified and logged without a credential. The
// lines are read off the base logger's stream, as in logger-errors.spec.ts. The errors git itself
// raises on a real repository are git-failure.process.spec.ts, out of the gate.

import pino from 'pino';
import { GitError } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getLogger } from '../../../src/logger.js';
import {
  classifyGitError,
  noteGitFailure,
} from '../../../src/shared/infrastructure/git/git-failure.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

const warnings = (): Line[] => lines.filter((line) => line['msg'] === 'git.failed');

describe('classifyGitError on real git errors', () => {
  it('reads a permission error as broken', () => {
    const error = Object.assign(new Error("EACCES: permission denied, open '/x'"), {
      code: 'EACCES',
    });
    expect(classifyGitError(error)).toBe('broken');
  });
});

describe('noteGitFailure', () => {
  it('keeps a credential in a URL out of the line', () => {
    const error = Object.assign(new Error("fatal: unable to access 'https://x:secret@h/r.git/'"), {
      cmd: 'git fetch https://x-access-token:secret@github.com/o/r.git main',
      stderr: "fatal: unable to access 'https://x:secret@h/r.git/'",
    });
    noteGitFailure(error, { op: 'fetch' });
    const [line] = warnings();
    expect(line?.['command']).toBe('git fetch https://***@github.com/o/r.git main');
    expect(line?.['stderr']).not.toContain('secret');
    // run-logging 10.2: nor through `err`, whose own fields the serializer writes unscrubbed.
    expect(JSON.stringify(line)).not.toContain('secret');
  });

  it("keeps simple-git's task, which holds the authed URL, out of `err`", () => {
    const authed = 'https://x-access-token:ghs_secret0123456789abcdefghij@github.com/o/r.git';
    const error = new GitError(
      {
        commands: ['fetch', authed, 'main'],
        // eslint-disable-next-line unicorn/text-encoding-identifier-case -- simple-git's type spells it so
        format: 'utf-8',
        parser: (out: string) => out,
      },
      'fatal: unable to access: Could not resolve host: github.com',
    );
    noteGitFailure(error, { op: 'fetch' });
    const [line] = warnings();
    expect(line?.['err']).toMatchObject({ type: 'GitError' });
    expect(line?.['err']).not.toHaveProperty('task');
    expect(line?.['command']).toBe('git fetch https://***@github.com/o/r.git main');
    expect(JSON.stringify(line)).not.toContain('ghs_secret');
  });
});
