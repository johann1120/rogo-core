/* eslint-disable security/detect-non-literal-fs-filename -- isolated generated test fixture paths. */
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GitExecution,
  GitOutputLimitError,
  gitRepositoryOf,
} from '../../src/shared/infrastructure/git/GitExecution.js';
import {
  GIT_CONTRACT_BYTES,
  GIT_CONTRACT_VALUE,
  gitExecutionContract,
} from '../port-contracts/GitExecution.contract.js';

const scratch: string[] = [];
async function directory(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'rogo-git-execution-'));
  scratch.push(root);
  return root;
}
async function repository(execution: GitExecution, root: string): Promise<void> {
  await execution.execFile(['init', '-b', 'main'], { cwd: root });
  await execution.execFile(['config', 'user.name', 'Fixture'], { cwd: root });
  await execution.execFile(['config', 'user.email', 'fixture@example.test'], { cwd: root });
  await execution.execFile(['commit', '--allow-empty', '-m', 'fixture'], { cwd: root });
}
async function untilPresent(file: string): Promise<string> {
  let contents = '';
  await vi.waitFor(
    async () => {
      contents = await readFile(file, 'utf8');
      expect(contents).not.toBe('');
    },
    { timeout: 3000, interval: 10 },
  );
  return contents;
}
async function holdingAlias(
  execution: GitExecution,
  root: string,
  name: string,
  stubborn = false,
): Promise<{ args: string[]; started: string; release: string }> {
  const started = path.join(root, `${name}.started`);
  const release = path.join(root, `${name}.release`);
  const script = path.join(root, `${name}.sh`);
  await writeFile(
    script,
    [
      '#!/bin/sh',
      stubborn ? "trap '' TERM" : "trap 'exit 0' INT TERM",
      ...(stubborn ? ['sleep 30 &', `echo "$$ $!" > '${started}'`] : [`echo $$ > '${started}'`]),
      `while [ ! -f '${release}' ]; do sleep 0.02; done`,
    ].join('\n'),
  );
  await execution.execFile(['config', `alias.${name}`, `!sh '${script}'`], { cwd: root });
  return { args: [name], started, release };
}

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

gitExecutionContract('real Git raw and SimpleGit transports', async () => {
  const execution = new GitExecution();
  const root = await directory();
  await repository(execution, root);
  await execution.execFile(['config', 'contract.value', GIT_CONTRACT_VALUE], { cwd: root });
  const object = await execution.execute({
    args: ['hash-object', '-w', '--stdin'],
    cwd: root,
    input: GIT_CONTRACT_BYTES,
  });
  return {
    execution,
    directory: root,
    binaryObject: object.stdout.toString('utf8').trim(),
    close: () => Promise.resolve(),
  };
});

