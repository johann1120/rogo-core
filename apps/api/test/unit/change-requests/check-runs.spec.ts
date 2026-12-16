/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures under this spec's own mkdtemp root */
// The run-bound check owner (model-step-tools 6.2): a check runs in the background under its run,
// one at a time; while it runs an edit through Rogo is refused naming it and Rogo's own checks of
// the tree wait for it; the end of the run aborts it and a result after that is discarded; a tree
// that changed while it ran is `tree_changed` and never kept. On a runner fake that answers when
// the spec says so — no process starts.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ToolCallRefusedError } from '../../../src/agent-execution/core/ports/session-tools.js';
import { bindEntry } from '../../../src/agent-execution/core/run-tools/RunTools.port.js';
import type {
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { restoreFile } from '../../../src/change-requests/core/scope/worktree-edits.js';
import type { TakenFingerprint } from '../../../src/change-requests/core/verification/check-fingerprint.js';
import {
  closeRunChecks,
  createRunChecks,
  findRunChecks,
  openRunChecks,
} from '../../../src/change-requests/core/verification/check-runs.js';
import {
  checkResultsTool,
  checkStatusTool,
  runCheckTool,
} from '../../../src/change-requests/features/agent-tools/checks.js';
import { stubCheckSources } from '../../_helpers/run-tools.js';

const PASSED: VerificationResult = {
  packageManager: 'pnpm',
  checks: [{ name: 'test', command: 'pnpm run test', exitCode: 0, ok: true, outputTail: 'ok' }],
};

// A runner whose every run waits until the spec settles it, and that sees its abort.
class DeferredRunner {
  readonly calls: { options: VerifyOptions | undefined; aborted: () => boolean }[] = [];
  private pending: ((result: VerificationResult) => void)[] = [];

  verify(_path: string, options?: VerifyOptions): Promise<VerificationResult> {
    return new Promise((resolve) => {
      this.calls.push({ options, aborted: () => options?.signal?.aborted === true });
      this.pending.push(resolve);
    });
  }

  settle(result: VerificationResult = PASSED): void {
    this.pending.shift()?.(result);
  }
}

// A fingerprint whose tree the spec moves.
function trees(): { key: string; take: () => Promise<TakenFingerprint | null> } {
  const state = {
    key: 'tree-1',
    take: () => Promise.resolve({ key: state.key, quickCommands: ['pnpm run test'] }),
  };
  return state;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));
const readAt = () => Promise.resolve('original\n');

let run = 0;
const opened: string[] = [];

function setup(over: { tree?: ReturnType<typeof trees>; keep?: () => Promise<boolean> } = {}) {
  run += 1;
  const runId = `rec-${String(run)}`;
  opened.push(runId);
  const ledger = openRunChecks(runId);
  const runner = new DeferredRunner();
  const tree = over.tree ?? trees();
  const kept: unknown[] = [];
  const checks = createRunChecks({
    ledger,
    runner,
    sources: stubCheckSources({ settings: () => Promise.resolve({}) }),
    worktreePath: '/wt',
    changeRequestId: 'cr-1',
    undoWrites: false,
    fingerprint: () => tree.take(),
    kept: () => Promise.resolve(null),
    keep: (input) => {
      kept.push(input);
      return over.keep?.() ?? Promise.resolve(true);
    },
  });
  return { runId, ledger, runner, tree, kept, checks };
}

afterEach(() => {
  for (const id of opened.splice(0)) closeRunChecks(id);
});

describe('a check runs in the background, under its run', () => {
  it('answers running past the call’s wait, then check_status answers its result', async () => {
    const { runner, checks } = setup();
    const facts = { checks: { ...checks, environment: never, baseChecks: never } };
    const started = (await bindEntry(runCheckTool, facts).handler({ check: 'test' }, {
      callCeilingMs: 11_000,
    } as never)) as { id: string; state: string; note: string };
    expect(started.state).toBe('running');
    expect(started.note).toContain('check_status');
    runner.settle();
    const ended = (await bindEntry(checkStatusTool, facts).handler(
      { id: started.id },
      {} as never,
    )) as {
      state: string;
    };
    expect(ended.state).toBe('passed');
    const results = (await bindEntry(checkResultsTool, facts).handler({}, {} as never)) as {
      results: { commands: { status: string }[] };
    };
    expect(results.results.commands).toEqual([
      { name: 'test', command: 'pnpm run test', status: 'passed', exitCode: 0 },
    ]);
  }, 10_000);

  it('one check at a time: a second is refused naming the first', async () => {
    const { runner, checks } = setup();
    const first = await checks.run({ check: 'test' }, 0);
    await expect(checks.run({ check: 'lint' }, 0)).rejects.toThrow(
      `A check (test, id ${first.id}) is running`,
    );
    runner.settle();
    expect((await checks.status(first.id, 1000)).state).toBe('passed');
    const second = await checks.run({ check: 'lint' }, 0);
    await flush();
    runner.settle();
    expect((await checks.status(second.id, 1000)).state).toBe('passed');
  });
});

