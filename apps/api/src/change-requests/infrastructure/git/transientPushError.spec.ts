// failures-always-visible 1.5 — which push failures are tried again, and the
// retry itself with the push and the sleep injected.

import pino from 'pino';
import { GitError } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLogger } from '../../../logger.js';
import { gitLimitsOf } from '../../core/domain/git-limits.js';
import { isTransientPushError, retryTransientPush } from './transientPushError.js';

describe('isTransientPushError', () => {
  it.each([
    'fatal: unable to access https://github.com/x/y.git/: gnutls_handshake() failed: The TLS connection was non-properly terminated.',
    'fatal: unable to access: OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to github.com:443',
    'error: RPC failed; curl 56 Recv failure: Connection reset by peer',
    'fatal: unable to access: Failed to connect to github.com port 443: Connection timed out',
    'fatal: unable to access: Could not resolve host: github.com',
    'fatal: the remote end hung up unexpectedly',
    // The GitHub App token request before the push (CR-15, prod 2026-11-04).
    'Connect Timeout Error (attempted address: api.github.com:443, timeout: 10000ms)',
    'fetch failed',
    'request to https://api.github.com/app/installations/1/access_tokens failed, reason: read ECONNRESET',
    'getaddrinfo EAI_AGAIN api.github.com',
  ])('retries a dropped connection: %s', (message) => {
    expect(isTransientPushError(message)).toBe(true);
  });

  it.each([
    'fatal error in commit_refs',
    'remote: fatal error in commit_refs\n ! [remote rejected] feature/cr-10 -> feature/cr-10 (failure)',
  ])('retries GitHub commit_refs transaction failure: %s', (message) => {
    expect(isTransientPushError(message)).toBe(true);
  });

  // review-panels 4.6: two pushes of one branch in one gate round; the one that
  // loses the remote's compare-and-swap is tried again.
  it('retries a lost race on the remote ref lock, though it reads [remote rejected]', () => {
    expect(
      isTransientPushError(
        "remote: error: cannot lock ref 'refs/heads/feature/cr-1-gate-activity-panel': is at 7047345a1b but expected edb425e9c2\nTo /data/fixtures/x.git\n ! [remote rejected] feature/cr-1-gate-activity-panel -> feature/cr-1-gate-activity-panel (failed to update ref)",
      ),
    ).toBe(true);
  });

  it.each([
    ' ! [rejected]        feature/cr-1 -> feature/cr-1 (non-fast-forward)',
    ' ! [rejected]        feature/cr-1 -> feature/cr-1 (stale info)',
    'remote: Permission to x/y.git denied to bot.\nfatal: unable to access: The requested URL returned error: 403',
    'fatal: Authentication failed for https://github.com/x/y.git/',
    ' ! [remote rejected] feature/cr-1 -> feature/cr-1 (pre-receive hook declined)',
    'fatal: the remote end hung up unexpectedly\n ! [rejected] main -> main (non-fast-forward)',
    'error: src refspec feature/cr-1 does not match any',
  ])('never retries a rejection or anything else: %s', (message) => {
    expect(isTransientPushError(message)).toBe(false);
  });
});

