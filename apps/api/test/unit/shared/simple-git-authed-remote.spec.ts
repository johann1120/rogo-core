// _plans/push-failure-and-redo-recovery.md 1.3 — the GitHub App token a push, a fetch or a clone
// is given is retried as a dropped push is. CR-15 (prod, 2026-11-04): one connect timeout to
// api.github.com parked a step whose commit was already made, before `git push` ever ran.

import { describe, expect, it, vi } from 'vitest';

import { authedRemote } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const HOSTED = 'https://github.com/acme/app.git';
const POLICY = { maxRetries: 3, initialDelayMs: 1, backoffCoefficient: 1, maxDelayMs: 1 };
const timeout = (): Error =>
  new Error('Connect Timeout Error (attempted address: api.github.com:443, timeout: 10000ms)');

describe('authedRemote', () => {
  it('a token request that times out once and then answers gives the authed URL', async () => {
    const getAuthenticatedUrl = vi
      .fn<(url: string) => Promise<string>>()
      .mockRejectedValueOnce(timeout())
      .mockResolvedValueOnce('https://x-access-token:t@github.com/acme/app.git');
    const sleep = vi.fn(() => Promise.resolve());

    const remote = await authedRemote({ getAuthenticatedUrl }, HOSTED, 'origin', POLICY, sleep);

    expect(remote).toBe('https://x-access-token:t@github.com/acme/app.git');
    expect(getAuthenticatedUrl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('a token request that keeps timing out throws the timeout, after the policy’s retries', async () => {
    const getAuthenticatedUrl = vi.fn(() => Promise.reject(timeout()));
    const sleep = vi.fn(() => Promise.resolve());

    await expect(
      authedRemote({ getAuthenticatedUrl }, HOSTED, 'origin', POLICY, sleep),
    ).rejects.toThrow(/Connect Timeout Error/);
    expect(getAuthenticatedUrl).toHaveBeenCalledTimes(POLICY.maxRetries + 1);
  });

  it('a refused credential is not tried again', async () => {
    const getAuthenticatedUrl = vi.fn(() =>
      Promise.reject(new Error('A JSON web token could not be decoded: 401')),
    );
    const sleep = vi.fn(() => Promise.resolve());

    await expect(
      authedRemote({ getAuthenticatedUrl }, HOSTED, 'origin', POLICY, sleep),
    ).rejects.toThrow(/could not be decoded/);
    expect(getAuthenticatedUrl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('a URL that needs no token asks for none', async () => {
    const getAuthenticatedUrl = vi.fn(() => Promise.reject(timeout()));

    expect(await authedRemote({ getAuthenticatedUrl }, 'file:///x.git', 'origin')).toBe('origin');
    expect(getAuthenticatedUrl).not.toHaveBeenCalled();
  });
});
