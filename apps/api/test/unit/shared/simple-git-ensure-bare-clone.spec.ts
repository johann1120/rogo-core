// chats-read-code 1.5 — `ensureBareClone` runs one at a time per repository in
// one process, waits for the one before it only so long, and absorbs a lost
// ref-lock race on the fetch. The queue cases need no git: the injected
// `resolveRepoRoot` is the first thing a run does, so when it is called says
// when the run started, and rejecting it settles the run.

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  BARE_QUEUE_DEADLINE_MS,
  SimpleGitService,
} from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }) };
});

interface Deferred {
  resolve: (root: string) => void;
  reject: (error: Error) => void;
}

// A resolver that records every call and hands back a promise the test settles.
function recordingResolver(): {
  calls: string[];
  pending: Deferred[];
  resolveRepoRoot: (repoId: string) => Promise<string>;
} {
  const calls: string[] = [];
  const pending: Deferred[] = [];
  return {
    calls,
    pending,
    resolveRepoRoot: (repoId) => {
      calls.push(repoId);
      return new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      });
    },
  };
}

function service(
  resolveRepoRoot: (repoId: string) => Promise<string>,
  deadlineMs?: number,
): SimpleGitService {
  return new SimpleGitService(
    '/nowhere',
    new FakeGitAuthProvider(),
    resolveRepoRoot,
    () => Promise.resolve('cr-1-x'),
    undefined,
    'unknown',
    deadlineMs,
  );
}

function chains(svc: SimpleGitService): Map<string, unknown> {
  return (svc as unknown as { bareChains: Map<string, unknown> }).bareChains;
}

// Lets every queued microtask (and promise chain) run.
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('SimpleGitService.ensureBareClone — the per-repository queue', () => {
  beforeEach(() => {
    warn.mockClear();
  });

  it('runs two calls on one repository one after the other', async () => {
    const r = recordingResolver();
    const svc = service(r.resolveRepoRoot);
    const first = svc.ensureBareClone('repo-1', 'file:///origin.git');
    const second = svc.ensureBareClone('repo-1', 'file:///origin.git');
    await flush();
    expect(r.calls).toEqual(['repo-1']);

    r.pending[0]?.reject(new Error('first failed'));
    await expect(first).rejects.toThrow('first failed');
    await flush();
    // A failure releases the queue as a success does.
    expect(r.calls).toEqual(['repo-1', 'repo-1']);

    r.pending[1]?.reject(new Error('second failed'));
    await expect(second).rejects.toThrow('second failed');
    await flush();
    // Nothing queued behind it: the entry is gone, so the map does not grow.
    expect(chains(svc).size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the entry while a later call is still queued on it', async () => {
    const r = recordingResolver();
    const svc = service(r.resolveRepoRoot);
    const first = svc.ensureBareClone('repo-1', 'file:///origin.git');
    const second = svc.ensureBareClone('repo-1', 'file:///origin.git');
    await flush();
    r.pending[0]?.reject(new Error('one'));
    await expect(first).rejects.toThrow('one');
    await flush();
    expect(chains(svc).size).toBe(1);
    r.pending[1]?.reject(new Error('two'));
    await expect(second).rejects.toThrow('two');
    await flush();
    expect(chains(svc).size).toBe(0);
  });

  it('does not block a different repository', async () => {
    const r = recordingResolver();
    const svc = service(r.resolveRepoRoot);
    const first = svc.ensureBareClone('repo-1', 'file:///one.git');
    const other = svc.ensureBareClone('repo-2', 'file:///two.git');
    await flush();
    expect(r.calls).toEqual(['repo-1', 'repo-2']);
    r.pending[0]?.reject(new Error('a'));
    r.pending[1]?.reject(new Error('b'));
    await expect(first).rejects.toThrow('a');
    await expect(other).rejects.toThrow('b');
  });

  it('gives up waiting at the deadline, runs anyway and says so', async () => {
    vi.useFakeTimers();
    try {
      const r = recordingResolver();
      const svc = service(r.resolveRepoRoot, 1000);
      const hung = svc.ensureBareClone('repo-1', 'file:///origin.git');
      const queued = svc.ensureBareClone('repo-1', 'file:///origin.git');
      await vi.advanceTimersByTimeAsync(999);
      expect(r.calls).toEqual(['repo-1']);
      expect(warn).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(r.calls).toEqual(['repo-1', 'repo-1']);
      expect(warn).toHaveBeenCalledWith(
        { repoId: 'repo-1', deadlineMs: 1000 },
        'git.bare.queue_deadline',
      );

      r.pending[1]?.reject(new Error('queued'));
      r.pending[0]?.reject(new Error('hung'));
      await expect(queued).rejects.toThrow('queued');
      await expect(hung).rejects.toThrow('hung');
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits 120 s by default', () => {
    expect(BARE_QUEUE_DEADLINE_MS).toBe(120_000);
  });
});
