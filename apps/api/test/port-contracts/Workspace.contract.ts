import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  IWorkspace,
  WorkspaceDescriptor,
} from '../../src/change-requests/core/ports/Workspace.port.js';

export function describeWorkspaceContract(
  name: string,
  factory: () => Promise<{
    port: IWorkspace;
    cr: WorkspaceDescriptor;
    teardown?(): Promise<void>;
  }>,
): void {
  describe(`IWorkspace — ${name}`, () => {
    let harness: Awaited<ReturnType<typeof factory>>;
    beforeAll(async () => {
      harness = await factory();
    });
    afterAll(async () => {
      await harness.teardown?.();
    });
    it('returns null for an absent CR-relative file', async () => {
      expect(await harness.port.open(harness.cr).read('missing.md')).toBeNull();
    });
    it('returns null when the worktree has already disappeared', async () => {
      const missing = harness.port.open({
        worktreePath: `${harness.cr.worktreePath}/missing`,
        crDocsDir: '_rogo/change-requests/CR-1-x',
      });
      expect(await missing.read('plan.yaml')).toBeNull();
    });
    it('roundtrips exact UTF-8, replacing whole contents', async () => {
      const session = harness.port.open(harness.cr);
      await session.write('design/nested.md', 'λ\n'.repeat(150_000));
      expect(await session.read('design/nested.md')).toBe('λ\n'.repeat(150_000));
      await session.write('design/nested.md', 'replacement');
      expect(await session.read('design/nested.md')).toBe('replacement');
    });
    it('replaces a folder whole, and nothing beside it', async () => {
      const session = harness.port.open(harness.cr);
      await session.write('kept.md', 'kept');
      await session.replaceFolder('files', [
        { path: 'a/one.txt', content: Buffer.from('one') },
        { path: 'two.txt', content: Buffer.from('two') },
      ]);
      await session.replaceFolder('files', [{ path: 'a/three.txt', content: Buffer.from('3') }]);
      expect(await session.read('files/a/three.txt')).toBe('3');
      expect(await session.read('files/a/one.txt')).toBeNull();
      expect(await session.read('files/two.txt')).toBeNull();
      expect(await session.read('kept.md')).toBe('kept');
      await expect(async () =>
        session.replaceFolder('files', [{ path: '../out', content: Buffer.from('x') }]),
      ).rejects.toThrow();
      expect(await session.read('files/a/three.txt')).toBe('3');
    });
    it('isolates CR folders', async () => {
      const other = harness.port.open({
        ...harness.cr,
        crDocsDir: '_rogo/change-requests/CR-2-other',
      });
      expect(await other.read('design/nested.md')).toBeNull();
    });
    it('rejects traversal, absolute and ambiguous paths for reads and writes', async () => {
      const session = harness.port.open(harness.cr);
      for (const file of [
        '',
        '../escape',
        '/outside',
        'x/../../escape',
        './x',
        'x//y',
        String.raw`x\y`,
        'x\0y',
      ]) {
        await expect(async () => session.read(file)).rejects.toThrow();
        await expect(async () => session.write(file, 'bad')).rejects.toThrow();
      }
    });
    it('rejects descriptors outside a single CR directory', () => {
      for (const directory of [
        '../outside',
        '.',
        '_rogo/change-requests',
        '_rogo/change-requests/CR-1-x/steps',
      ]) {
        expect(() => harness.port.open({ ...harness.cr, crDocsDir: directory })).toThrow();
      }
    });
  });
}
