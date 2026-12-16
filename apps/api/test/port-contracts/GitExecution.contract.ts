import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitExecutionClient } from '../../src/shared/infrastructure/git/GitExecution.js';

export const GIT_CONTRACT_VALUE = '  a value with spaces and 雪  ';
export const GIT_CONTRACT_BYTES = Buffer.from([0, 255, 10, 13, 92, 34, 195, 169, 0]);
export interface GitExecutionHarness {
  execution: GitExecutionClient;
  directory: string;
  binaryObject: string;
  close: () => Promise<void>;
}

// Both transports expose Git's existing output semantics. The raw byte seam is
// lossless; text decoding and SimpleGit's optional trimming remain explicit.
export function gitExecutionContract(
  name: string,
  create: () => Promise<GitExecutionHarness>,
): void {
  describe(`Git execution — ${name}`, () => {
    let harness: GitExecutionHarness;
    beforeEach(async () => {
      harness = await create();
    });
    afterEach(async () => {
      await harness.close();
    });

    it('returns a non-thenable client root and supports sequential public command chains', async () => {
      const root = harness.execution.client(harness.directory);
      expect(await Promise.resolve(root)).toBe(root);
      const value = await root
        .raw(['rev-parse', '--is-inside-work-tree'])
        .raw(['config', '--get', 'contract.value']);
      expect(value).toBe(`${GIT_CONTRACT_VALUE}\n`);
    });

    it('preserves whitespace in raw/text replies and trims only when explicitly configured', async () => {
      expect(
        await harness.execution.execFile(['config', '--get', 'contract.value'], {
          cwd: harness.directory,
        }),
      ).toEqual({ stdout: `${GIT_CONTRACT_VALUE}\n`, stderr: '' });
      expect(
        await harness.execution
          .client(harness.directory, { trimmed: true })
          .raw(['config', '--get', 'contract.value']),
      ).toBe(GIT_CONTRACT_VALUE.trim());
    });

    it('retains per-client config and environment without leaking into another client', async () => {
      expect(
        await harness.execution
          .client(harness.directory, { config: ['contract.value=override'] })
          .raw(['config', '--get', 'contract.value']),
      ).toBe('override\n');
      const isolated = harness.execution.client(harness.directory).env({
        ...(process.env['PATH'] === undefined ? {} : { PATH: process.env['PATH'] }),
        ...(process.env['HOME'] === undefined ? {} : { HOME: process.env['HOME'] }),
        GIT_AUTHOR_NAME: 'Contract Person',
        GIT_AUTHOR_EMAIL: 'contract@example.test',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00+0000',
      });
      expect(await isolated.raw(['var', 'GIT_AUTHOR_IDENT'])).toBe(
        'Contract Person <contract@example.test> 946684800 +0000\n',
      );
      expect(
        await harness.execution
          .client(harness.directory)
          .raw(['config', '--get', 'contract.value']),
      ).toBe(`${GIT_CONTRACT_VALUE}\n`);
    });

    it('returns every binary byte without text conversion', async () => {
      const reply = await harness.execution.execute({
        cwd: harness.directory,
        args: ['cat-file', 'blob', harness.binaryObject],
      });
      expect(reply.stdout).toEqual(GIT_CONTRACT_BYTES);
      expect(reply.stderr).toEqual(Buffer.alloc(0));
    });

    it('retains nonzero exit status and stderr, and a failure leaves later work executable', async () => {
      await expect(
        harness.execution.execFile(['rev-parse', '--verify', 'missing-contract-ref'], {
          cwd: harness.directory,
        }),
      ).rejects.toMatchObject({ code: 128, stderr: expect.stringContaining('fatal:') });
      await expect(
        harness.execution
          .client(harness.directory)
          .raw(['rev-parse', '--verify', 'missing-contract-ref']),
      ).rejects.toBeInstanceOf(Error);
      expect(
        (
          await harness.execution.execFile(['config', '--get', 'contract.value'], {
            cwd: harness.directory,
          })
        ).stdout,
      ).toBe(`${GIT_CONTRACT_VALUE}\n`);
    });

    it('refuses pre-aborted raw and client operations before starting Git', async () => {
      const signal = AbortSignal.abort();
      await expect(
        harness.execution.execute({
          cwd: harness.directory,
          args: ['config', '--get', 'contract.value'],
          signal,
        }),
      ).rejects.toMatchObject({ reason: 'cancelled' });
      await expect(
        harness.execution
          .client(harness.directory, {}, { signal })
          .raw(['config', '--get', 'contract.value']),
      ).rejects.toMatchObject({ reason: 'cancelled' });
    });
  });
}
