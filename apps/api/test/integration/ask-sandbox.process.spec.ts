/* eslint-disable security/detect-non-literal-fs-filename -- Fixture paths derive only from this spec’s mkdtemp root and fixed file names. */
// Real Docker is the subject. The image must already exist: no pull, no external service or
// governed repository. ROGO_ASK_SANDBOX_IMAGE may name a local worker image with Node installed.
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEASH_SCRIPT } from '../../src/agent-execution/infrastructure/agents/harnesses/leash/leash-script.js';
import type {
  AskSandboxContainer,
  AskSandboxLease,
} from '../../src/change-requests/core/ports/AskWorkspace.port.js';
import { runAskSandboxContainer } from '../../src/change-requests/infrastructure/docker/ask-sandbox-process.js';
import { DockerAskSandboxRuntime } from '../../src/change-requests/infrastructure/docker/DockerAskSandboxRuntime.js';

let copy: string;
const runtime = new DockerAskSandboxRuntime();
const resources: { name: string; label: string }[] = [];
beforeEach(async () => {
  copy = await mkdtemp(path.join(tmpdir(), 'ask-sandbox-process-'));
  await chmod(copy, 0o777);
});
afterEach(async () => {
  for (const resource of resources) await runtime.cleanup(resource.name, resource.label);
  resources.length = 0;
  await rm(copy, { recursive: true, force: true });
});

function container(source: string): AskSandboxContainer {
  const id = randomUUID();
  const name = `rogo-ask-${id}`;
  const label = `process-spec:${id}`;
  resources.push({ name, label });
  return {
    image: process.env['ROGO_ASK_SANDBOX_IMAGE'] ?? 'node:24.22.2-slim',
    name,
    label,
    copyPath: copy,
    readOnlyMounts: [],
    environment: { HOME: '/tmp' },
    command: ['node', '-e', source],
    supervisorScript: LEASH_SCRIPT,
    timeoutMs: 15_000,
  };
}

const ignoreLeaseEvent = (): void => {
  /* This injected test lease has no lifecycle of its own. */
};
const ignoreGrant = (): (() => void) => ignoreLeaseEvent;

function lease(lost: AbortSignal): AskSandboxLease {
  return {
    lost,
    timings: { ladderMs: 100 },
    currentGrantMs: () => 10_000,
    onGrant: ignoreGrant,
    adopt: ignoreLeaseEvent,
    assertHeld: () => (lost.aborted ? Promise.reject(new Error('lost lease')) : Promise.resolve()),
    release: () => Promise.resolve(true),
    expireNow: () => Promise.resolve(),
  };
}

async function started(file: string, minimumBytes = 1): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      if ((await readFile(file)).length >= minimumBytes) return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(50);
  }
  throw new Error('The sandbox process did not start.');
}

describe('confined Ask shell process boundary', () => {
  it('writes its copy, blocks outside writes/network and receives none of Rogo’s environment', async () => {
    const result = await runAskSandboxContainer(
      container(`
      const fs = require('node:fs');
      fs.writeFileSync('/work/result', 'inside');
      let outside = false;
      try { fs.writeFileSync('/outside-the-copy', 'outside'); } catch { outside = true; }
      fetch('https://example.com').then(() => process.exit(2), () => {
        console.log(JSON.stringify({ outside, inherited: process.env.DATABASE_URL ?? null }));
      });
    `),
      lease(new AbortController().signal),
    );
    expect(result.exitCode, result.output).toBe(0);
    expect(result.output).toContain('"outside":true');
    expect(result.output).toContain('"inherited":null');
    expect(await readFile(path.join(copy, 'result'), 'utf8')).toBe('inside');
  }, 20_000);

  it('terminates the command and its detached descendants when its lease is lost', async () => {
    const controller = new AbortController();
    const run = runAskSandboxContainer(
      container(`
      const fs = require('node:fs');
      const { spawn } = require('node:child_process');
      spawn('node', ['-e', "setInterval(() => require('node:fs').appendFileSync('/work/descendant', 'x'), 20)"], { detached: true, stdio: 'ignore' });
      fs.writeFileSync('/work/started', 'yes');
      setInterval(() => {}, 100);
    `),
      lease(controller.signal),
    );
    const descendant = path.join(copy, 'descendant');
    // Prove the detached process was actually running before we take its lease away.
    await started(descendant, 2);
    controller.abort();
    const result = await run;
    expect(result.exitCode, result.output).toBe(130);
    const before = await readFile(descendant, 'utf8');
    expect(before.length).toBeGreaterThanOrEqual(2);
    await delay(200);
    const after = await readFile(descendant, 'utf8');
    expect(after).toBe(before);
  }, 20_000);
});