describe('Git execution real lifecycle and repository identity', () => {
  it('classifies bounded output and releases the process slot for the next read', async () => {
    const execution = new GitExecution({ processes: 1 });
    const root = await directory();
    await repository(execution, root);
    const object = await execution.execute({
      args: ['hash-object', '-w', '--stdin'],
      cwd: root,
      input: Buffer.alloc(4096, 65),
    });
    await expect(
      execution.execute({
        args: ['cat-file', 'blob', object.stdout.toString('utf8').trim()],
        cwd: root,
        maxBuffer: 32,
      }),
    ).rejects.toBeInstanceOf(GitOutputLimitError);
    await expect(execution.execFile(['rev-parse', 'HEAD'], { cwd: root })).resolves.toHaveProperty(
      'stdout',
    );
    expect(execution.admission.snapshot().active).toBe(0);
  });

  it('groups a bare clone and linked worktree, and re-reads moved/reconfigured metadata', async () => {
    const execution = new GitExecution();
    const root = await directory();
    await repository(execution, root);
    const bare = path.join(root, 'bare.git');
    const linked = path.join(root, 'linked');
    await execution.execFile(['clone', '--bare', root, bare], { cwd: root });
    await execution.execFile(
      ['-c', 'safe.bareRepository=all', 'worktree', 'add', '--detach', linked, 'HEAD'],
      { cwd: bare },
    );
    expect(await gitRepositoryOf(linked)).toBe(await realpath(bare));
    expect(await gitRepositoryOf(bare)).toBe(await realpath(bare));
    const moved = path.join(root, 'moved');
    await rename(linked, moved);
    expect(await gitRepositoryOf(moved)).toBe(await realpath(bare));
    await writeFile(path.join(moved, '.git'), `gitdir: ${path.join(root, '.git')}\n`);
    expect(await gitRepositoryOf(moved)).toBe(await realpath(path.join(root, '.git')));
  });

  it('cancels queued mixed-transport work without spawning it and releases a running raw group only after close', async () => {
    const execution = new GitExecution({ processes: 1, perRepository: 1 });
    const root = await directory();
    await repository(execution, root);
    const held = await holdingAlias(execution, root, 'held', true);
    const runningController = new AbortController();
    const running = execution.execFile(held.args, { cwd: root, signal: runningController.signal });
    const rejectedRunning = expect(running).rejects.toMatchObject({ reason: 'cancelled' });
    const pids = (await untilPresent(held.started)).trim().split(' ').map(Number);
    expect(pids).toHaveLength(2);
    expect(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
    const queuedController = new AbortController();
    const queued = execution
      .client(root, {}, { signal: queuedController.signal })
      .raw(['config', 'contract.never', 'written']);
    const rejectedQueued = expect(queued).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.waitFor(() => {
      expect(execution.admission.snapshot().queued).toBe(1);
    });
    queuedController.abort();
    await rejectedQueued;
    runningController.abort();
    expect(execution.admission.snapshot().active).toBe(1);
    await rejectedRunning;
    await vi.waitFor(
      () => {
        for (const pid of pids) {
          let error: unknown;
          try {
            process.kill(pid, 0);
          } catch (caught) {
            error = caught;
          }
          expect(error).toMatchObject({ code: 'ESRCH' });
        }
      },
      {
        timeout: 3000,
        interval: 10,
      },
    );
    expect(execution.admission.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
    await expect(
      execution.execFile(['config', '--get', 'contract.never'], { cwd: root }),
    ).rejects.toMatchObject({ code: 1 });
    expect(await execution.client(root).raw(['rev-parse', '--is-inside-work-tree'])).toBe('true\n');
  });

  it('cancels a running public client operation and retains its slot until its process closes', async () => {
    const execution = new GitExecution({ processes: 1 });
    const root = await directory();
    await repository(execution, root);
    const held = await holdingAlias(execution, root, 'clienthold');
    const controller = new AbortController();
    const running = Promise.resolve(
      execution.client(root, {}, { signal: controller.signal }).raw(held.args),
    );
    const result = running.then(
      () => 'completed',
      () => 'cancelled',
    );
    await untilPresent(held.started);
    controller.abort();
    try {
      await vi.waitFor(
        async () => {
          expect(await Promise.race([result, Promise.resolve('pending')])).toBe('cancelled');
        },
        { timeout: 1000, interval: 10 },
      );
      expect(execution.admission.snapshot().active).toBe(0);
    } finally {
      await writeFile(held.release, 'release');
      await result;
    }
  });

  it('honors explicit --git-dir and -C locations for raw commands', async () => {
    const execution = new GitExecution();
    const first = await directory();
    const second = await directory();
    await repository(execution, first);
    await repository(execution, second);
    await execution.execFile(['config', 'contract.location', 'second'], { cwd: second });
    expect(
      (
        await execution.execFile(
          ['--git-dir', path.join(second, '.git'), 'config', '--get', 'contract.location'],
          { cwd: first },
        )
      ).stdout,
    ).toBe('second\n');
    expect(
      (
        await execution.execFile(['-C', second, 'config', '--get', 'contract.location'], {
          cwd: first,
        })
      ).stdout,
    ).toBe('second\n');
  });
});