describe('edits are held while a check runs', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'rogo-check-runs-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('restore_file is refused while a check runs, naming it, and accepted once it ended', async () => {
    const { runId, runner, checks } = setup();
    await writeFile(path.join(dir, 'a.ts'), 'edited\n');
    const policy = {
      worktreePath: dir,
      permitted: null,
      provenance: { exportedPaths: [] },
      heldBy: () => findRunChecks(runId)?.heldBy() ?? null,
    };
    const check = await checks.run({ check: 'test' }, 0);
    await expect(restoreFile('a.ts', policy, 'start', readAt)).rejects.toThrow(
      `A check (test, id ${check.id}) is running on this tree`,
    );
    await expect(restoreFile('a.ts', policy, 'start', readAt)).rejects.toBeInstanceOf(
      ToolCallRefusedError,
    );
    expect(await readFile(path.join(dir, 'a.ts'), 'utf8')).toBe('edited\n');
    runner.settle();
    await checks.status(check.id, 1000);
    expect(await restoreFile('a.ts', policy, 'start', readAt)).toMatchObject({
      restored: 'content',
    });
    expect(await readFile(path.join(dir, 'a.ts'), 'utf8')).toBe('original\n');
  });

  it('Rogo’s own check of the tree waits for the running check, and holds the tree in turn', async () => {
    const { ledger, runner, checks } = setup();
    await checks.run({ check: 'test' }, 0);
    const order: string[] = [];
    const submit = ledger.exclusive('the submit’s completion check', () => {
      order.push('completion');
      expect(ledger.heldBy()).toBe('the submit’s completion check');
      return Promise.resolve('done');
    });
    await flush();
    expect(order).toEqual([]);
    order.push('check ended');
    runner.settle();
    expect(await submit).toBe('done');
    expect(order).toEqual(['check ended', 'completion']);
    expect(ledger.heldBy()).toBeNull();
  });
});

describe('the end of the run ends its checks', () => {
  it('kills the running check, and its late result is discarded', async () => {
    const { runId, ledger, runner, checks } = setup();
    const check = await checks.run({ check: 'test' }, 0);
    closeRunChecks(runId);
    expect(runner.calls[0]?.aborted()).toBe(true);
    runner.settle({
      packageManager: 'pnpm',
      checks: [
        { name: 'test', command: 'pnpm run test', exitCode: 1, ok: false, outputTail: 'late' },
      ],
    });
    await flush();
    const after = ledger.get(check.id);
    expect(after?.state).toBe('aborted');
    expect(after?.result).toBeUndefined();
    expect(findRunChecks(runId)).toBeUndefined();
  });

  it('a new run of the same record closes the run before it', async () => {
    const { runId, runner, checks } = setup();
    await checks.run({ check: 'test' }, 0);
    openRunChecks(runId);
    expect(runner.calls[0]?.aborted()).toBe(true);
    await expect(checks.run({ check: 'test' }, 0)).rejects.toThrow(/closed/);
  });
});

describe('a tree that changed while a check ran', () => {
  it('is reported tree_changed and not kept, even for a full completion run that passed', async () => {
    const { runner, tree, kept, checks } = setup();
    const check = await checks.run({ check: 'completion' }, 0);
    tree.key = 'tree-2';
    runner.settle();
    const answer = await checks.status(check.id, 1000);
    expect(answer.state).toBe('tree_changed');
    expect(answer.reason).toMatch(/never reused/);
    expect(kept).toEqual([]);
  });

  it('a full completion run that passed on an unchanged tree is kept; a one-spec run is not', async () => {
    const { runner, kept, checks } = setup();
    const full = await checks.run({ check: 'completion' }, 0);
    runner.settle();
    expect(await checks.status(full.id, 1000)).toMatchObject({ state: 'passed', kept: true });
    expect(kept).toHaveLength(1);
    const test = await checks.run({ check: 'test' }, 0);
    runner.settle();
    expect((await checks.status(test.id, 1000)).state).toBe('passed');
    expect(kept).toHaveLength(1);
  });
});

function never(): never {
  throw new Error('not read');
}
