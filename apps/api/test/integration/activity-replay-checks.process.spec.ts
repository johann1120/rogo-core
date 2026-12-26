import { spawnSync } from 'node:child_process';
import { promises as disk } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  checkImage,
  installReplayChecks,
  runIsolated,
} from '../../scripts/activity-bench/checks.js';
import {
  getVerificationRunner,
  resetVerificationRunner,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import { archive, restoreWorkspace } from '../../src/shared/infrastructure/git/workspace.js';
import { developerFixture } from '../unit/run-insights/activity-replay/developer-fixture.js';

it('runs developer checks with only a disposable snapshot and no network or credentials', async ({
  skip,
}) => {
  if (spawnSync('docker', ['image', 'inspect', checkImage], { timeout: 10_000 }).status !== 0)
    skip('Requires local replay check image');
  const root = await disk.mkdtemp(path.join(tmpdir(), 'replay-check-'));
  try {
    const fixture = await developerFixture();
    const { worktree } = await restoreWorkspace(
      archive.parse(fixture.workspace),
      path.join(root, 'trial'),
    );
    const runs = installReplayChecks(worktree);
    const runner = getVerificationRunner();
    await expect(runner.verify(root)).rejects.toThrow('isolated worktree');
    await expect(
      runner.verify(worktree, { invocations: [{ name: 'format', command: 'touch formatted' }] }),
    ).rejects.toThrow('formatters');
    const bad = await runner.verify(worktree, { gate: 'quick' });
    expect(bad.checks).toMatchObject([{ name: 'test', ok: false, exitCode: 1 }]);
    await disk.writeFile(path.join(worktree, 'greeting.txt'), 'Hello, world!\n');
    const good = await runner.verify(worktree, { invocations: [{ name: 'test', script: 'test' }] });
    expect(good.checks).toMatchObject([{ name: 'test', ok: true, exitCode: 0 }]);
    expect(runs).toEqual([
      { ...bad, image: checkImage },
      { ...good, image: checkImage },
    ]);
    await disk.writeFile(path.join(worktree, '.env'), 'synthetic');
    await disk.symlink(path.join(root, 'secret'), path.join(worktree, 'link'));
    await disk.writeFile(path.join(root, 'secret'), 'synthetic');
    const probe = await runIsolated(worktree, [
      '/bin/bash',
      '-ec',
      `
test ! -e .env && test ! -e .git && test ! -e link || exit 8
test ! -e /var/run/docker.sock
test -z "$DOCKER_HOST$DATABASE_URL$CLAUDE_CODE_OAUTH_TOKEN"
test "$(ls /sys/class/net)" = lo
test "$(id -u)" != 0
echo private > greeting.txt
echo done`,
    ]);
    expect(probe).toMatchObject({ exitCode: 0, outputTail: expect.stringContaining('done') });
    expect(await disk.readFile(path.join(worktree, 'greeting.txt'), 'utf8')).toBe(
      'Hello, world!\n',
    );
    expect(await runIsolated(worktree, ['sleep', '10'], { timeoutMs: 100 })).toMatchObject({
      timedOut: true,
      exitCode: 124,
    });
    await expect(
      runIsolated(worktree, ['sleep', '10'], { signal: AbortSignal.timeout(750) }),
    ).rejects.toThrow();
    await disk.unlink(path.join(worktree, 'package.json'));
    await disk.symlink(path.join(root, 'secret'), path.join(worktree, 'package.json'));
    await expect(runner.verify(worktree)).rejects.toThrow();
  } finally {
    resetVerificationRunner();
    await disk.rm(root, { recursive: true, force: true });
  }
}, 60_000);
