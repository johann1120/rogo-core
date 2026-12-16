// box-disk-maintenance 5.3/5.4 — everything a preview creates carries
// `rogo.stack`, `rogo.repo-id`, `rogo.cr-id` and `rogo.cr`, and a by-name
// removal only ever takes a container this stack labelled.
//
// `deploy-local.sh` / `stop-local.sh` (the rig's preview): run against a stub
// `docker` on PATH that answers `ps` from the test and records every call.
//
// second-prod-instance-and-demo-repo 5.2 — `deploy-local.sh` hands a preview
// only the PREVIEW_PASS_ENV names that are keys of the repo's own
// `deploy.yaml` `env` (ROGO_PREVIEW_REPO_ENV), and every preview can reach its
// box as `host.docker.internal`.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const DEPLOY_LOCAL = path.join(REPO_ROOT, 'apps/api/scripts/preview/deploy-local.sh');
const STOP_LOCAL = path.join(REPO_ROOT, 'apps/api/scripts/preview/stop-local.sh');

const CR_ID = '11111111-1111-4111-8111-111111111111';
const REPO_ID = '22222222-2222-4222-8222-222222222222';

// What the preview deployer sets on every run (ChildProcessPreviewDeployer).
const DEPLOYER_ENV = {
  ROGO_STACK: 'rogo-local',
  ROGO_CR_NUMBER: '6',
  ROGO_CR_ID: CR_ID,
  ROGO_REPO_ID: REPO_ID,
  ROGO_PREVIEW_PORT: '5266',
  ROGO_PREVIEW_CONTAINER: 'rogo-preview-rogo-mvp-test-6',
};

const BASE_ENV = {
  PATH: process.env['PATH'] ?? '/usr/bin:/bin',
  HOME: process.env['HOME'] ?? '/tmp',
};

// A stub `docker`: `ps` prints FAKE_OURS when the call filters on this stack's
// label, else FAKE_ANY; `run` prints an id; every call is appended to $DOCKER_LOG.
const STUB = `#!/usr/bin/env bash
echo "$*" >> "$DOCKER_LOG"
case "$1" in
  ps) case "$*" in *label=rogo.stack=*) [ -n "\${FAKE_OURS:-}" ] && echo "$FAKE_OURS" ;; *) [ -n "\${FAKE_ANY:-}" ] && echo "$FAKE_ANY" ;; esac ;;
  run) echo deadbeef ;;
esac
exit 0
`;

async function runScript(
  script: string,
  containers: { ours?: string; any?: string },
  extraEnv: Record<string, string> = {},
): Promise<{ status: number | null; stdout: string; stderr: string; calls: string[] }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'preview-docker-stub-'));
  const bin = path.join(dir, 'bin');
  await writeFile(path.join(dir, 'docker.log'), '');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'docker'), STUB);
  await chmod(path.join(bin, 'docker'), 0o755);
  const res = spawnSync(script, [], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...BASE_ENV,
      PATH: `${bin}:${BASE_ENV.PATH}`,
      DOCKER_LOG: path.join(dir, 'docker.log'),
      PREVIEW_URL_HOST: 'mac02',
      ...DEPLOYER_ENV,
      ...(containers.ours === undefined ? {} : { FAKE_OURS: containers.ours }),
      ...(containers.any === undefined ? {} : { FAKE_ANY: containers.any }),
      ...extraEnv,
    },
  });
  const calls = (await readFile(path.join(dir, 'docker.log'), 'utf8')).split('\n').filter(Boolean);
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, calls };
}

const NAME_FILTER = 'name=^/rogo-preview-rogo-mvp-test-6$';

