// chats-read-code 1.5 — which fetch failures in a shared bare are a lost lock
// race, and the retry itself with the run and the sleep injected.

import { describe, expect, it, vi } from 'vitest';

import { BARE_LOCK_RETRY_DELAYS_MS, isBareLockError, retryBareLock } from './bare-lock-error.js';

describe('isBareLockError', () => {
  it.each([
    "error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/src/x/_repos/x.git/refs/remotes/origin/main.lock': File exists.",
    "fatal: Unable to create '/src/x/_repos/x.git/packed-refs.lock': File exists.\n\nAnother git process seems to be running in this repository",
    "error: cannot lock ref 'refs/remotes/origin/feature/a': is at 7047345a1b but expected edb425e9c2",
    ' ! edb425e..7047345  main       -> origin/main  (unable to update local ref)',
    'error: could not lock config file config: File exists',
    "error: some ref 'refs/remotes/origin/main' is at 1a2b3c but expected 4d5e6f",
  ])('reads a lost lock race: %s', (message) => {
    expect(isBareLockError(message)).toBe(true);
  });

  it.each([
    'fatal: unable to access https://github.com/x/y.git/: gnutls_handshake() failed',
    'fatal: Authentication failed for https://github.com/x/y.git/',
    "fatal: couldn't find remote ref refs/heads/nope",
    'fatal: repository not found',
    "fatal: destination path '/src/x.git' already exists and is not an empty directory.",
  ])('reads nothing else as one: %s', (message) => {
    expect(isBareLockError(message)).toBe(false);
  });
});

describe('retryBareLock', () => {
  const lock = new Error(
    "error: cannot lock ref 'refs/remotes/origin/main': Unable to create '/b.git/refs/remotes/origin/main.lock': File exists.",
  );

  it('tries a lock race again, after each delay, until it lands, and returns its value', async () => {
    const run = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(lock)
      .mockRejectedValueOnce(lock)
      .mockResolvedValue('done');
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryBareLock(run, sleep, [10, 20, 30])).resolves.toBe('done');
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
  });

  it('gives up after the last delay with the last error', async () => {
    const run = vi.fn<() => Promise<void>>().mockRejectedValue(lock);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryBareLock(run, sleep, [10, 20])).rejects.toBe(lock);
    expect(run).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
  });

  it('never retries anything that is not a lock race', async () => {
    const auth = new Error('fatal: Authentication failed for https://github.com/x/y.git/');
    const run = vi.fn<() => Promise<void>>().mockRejectedValue(auth);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryBareLock(run, sleep, [10])).rejects.toBe(auth);
    expect(run).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('waits the default delays when none are given', async () => {
    const run = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(lock)
      .mockRejectedValueOnce(lock)
      .mockRejectedValueOnce(lock)
      .mockResolvedValue();
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await retryBareLock(run, sleep);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([...BARE_LOCK_RETRY_DELAYS_MS]);
    expect(BARE_LOCK_RETRY_DELAYS_MS).toEqual([500, 2000, 5000]);
  });
});
