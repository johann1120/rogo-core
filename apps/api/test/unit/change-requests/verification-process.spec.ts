/* eslint-disable security/detect-non-literal-fs-filename -- test-owned child fixtures. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { verificationProcess } from '../../../src/change-requests/infrastructure/git/verification-process.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-process-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const options = () => ({ cwd: root, env: { PATH: process.env['PATH'] }, timeoutMs: 5000 });
function parent(pidFile: string, stubborn = false): string {
  return `const fs=require('node:fs');const {spawn}=require('node:child_process');
${stubborn ? "process.on('SIGTERM',()=>{});" : ''}
const child=spawn(process.execPath,['-e',${JSON.stringify(`${stubborn ? "process.on('SIGTERM',()=>{});" : ''}process.send('ready');setInterval(()=>{},1000);`)}],{stdio:['ignore','ignore','ignore','ipc']});
child.once('message',(message)=>{
  if(message!=='ready')return;
  fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));
  child.disconnect();
});
setInterval(()=>{},1000);`;
}
async function waitForReady(pidFile: string): Promise<void> {
  // The parent writes only after its child's handlers and IPC are ready.
  await vi.waitFor(
    async () => {
      expect(Number(await readFile(pidFile, 'utf8'))).toBeGreaterThan(0);
    },
    { timeout: 10_000 },
  );
}
async function assertDead(pidFile: string): Promise<void> {
  const pid = Number(await readFile(pidFile, 'utf8'));
  await vi.waitFor(
    () => {
      expect(() => {
        process.kill(pid, 0);
      }).toThrow();
    },
    { timeout: 3000 },
  );
}

describe('owned verification process groups', () => {
  it('gives the command its own temp folder and removes it with what was left in it', async () => {
    const script = `const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
process.stdout.write(fs.mkdtempSync(path.join(os.tmpdir(),'left-behind-')));`;
    const result = await verificationProcess(process.execPath, ['-e', script], {
      ...options(),
      env: { PATH: process.env['PATH'], TMPDIR: root },
    });
    expect(path.dirname(path.dirname(result.stdout))).toBe(root);
    await vi.waitFor(async () => {
      expect(await readdir(root)).toEqual([]);
    });
  });

  it('preserves separate output and a successful exit', async () => {
    expect(
      await verificationProcess(
        process.execPath,
        ['-e', "console.log('out');console.error('err');"],
        options(),
      ),
    ).toEqual({ stdout: 'out\n', stderr: 'err\n', exitCode: 0, timedOut: false });
  });

  it('timeout terminates descendants as well as the command', async () => {
    const pidFile = path.join(root, 'descendant.pid');
    const result = await verificationProcess(process.execPath, ['-e', parent(pidFile)], {
      ...options(),
      // This test exercises the real timer, with room for two cold Node startups.
      timeoutMs: 5000,
    });
    expect(result).toMatchObject({ exitCode: 1, timedOut: true });
    expect(result.stderr).toContain('[timed out after 5000ms]');
    await assertDead(pidFile);
  });

  it('cancellation terminates descendants and preserves the caller cancellation error', async () => {
    const pidFile = path.join(root, 'descendant.pid');
    const controller = new AbortController();
    const reason = new Error('cancelled by operator');
    const running = verificationProcess(process.execPath, ['-e', parent(pidFile)], {
      ...options(),
      timeoutMs: 15_000,
      signal: controller.signal,
    });
    // Observe immediately, even if readiness fails before the assertion is reached.
    const settled = running.catch(() => null);
    try {
      await waitForReady(pidFile);
      controller.abort(reason);
      await expect(running).rejects.toBe(reason);
      await assertDead(pidFile);
    } finally {
      controller.abort(reason);
      await settled;
    }
  });

  it('force-kills a process group that ignores termination', async () => {
    const pidFile = path.join(root, 'descendant.pid');
    const controller = new AbortController();
    const reason = new Error('cancelled stubborn process group');
    const guardMs = 15_000;
    const startedAt = performance.now();
    const running = verificationProcess(process.execPath, ['-e', parent(pidFile, true)], {
      ...options(),
      timeoutMs: guardMs,
      signal: controller.signal,
    });
    const settled = running.catch(() => null);
    try {
      await waitForReady(pidFile);
      expect(performance.now() - startedAt).toBeLessThan(guardMs);
      controller.abort(reason);
      await expect(running).rejects.toBe(reason);
      // Both ready processes ignore SIGTERM. They must die before the timer guard,
      // so only cancellation's SIGKILL escalation can satisfy this assertion.
      expect(performance.now() - startedAt).toBeLessThan(guardMs);
      await assertDead(pidFile);
    } finally {
      controller.abort(reason);
      await settled;
    }
  });

  it('bounds captured output and treats overflow as failure rather than success', async () => {
    const result = await verificationProcess(
      process.execPath,
      ['-e', "process.stdout.write('x'.repeat(11*1024*1024));setInterval(()=>{},1000);"],
      options(),
    );
    expect(result.exitCode).toBe(1);
    expect(result.timedOut).toBe(false);
    expect(result.stdout.length).toBeLessThanOrEqual(10 * 1024 * 1024);
    expect(result.stderr).toContain('output exceeded');
  });

  it('does not spawn a command that was already cancelled', () => {
    const controller = new AbortController();
    const reason = new Error('already cancelled');
    controller.abort(reason);
    expect(() =>
      verificationProcess(process.execPath, ['-e', "throw new Error('must not run')"], {
        ...options(),
        signal: controller.signal,
      }),
    ).toThrow(reason);
  });
});