describe('deploy-local.sh — labels and the by-name guard', () => {
  it('labels the container with all four values', async () => {
    const r = await runScript(DEPLOY_LOCAL, {});
    expect(r.status).toBe(0);
    const run = r.calls.find((c) => c.startsWith('run '));
    expect(run).toContain('--label rogo.stack=rogo-local');
    expect(run).toContain('--label rogo.cr=6');
    expect(run).toContain(`--label rogo.cr-id=${CR_ID}`);
    expect(run).toContain(`--label rogo.repo-id=${REPO_ID}`);
    expect(r.stdout.trim().split('\n').at(-1)).toBe('PREVIEW_URL=http://mac02:5266');
  });

  it('with no owner, leaves the id labels off', async () => {
    const r = await runScript(DEPLOY_LOCAL, {}, { ROGO_CR_ID: '', ROGO_REPO_ID: '' });
    expect(r.status).toBe(0);
    const run = r.calls.find((c) => c.startsWith('run ')) ?? '';
    expect(run).toContain('--label rogo.stack=rogo-local');
    expect(run).not.toContain('rogo.cr-id');
    expect(run).not.toContain('rogo.repo-id');
  });

  it("replaces this stack's earlier container, by id", async () => {
    const r = await runScript(DEPLOY_LOCAL, { ours: 'c0ffee', any: 'c0ffee' });
    expect(r.status).toBe(0);
    expect(r.calls).toContain(
      `ps -aq --filter ${NAME_FILTER} --filter label=rogo.stack=rogo-local`,
    );
    expect(r.calls).toContain('rm -f c0ffee');
  });

  it("leaves another stack's same-named container alone and fails", async () => {
    const r = await runScript(DEPLOY_LOCAL, { any: '0ther' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('not labelled rogo.stack=rogo-local');
    expect(r.calls.some((c) => c.startsWith('rm '))).toBe(false);
    expect(r.calls.some((c) => c.startsWith('run '))).toBe(false);
  });

  it('refuses without ROGO_STACK', async () => {
    const r = await runScript(DEPLOY_LOCAL, {}, { ROGO_STACK: '' });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
  });
});

const runCall = (calls: string[]): string => calls.find((c) => c.startsWith('run ')) ?? '';

describe('deploy-local.sh — PREVIEW_PASS_ENV and host.docker.internal', () => {
  it('adds host.docker.internal on every preview', async () => {
    const r = await runScript(DEPLOY_LOCAL, {});
    expect(r.status).toBe(0);
    expect(runCall(r.calls)).toContain('--add-host host.docker.internal:host-gateway');
  });

  it("passes each name that is set and a key of the repo's env, by name", async () => {
    const r = await runScript(
      DEPLOY_LOCAL,
      {},
      {
        PREVIEW_PASS_ENV: 'LEDGERLY_SEED_FROM_URL  DEMO_MODE',
        ROGO_PREVIEW_REPO_ENV:
          'PREVIEW_PORT_BASE LEDGERLY_SEED_FROM_URL DEMO_MODE PREVIEW_PASS_ENV',
        LEDGERLY_SEED_FROM_URL: 'https://seed.example:7300/api/demo/data',
        DEMO_MODE: '',
      },
    );
    expect(r.status).toBe(0);
    const run = runCall(r.calls);
    expect(run).toContain('-e LEDGERLY_SEED_FROM_URL ');
    // Set, even when empty, is set.
    expect(run).toContain('-e DEMO_MODE ');
    // By name: docker reads the value from its own env, never from argv.
    expect(run).not.toContain('seed.example');
    expect(run).toContain('-e PORT=5266');
  });

  it('leaves out a listed name that is not set', async () => {
    const r = await runScript(
      DEPLOY_LOCAL,
      {},
      {
        PREVIEW_PASS_ENV: 'LEDGERLY_SEED_FROM_URL DEMO_MODE',
        ROGO_PREVIEW_REPO_ENV: 'LEDGERLY_SEED_FROM_URL DEMO_MODE',
        LEDGERLY_SEED_FROM_URL: 'https://x.example',
      },
    );
    expect(r.status).toBe(0);
    const run = runCall(r.calls);
    expect(run).toContain('-e LEDGERLY_SEED_FROM_URL ');
    expect(run).not.toContain('DEMO_MODE');
  });

  it("passes nothing extra when PREVIEW_PASS_ENV is unset, whatever the worker's env holds", async () => {
    const r = await runScript(DEPLOY_LOCAL, {}, { DATABASE_URL: 'postgres://secret' });
    expect(r.status).toBe(0);
    const run = runCall(r.calls);
    expect(run.match(/ -e /g)).toHaveLength(1);
    expect(run).toContain('-e PORT=5266');
  });

  it.each([
    ['a ROGO_* name', 'ROGO_CR_ID', 'ROGO_CR_ID is Rogo'],
    ['a lower-case name', 'ledgerly_url', "'ledgerly_url' is not a variable name"],
    ['a name with a digit first', '9LIVES', "'9LIVES' is not a variable name"],
    ['a name with a dash', 'SEED-URL', "'SEED-URL' is not a variable name"],
    ['an assignment', 'SEED_URL=x', "'SEED_URL=x' is not a variable name"],
    ['a glob', '*', "'*' is not a variable name"],
  ])('refuses %s, naming it, and starts nothing', async (_, name, message) => {
    const r = await runScript(
      DEPLOY_LOCAL,
      { ours: 'c0ffee', any: 'c0ffee' },
      {
        PREVIEW_PASS_ENV: `LEDGERLY_SEED_FROM_URL ${name}`,
        ROGO_PREVIEW_REPO_ENV: `LEDGERLY_SEED_FROM_URL ${name}`,
        LEDGERLY_SEED_FROM_URL: 'https://x.example',
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain(message);
    expect(r.calls).toEqual([]);
  });

  it("refuses a name set in the worker's env but not a key of the repo's env", async () => {
    const r = await runScript(
      DEPLOY_LOCAL,
      {},
      {
        PREVIEW_PASS_ENV: 'LEDGERLY_SEED_FROM_URL DATABASE_URL',
        ROGO_PREVIEW_REPO_ENV: 'PREVIEW_PORT_BASE LEDGERLY_SEED_FROM_URL',
        LEDGERLY_SEED_FROM_URL: 'https://x.example',
        DATABASE_URL: 'postgres://secret',
      },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("DATABASE_URL is not a key of _rogo/deploy.yaml's env");
    expect(r.calls.some((c) => c.includes('DATABASE_URL'))).toBe(false);
    expect(r.calls).toEqual([]);
  });

  it('refuses every name when the repo env list is absent (a hand run)', async () => {
    const r = await runScript(
      DEPLOY_LOCAL,
      {},
      { PREVIEW_PASS_ENV: 'LEDGERLY_SEED_FROM_URL', LEDGERLY_SEED_FROM_URL: 'https://x.example' },
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('LEDGERLY_SEED_FROM_URL is not a key');
    expect(r.calls).toEqual([]);
  });
});

describe('stop-local.sh — name and stack label', () => {
  it("removes this stack's container, by id", async () => {
    const r = await runScript(STOP_LOCAL, { ours: 'c0ffee', any: 'c0ffee' });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([
      `ps -aq --filter ${NAME_FILTER} --filter label=rogo.stack=rogo-local`,
      'rm -f c0ffee',
    ]);
  });

  it("leaves another stack's same-named container alone", async () => {
    const r = await runScript(STOP_LOCAL, { any: '0ther' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('left alone');
    expect(r.calls.some((c) => c.startsWith('rm '))).toBe(false);
  });

  it('is idempotent: nothing there is not an error', async () => {
    const r = await runScript(STOP_LOCAL, {});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('already gone');
    expect(r.calls.some((c) => c.startsWith('rm '))).toBe(false);
  });

  it('refuses without ROGO_STACK', async () => {
    const r = await runScript(STOP_LOCAL, {}, { ROGO_STACK: '' });
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
  });
});
