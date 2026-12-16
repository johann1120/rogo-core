import { PassThrough } from 'node:stream';
import type { SimpleGit, SimpleGitOptions } from 'simple-git';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitLogCoChangeIndex } from '../../../src/governance/infrastructure/git/GitLogCoChangeIndex.js';
import { RuntimeOperations } from '../../../src/platform/core/runtime-diagnostics/operations.js';
import { GitRunCodeArchive } from '../../../src/run-insights/infrastructure/git/run-record/GitRunCodeArchive.js';
import {
  GitAdmission,
  GitExecutionAbortedError,
  GitQueueFullError,
} from '../../../src/shared/infrastructure/git/GitAdmission.js';
import { GitExecution } from '../../../src/shared/infrastructure/git/GitExecution.js';
import { gitRepositoryLocation } from '../../../src/shared/infrastructure/git/GitRepository.js';

const tick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('process-wide Git admission', () => {
  afterEach(() => vi.useRealTimers());

  it('bounds mixed repositories, skips busy repositories fairly, and releases failed leases', async () => {
    const gate = new GitAdmission({ processes: 2, perRepository: 1 });
    const a = deferred<string>();
    const b = deferred<string>();
    const starts: string[] = [];
    const first = gate.run('a', () => {
      starts.push('a1');
      return a.promise;
    });
    const next = gate.run('a', () => {
      starts.push('a2');
      return Promise.reject(new Error('failed'));
    });
    const failed = expect(next).rejects.toThrow('failed');
    const other = gate.run('b', () => {
      starts.push('b');
      return b.promise;
    });
    await tick();
    expect(starts).toEqual(['a1', 'b']);
    expect(gate.snapshot()).toEqual({ active: 2, queued: 1, repositories: 2 });
    a.resolve('one');
    await first;
    await failed;
    b.resolve('two');
    await other;
    expect(starts).toEqual(['a1', 'b', 'a2']);
    expect(gate.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
  });

  it('rejects bounded queues and cancels queued work without starting it', async () => {
    const gate = new GitAdmission({ processes: 1, queued: 2, queuedPerRepository: 1 });
    const hold = deferred<boolean>();
    const controller = new AbortController();
    const queuedWork = vi.fn();
    const active = gate.run('a', () => hold.promise);
    const queued = gate.run('b', queuedWork, { signal: controller.signal });
    const rejected = expect(queued).rejects.toBeInstanceOf(GitExecutionAbortedError);
    await expect(gate.run('b', queuedWork)).rejects.toBeInstanceOf(GitQueueFullError);
    controller.abort();
    await rejected;
    expect(queuedWork).not.toHaveBeenCalled();
    hold.resolve(true);
    await active;
    expect(gate.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
  });

  it('retains the running slot after cancellation until the transport confirms termination', async () => {
    const gate = new GitAdmission({ processes: 1 });
    const hold = deferred<boolean>();
    const controller = new AbortController();
    let signal: AbortSignal | undefined;
    const active = gate.run(
      'a',
      (given) => {
        signal = given;
        return hold.promise;
      },
      { signal: controller.signal },
    );
    const rejected = expect(active).rejects.toMatchObject({
      reason: 'cancelled',
      code: 'ABORT_ERR',
    });
    const work = vi.fn(() => Promise.resolve('next'));
    const next = gate.run('b', work);
    await tick();
    controller.abort();
    await tick();
    expect(signal?.aborted).toBe(true);
    expect(work).not.toHaveBeenCalled();
    expect(gate.snapshot().active).toBe(1);
    hold.resolve(true);
    await rejected;
    expect(await next).toBe('next');
    expect(gate.snapshot().active).toBe(0);
  });

  it('uses one deadline for queue and execution and refuses pre-aborted work', async () => {
    vi.useFakeTimers();
    const gate = new GitAdmission({ processes: 1, timeoutMs: 100 });
    const hold = deferred<boolean>();
    const active = gate.run('a', () => hold.promise);
    const activeError = expect(active).rejects.toMatchObject({ timedOut: true });
    const work = vi.fn();
    const queued = gate.run('b', work, { timeoutMs: 50 });
    const queuedError = expect(queued).rejects.toMatchObject({ reason: 'deadline' });
    await vi.advanceTimersByTimeAsync(100);
    await queuedError;
    expect(work).not.toHaveBeenCalled();
    expect(gate.snapshot().active).toBe(1);
    hold.resolve(true);
    await activeError;
    await expect(gate.run('c', work, { signal: AbortSignal.abort() })).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(gate.snapshot().active).toBe(0);
  });

  it('publishes bounded metadata once and diagnostics failures cannot fail Git', async () => {
    const observations = new RuntimeOperations(2);
    const gate = new GitAdmission({}, observations, () => 5);
    for (let i = 0; i < 3; i++)
      await gate.run(
        'repo-secret',
        (_signal, observer) => {
          observer.spawned(1);
          return Promise.resolve('body-secret');
        },
        { operation: 'read' },
      );
    expect(observations.read()).toHaveLength(2);
    expect(observations.read()[0]).toMatchObject({
      operation: 'read',
      state: 'completed',
      processes: 1,
      spawnMs: 1,
    });
    expect(JSON.stringify(observations.read())).not.toContain('secret');
    const failedSink = new GitAdmission(
      {},
      {
        record: () => {
          throw new Error('sink');
        },
      },
    );
    expect(await failedSink.run('repo', () => Promise.resolve(1))).toBe(1);
  });

  it('rejects late replies and expired queued starts even before a blocked-loop timeout callback runs', async () => {
    let now = 0;
    const gate = new GitAdmission({ processes: 1, timeoutMs: 10 }, undefined, () => now);
    const active = gate.run('a', () => {
      now = 11;
      return Promise.resolve('late');
    });
    const queuedWork = vi.fn(() => Promise.resolve('never started'));
    const queued = gate.run('b', queuedWork);
    await expect(active).rejects.toMatchObject({ reason: 'deadline' });
    await expect(queued).rejects.toMatchObject({ reason: 'deadline' });
    expect(queuedWork).not.toHaveBeenCalled();
    expect(gate.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
  });
});

describe('shared Git client and raw execution seam', () => {
  it('enforces repository and process limits across different adapters and fresh adapter instances', async () => {
    const held = deferred<boolean>();
    const starts: string[] = [];
    const execution = new GitExecution(
      { processes: 2, perRepository: 1 },
      {
        repositoryOf: (cwd) => Promise.resolve(cwd),
        clientFactory: (cwd) => {
          const client = {
            outputHandler: vi.fn(),
            raw: async (args: string[]) => {
              starts.push(`${cwd}:${args[0] ?? ''}`);
              if (args[0] === 'log') await held.promise;
              return args[0] === 'show' ? 'complete file' : '';
            },
          };
          return client as unknown as SimpleGit;
        },
      },
    );
    const first = new GitLogCoChangeIndex(execution).partners('/source/target.git', ['file.ts']);
    const second = new GitLogCoChangeIndex(execution).partners('/source/other.git', ['file.ts']);
    await tick();
    const archive = new GitRunCodeArchive('/source', () => Promise.resolve('target'), execution);
    const file = archive.readFile('repository', 'sha', 'file.ts');
    await tick();
    expect(starts).toEqual(['/source/target.git:log', '/source/other.git:log']);
    expect(execution.admission.snapshot()).toEqual({ active: 2, queued: 1, repositories: 2 });
    held.resolve(true);
    await Promise.all([first, second]);
    expect(await file).toBe('complete file');
    expect(starts).toHaveLength(3);
    expect(execution.admission.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
  });

  it('shares one scheduler across fresh clients and raw transports, preserving roots, chaining and env isolation', async () => {
    const hold = deferred<boolean>();
    const starts: string[] = [];
    const envs: NodeJS.ProcessEnv[] = [];
    const observer = new RuntimeOperations();
    const admission = new GitAdmission({ processes: 1 }, observer);
    const factory = (_dir: string, options: Partial<SimpleGitOptions>): SimpleGit => {
      let env: NodeJS.ProcessEnv = {};
      let output: Parameters<SimpleGit['outputHandler']>[0] | undefined;
      const client = {
        env: (given: NodeJS.ProcessEnv) => {
          env = given;
          return client;
        },
        outputHandler: (given: Parameters<SimpleGit['outputHandler']>[0]) => {
          output = given;
          return client;
        },
        raw: async (args: string[]) => {
          expect(options.maxConcurrentProcesses).toBe(1);
          expect(options.completion).toEqual({ onClose: true, onExit: false });
          starts.push(args[0] ?? '');
          envs.push(env);
          output?.('git', new PassThrough(), new PassThrough(), args);
          if (args[0] === 'first') await hold.promise;
          return args[0];
        },
      };
      return client as unknown as SimpleGit;
    };
    const execution = new GitExecution(
      {},
      {
        admission,
        clientFactory: factory,
        repositoryOf: (cwd) => Promise.resolve(cwd),
        processRunner: (_request, _signal, observed) => {
          starts.push('raw');
          observed.spawned(2);
          return Promise.resolve({ stdout: Buffer.from('raw\n'), stderr: Buffer.alloc(0) });
        },
      },
    );
    const root = execution.client('/a').env({ GIT_INDEX_FILE: 'one' });
    expect(await Promise.resolve(root)).toBe(root);
    const chain = root.raw(['first']).raw(['second']);
    await tick();
    const other = execution.client('/b').raw(['other']);
    const raw = execution.execFile(['status'], { cwd: '/c' });
    await tick();
    expect(starts).toEqual(['first']);
    hold.resolve(true);
    expect(await chain).toBe('second');
    expect(await other).toBe('other');
    expect(await raw).toEqual({ stdout: 'raw\n', stderr: '' });
    expect(envs).toEqual([{ GIT_INDEX_FILE: 'one' }, {}, { GIT_INDEX_FILE: 'one' }]);
    expect(admission.snapshot()).toEqual({ active: 0, queued: 0, repositories: 0 });
    expect(observer.read()).toHaveLength(4);
    expect(observer.read().filter((row) => row.spawnMs === null)).toHaveLength(3);
  });

  it('uses operation environment for repository resolution and lets explicit client env override it', async () => {
    const resolved: string[] = [];
    const environments: NodeJS.ProcessEnv[] = [];
    const execution = new GitExecution(
      {},
      {
        repositoryOf: (cwd) => {
          resolved.push(cwd);
          return Promise.resolve(cwd);
        },
        clientFactory: () => {
          const client = {
            env: (env: NodeJS.ProcessEnv) => {
              environments.push(env);
              return client;
            },
            outputHandler: () => client,
            raw: () => Promise.resolve('ok'),
          };
          return client as unknown as SimpleGit;
        },
      },
    );
    const client = execution.client('/work', {}, { env: { GIT_DIR: '/operation' } });
    await client.raw(['status']);
    await client.env({ GIT_DIR: '/explicit' }).raw(['status']);
    expect(resolved).toEqual(['/operation', '/explicit']);
    expect(environments).toEqual([{ GIT_DIR: '/operation' }, { GIT_DIR: '/explicit' }]);
  });

  it('resolves explicit bare and changed-directory arguments before process admission', () => {
    expect(gitRepositoryLocation('/original', ['--git-dir=/bare', 'status'])).toBe('/bare');
    expect(
      gitRepositoryLocation('/original', [
        '-C',
        '/elsewhere',
        '--git-dir',
        '.git',
        'show',
        '--git-dir=ignored',
      ]),
    ).toBe('/elsewhere/.git');
    expect(gitRepositoryLocation('/original', ['status'], { GIT_DIR: '/environment' })).toBe(
      '/environment',
    );
  });
});
