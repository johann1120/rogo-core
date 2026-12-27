import { describe, expect, it } from 'vitest';
import { FakeAskFormatter } from '../../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import type {
  AskHotfixRequest,
  AskSandboxRequest,
  IAskFormatter,
  IAskHotfix,
  IAskSandbox,
} from '../../../src/change-requests/core/ports/AskWorkspace.port.js';

export function askSandboxContract(
  name: string,
  make: () => Promise<{ subject: IAskSandbox; request: AskSandboxRequest }>,
): void {
  describe(`${name}: Ask sandbox port`, () => {
    it('returns a bounded result without mutating its request', async () => {
      const f = await make();
      const before = structuredClone(f.request);
      const result = await f.subject.run(f.request);
      expect(result.output.length).toBeLessThanOrEqual(64_000);
      expect(Number.isInteger(result.exitCode)).toBe(true);
      expect(result.copyMs).toBeGreaterThanOrEqual(0);
      expect(result.snapshot).toEqual({ head: 'head', tree: 'tree' });
      expect(f.request).toEqual(before);
    });
    it('refuses an already cancelled run', async () => {
      const f = await make();
      const controller = new AbortController();
      controller.abort();
      await expect(f.subject.run(f.request, controller.signal)).rejects.toThrow();
    });
  });
}

export function askHotfixContract(
  name: string,
  make: () => Promise<{ subject: IAskHotfix; request: AskHotfixRequest }>,
): void {
  describe(`${name}: Ask hotfix port`, () => {
    it('starts empty, edits its own branch and refuses a stale operation', async () => {
      const f = await make();
      const before = await f.subject.inspect(f.request);
      expect(before).toMatchObject({
        branch: expect.stringMatching(/^hotfix\//),
        head: null,
        tree: null,
      });
      await f.subject.run(f.request, before);
      const after = await f.subject.inspect(f.request);
      expect(after.head).not.toBeNull();
      expect(after.tree).not.toBeNull();
      await expect(
        f.subject.run({ ...f.request, operation: 'commit', edits: [], message: 'Stale' }, before),
      ).rejects.toThrow('changed after approval');
    });
    it('applies an exact replacement on what the call wrote, all or none (7.1)', async () => {
      const whole = await make();
      await whole.subject.run({
        ...whole.request,
        edits: [{ path: 'fix.ts', content: 'fixed twice' }],
      });
      const exact = await make();
      await exact.subject.run({
        ...exact.request,
        edits: [
          { path: 'fix.ts', content: 'fixed' },
          { path: 'fix.ts', old: 'fixed', new: 'fixed twice' },
        ],
      });
      const written = await exact.subject.inspect(exact.request);
      expect(written.tree).toBe((await whole.subject.inspect(whole.request)).tree);
      await expect(
        exact.subject.run({
          ...exact.request,
          edits: [{ path: 'fix.ts', old: 'absent', new: 'x' }],
        }),
      ).rejects.toThrow(/edit 1 \(fix\.ts\): `old` is not in the file/u);
      expect((await exact.subject.inspect(exact.request)).tree).toBe(written.tree);
    });
    it('does not write traversal or .git paths', async () => {
      const f = await make();
      for (const file of ['../outside', '.git/config']) {
        await expect(
          f.subject.run({ ...f.request, edits: [{ path: file, content: 'refused' }] }),
        ).rejects.toThrow();
      }
    });
  });
}

/**
 * The hotfix formats every edit with the repository's fix commands (model-step-tools 7.2): `make`
 * builds the port with these commands and this formatter. A formatter that fails never loses the
 * edit: it is written as edited, and the answer says why.
 */
export function askHotfixFormatContract(
  name: string,
  make: (fix: {
    commands: readonly string[];
    formatter: IAskFormatter;
  }) => Promise<{ subject: IAskHotfix; request: AskHotfixRequest }>,
): void {
  describe(`${name}: Ask hotfix formatting`, () => {
    it('writes what the fix commands leave, and says which files changed', async () => {
      const upper = new FakeAskFormatter((content) => content.toUpperCase());
      const formatted = await make({ commands: ['prettier --write'], formatter: upper });
      const result = await formatted.subject.run({
        ...formatted.request,
        edits: [{ path: 'fix.ts', content: 'fixed' }],
      });
      expect(result.says).toContain('Formatted with `prettier --write`: fix.ts changed.');
      expect(upper.calls[0]).toMatchObject({
        commands: ['prettier --write'],
        files: [{ path: 'fix.ts', content: 'fixed' }],
      });
      const asWritten = await make({ commands: [], formatter: new FakeAskFormatter() });
      await asWritten.subject.run({
        ...asWritten.request,
        edits: [{ path: 'fix.ts', content: 'FIXED' }],
      });
      expect((await formatted.subject.inspect(formatted.request)).tree).toBe(
        (await asWritten.subject.inspect(asWritten.request)).tree,
      );
    });

    it('a failing formatter writes the edit unformatted and says why', async () => {
      const failing = new FakeAskFormatter(
        (content) => content.toUpperCase(),
        new Map([['eslint --fix', 'fix.ts: 1 error']]),
      );
      const f = await make({ commands: ['eslint --fix'], formatter: failing });
      const result = await f.subject.run({
        ...f.request,
        edits: [{ path: 'fix.ts', content: 'fixed' }],
      });
      expect(result.says).toContain('`eslint --fix` exited 1: written as edited, not formatted.');
      expect(result.says).toContain('fix.ts: 1 error');
      const plain = await make({ commands: [], formatter: new FakeAskFormatter() });
      await plain.subject.run({ ...plain.request, edits: [{ path: 'fix.ts', content: 'fixed' }] });
      expect((await f.subject.inspect(f.request)).tree).toBe(
        (await plain.subject.inspect(plain.request)).tree,
      );
    });
  });
}
