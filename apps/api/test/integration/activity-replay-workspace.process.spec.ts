import { randomUUID } from 'node:crypto';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reconstruct, restoreImage } from '../../scripts/activity-bench/reconstruct.js';
import { manifest, sourceSchema } from '../../src/run-insights/core/activity-replay/manifest.js';
import { sha256 } from '../../src/shared/core/domain/content-digest.js';
import {
  captureWorkspace,
  captureWorkspaceFromPack,
  restoreWorkspace,
  verifyPack,
  workspaceDelta,
} from '../../src/shared/infrastructure/git/workspace.js';

describe('activity replay workspace', () => {
  let root: string;
  let source: string;
  let head: string;

  beforeEach(async () => {
    root = await disk.mkdtemp(path.join(tmpdir(), 'activity-replay-test-'));
    source = path.join(root, 'source');
    await disk.mkdir(source);
    const git = simpleGit(source);
    await git.init(['-b', 'feature/demo']);
    await git.addConfig('user.name', 'Fixture');
    await git.addConfig('user.email', 'fixture@example.com');
    await disk.writeFile(path.join(source, 'file'), 'first');
    await disk.writeFile(path.join(source, 'gone'), 'first');
    await git.add('.');
    await git.commit('base');
    head = await git.revparse(['HEAD']);
  });

  afterEach(async () => {
    await disk.rm(root, { recursive: true, force: true });
  });

  it('restores only the selected historical image offline and rejects a modified input', async () => {
    const work = await captureWorkspace(source);
    const cr = randomUUID(),
      record = randomUUID();
    const attempt = {
      id: record,
      attempt: 1,
      run: null,
      runNumber: null,
      phase: null,
      step: 'developer',
      stepKey: null,
      cycle: null,
      seat: null,
      head,
      delivered: null,
      input: { changeRequestId: cr, activityType: 'developer', completionGeneration: 1 },
      output: { expected: 'future result' },
      trigger: null,
      agent: null,
      deployment: null,
      caps: null,
      documents: null,
      started: null,
      ended: null,
      status: 'success',
      sessions: null,
    };
    const facts = sourceSchema.parse({
      cr,
      customer: randomUUID(),
      repository: randomUUID(),
      number: 1,
      cutoff: '2026-01-01T00:00:00.000Z',
      schemaVersion: 'fixture',
      clone: 'sample',
      generation: 1,
      version: 5,
      document: { state: 'future result' },
      request: {},
      settings: null,
      definitions: null,
      attempts: [attempt],
    });
    const saved = {
      source: facts,
      manifest: manifest('fixture', 'sample@1', facts, []),
      pack: Buffer.from(work.pack, 'base64'),
    };
    const bank = await disk.realpath(root);
    const { image } = await reconstruct(bank, saved, record, 1);
    await disk.rm(source, { recursive: true });
    const first = await restoreImage(bank, image);
    expect(first.live).toBe(false);
    expect(await disk.readFile(path.join(first.output, 'git/worktree/file'), 'utf8')).toBe('first');
    expect(await disk.readFile(path.join(first.output, 'input.json'), 'utf8')).not.toContain(
      'future result',
    );
    await disk.writeFile(path.join(first.output, 'git/worktree/file'), 'changed');
    const second = await restoreImage(bank, image);
    expect(await disk.readFile(path.join(second.output, 'git/worktree/file'), 'utf8')).toBe(
      'first',
    );
    await disk.appendFile(path.join(bank, 'reconstructions', image, 'input.json'), ' ');
    await expect(restoreImage(bank, image)).rejects.toThrow('checksum');
    await expect(restoreImage(bank, '../other')).rejects.toThrow();
  }, 30_000);

  it('records only changes from the dirty starting tree including binary additions', async () => {
    await disk.writeFile(path.join(source, 'file'), 'dirty');
    const before = await captureWorkspace(source);
    await disk.writeFile(path.join(source, 'binary'), Buffer.from([0, 1, 2]));
    const after = await captureWorkspace(source);
    const delta = await workspaceDelta(before, after);
    const patch = Buffer.from(delta.patch, 'base64');
    expect(sha256(patch)).toBe(delta.digest);
    expect(patch.toString()).toContain('GIT binary patch');
    expect(patch.toString()).not.toContain('dirty');
    expect((await workspaceDelta(after, after)).patch).toBe('');
  });

  it('keeps staged, unstaged, deleted and binary untracked files after disconnect', async () => {
    const git = simpleGit(source);
    await disk.writeFile(path.join(source, 'file'), 'stage');
    await git.add('.');
    await disk.writeFile(path.join(source, 'file'), 'later');
    await disk.rm(path.join(source, 'gone'));
    const binary = Buffer.from([0, 13, 255]);
    await disk.writeFile(path.join(source, 'new'), binary);
    const status = await git.raw(['status', '--porcelain']);
    const archive = await captureWorkspace(source);
    expect(await git.raw(['status', '--porcelain'])).toBe(status);
    await disk.rm(source, { recursive: true });
    const { worktree, origin } = await restoreWorkspace(archive, path.join(root, 'trial'));
    const restored = simpleGit(worktree);
    expect(await restored.revparse(['HEAD'])).toBe(head);
    expect(await restored.raw(['branch', '--show-current'])).toContain('feature/demo');
    expect(await restored.raw(['remote', 'get-url', 'origin'])).toContain(origin);
    expect(await restored.raw(['status', '--porcelain'])).toBe(status);
    expect(await restored.show([':file'])).toBe('stage');
    expect(await disk.readFile(path.join(worktree, 'file'), 'utf8')).toBe('later');
    expect(await disk.readFile(path.join(worktree, 'new'))).toEqual(binary);
  });

  it('restores a delivered tree without exposing later refs or objects to either repository', async () => {
    const git = simpleGit(source);
    await disk.writeFile(path.join(source, 'file'), 'delivery');
    await git.add('.');
    const written = await git.raw(['write-tree']);
    const tree = written.trim();
    await disk.writeFile(path.join(source, 'file'), 'future only');
    await git.add('.');
    await git.commit('future');
    const canary = await git.revparse(['HEAD:file']);
    const original = await captureWorkspace(source, {
      head,
      tree,
      branch: null,
      refs: { 'refs/heads/feature/demo': await git.revparse(['HEAD']) },
    });
    const pack = Buffer.from(original.pack, 'base64');
    const future = await git.revparse(['HEAD']);
    expect(await verifyPack(pack, [head, tree, future, '0'.repeat(40)])).toEqual(['0'.repeat(40)]);
    await expect(verifyPack(pack, [head, tree])).rejects.toThrow(/Unrequested/);
    await expect(verifyPack(pack.subarray(0, -1), [head])).rejects.toThrow();
    const archive = await captureWorkspaceFromPack(pack, {
      head,
      tree,
      branch: null,
      refs: { 'refs/heads/base': head },
    });
    const { worktree, origin } = await restoreWorkspace(archive, path.join(root, 'trial'));
    expect(await disk.readFile(path.join(worktree, 'file'), 'utf8')).toBe('delivery');
    for (const dir of [worktree, origin]) {
      const repo = simpleGit(dir);
      expect(await repo.revparse(['HEAD'])).toBe(head);
      expect(await repo.revparse(['refs/heads/base'])).toBe(head);
      await expect(repo.raw(['cat-file', 'blob', canary])).rejects.toThrow();
      await expect(repo.revparse(['refs/heads/feature/demo'])).rejects.toThrow();
    }
  });

  it('restores verified offline LFS bytes or reports a missing payload', async () => {
    const git = simpleGit(source);
    const bytes = Buffer.from([0, 1, 2, 3]);
    const digest = sha256(bytes);
    const pointer = [
      'version https://git-lfs.github.com/spec/v1',
      `oid sha256:${digest}`,
      'size 4',
      '',
    ].join('\n');
    await disk.writeFile(path.join(source, 'asset'), pointer);
    await git.add('.');
    await git.commit('LFS');
    const pinned = { head: await git.revparse(['HEAD']) };
    await expect(captureWorkspace(source, pinned)).rejects.toThrow(/LFS/);
    const store = path.join(
      source,
      '.git',
      'lfs',
      'objects',
      digest.slice(0, 2),
      digest.slice(2, 4),
    );
    await disk.mkdir(store, { recursive: true });
    await disk.writeFile(path.join(store, digest), bytes);
    const archive = await captureWorkspace(source, pinned);
    await disk.rm(source, { recursive: true });
    const { worktree } = await restoreWorkspace(archive, path.join(root, 'trial'));
    expect(await disk.readFile(path.join(worktree, 'asset'))).toEqual(bytes);
  });

  it('restores initialized submodules from their own approved history', async () => {
    const sub = path.join(source, 'vendor');
    await disk.mkdir(sub);
    const git = simpleGit(sub);
    await git.init(['-b', 'main']);
    await git.addConfig('user.name', 'Fixture');
    await git.addConfig('user.email', 'fixture@example.com');
    await disk.writeFile(path.join(sub, 'file'), 'nested');
    await git.add('.');
    await git.commit('nested');
    await simpleGit(source).add('vendor');
    await simpleGit(source).commit('module');
    const pinned = { head: await simpleGit(source).revparse(['HEAD']) };
    const archive = await captureWorkspace(source, pinned);
    const { worktree } = await restoreWorkspace(archive, path.join(root, 'trial'));
    expect(await disk.readFile(path.join(worktree, 'vendor', 'file'), 'utf8')).toBe('nested');
    await expect(
      captureWorkspaceFromPack(Buffer.from(archive.pack, 'base64'), pinned),
    ).rejects.toThrow(/submodule/);
  });

  it('refuses tampered bytes, extra objects, credentials and escaping symlinks', async () => {
    await disk.writeFile(path.join(source, 'file'), 'different');
    const archive = await captureWorkspace(source);
    const trial = path.join(root, 'trial');
    await expect(restoreWorkspace({ ...archive, pack: 'broken' }, trial)).rejects.toThrow(
      /checksum/,
    );
    await expect(restoreWorkspace({ ...archive, tree: archive.indexTree }, trial)).rejects.toThrow(
      /outside selected/,
    );
    await disk.writeFile(path.join(source, '.env'), 'excluded');
    await expect(captureWorkspace(source)).rejects.toThrow(/credential/);
    await disk.rm(path.join(source, '.env'));
    await disk.symlink('../other', path.join(source, 'escape'));
    await expect(captureWorkspace(source)).rejects.toThrow(/escapes/);
  });
});