describe('retryTransientPush', () => {
  const tls = new Error(
    'gnutls_handshake() failed: The TLS connection was non-properly terminated.',
  );

  it('tries a TLS failure again, after each delay, until it lands', async () => {
    const push = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(tls)
      .mockRejectedValueOnce(tls)
      .mockResolvedValue();
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await retryTransientPush(push, sleep, [10, 20, 30]);
    expect(push).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
  });

  it('gives up after the last delay with the last error', async () => {
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(tls);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryTransientPush(push, sleep, [10, 20, 30])).rejects.toBe(tls);
    expect(push).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it('bounds retries of the GitHub commit_refs failure and retains the cause', async () => {
    const failure = new Error(
      'remote: fatal error in commit_refs\n ! [remote rejected] branch -> branch (failure)',
    );
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(failure);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryTransientPush(push, sleep, [1, 2])).rejects.toBe(failure);
    expect(push).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[1], [2]]);
  });

  it('never tries a rejection again', async () => {
    const rejected = new Error(' ! [rejected] feature/cr-1 -> feature/cr-1 (non-fast-forward)');
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(rejected);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryTransientPush(push, sleep, [10])).rejects.toBe(rejected);
    expect(push).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('preserves the declared default 2/5/10 second backoff', async () => {
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(tls);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(retryTransientPush(push, sleep)).rejects.toBe(tls);
    expect(push).toHaveBeenCalledTimes(4);
    expect(sleep.mock.calls).toEqual([[2000], [5000], [10_000]]);
  });

  it.each([0, 1, 5])('stops at the supplied frozen retry bound: %i', async (maxRetries) => {
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(tls);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(
      retryTransientPush(push, sleep, { ...gitLimitsOf(null).push, maxRetries }),
    ).rejects.toBe(tls);
    expect(push).toHaveBeenCalledTimes(maxRetries + 1);
    expect(sleep).toHaveBeenCalledTimes(maxRetries);
    if (maxRetries === 5)
      expect(sleep.mock.calls).toEqual([[2000], [5000], [10_000], [10_000], [10_000]]);
  });

  it('uses the supplied delay settings without another hard-coded ceiling', async () => {
    const push = vi.fn<() => Promise<void>>().mockRejectedValue(tls);
    const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
    await expect(
      retryTransientPush(push, sleep, {
        maxRetries: 4,
        initialDelayMs: 3,
        backoffCoefficient: 2,
        maxDelayMs: 10,
      }),
    ).rejects.toBe(tls);
    expect(sleep.mock.calls).toEqual([[3], [6], [10], [10]]);
  });

  // run-logging 10.2: a retried push was silent.
  describe('each retry is logged', () => {
    const base = getLogger() as unknown as Record<symbol, unknown>;
    const logger = getLogger();
    let original: unknown;
    let level: string;
    let lines: Record<string, unknown>[];

    beforeEach(() => {
      lines = [];
      level = logger.level;
      logger.level = 'debug';
      original = base[pino.symbols.streamSym];
      base[pino.symbols.streamSym] = {
        write: (chunk: string) => {
          lines.push(JSON.parse(chunk) as Record<string, unknown>);
        },
      };
    });

    afterEach(() => {
      base[pino.symbols.streamSym] = original;
      logger.level = level;
    });

    it('at warn, with the attempt, the delay and the error, the authed URL scrubbed', async () => {
      // simple-git's own error: its task holds the command line, the authed URL with it.
      const authed = 'https://x-access-token:ghs_secret0123456789abcdefghij@github.com/x/y.git';
      const dropped = new GitError(
        {
          commands: ['push', authed, 'feature/cr-1'],
          // eslint-disable-next-line unicorn/text-encoding-identifier-case -- simple-git's type spells it so
          format: 'utf-8',
          parser: (out: string) => out,
        },
        `fatal: unable to access '${authed}/': Could not resolve host: github.com`,
      );
      const push = vi.fn<() => Promise<void>>().mockRejectedValueOnce(dropped).mockResolvedValue();
      const sleep = vi.fn<(ms: number) => Promise<void>>().mockResolvedValue();
      await retryTransientPush(push, sleep, [10, 20]);
      const retries = lines.filter((line) => line['msg'] === 'git.push.retry');
      expect(retries).toEqual([
        expect.objectContaining({
          level: 'warn',
          attempt: 1,
          delayMs: 10,
          err: expect.objectContaining({ message: expect.stringContaining('github.com') }),
        }),
      ]);
      expect(JSON.stringify(retries)).not.toContain('ghs_secret0123456789abcdefghij');
      expect(retries[0]?.['err']).not.toHaveProperty('task');
    });

    it('logs nothing for a push that lands, or one that is refused', async () => {
      await retryTransientPush(() => Promise.resolve(), vi.fn(), [10]);
      const rejected = new Error(' ! [rejected] feature/cr-1 -> feature/cr-1 (non-fast-forward)');
      await expect(retryTransientPush(() => Promise.reject(rejected), vi.fn(), [10])).rejects.toBe(
        rejected,
      );
      expect(lines.filter((line) => line['msg'] === 'git.push.retry')).toEqual([]);
    });
  });
});
