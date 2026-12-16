// biome-ignore-all lint/suspicious/noTemplateCurlyInString: literal shell/npm expansion fixtures
/* eslint-disable security/detect-non-literal-fs-filename, sonarjs/no-clear-text-protocols -- disposable checkout/state fixtures and isolated HTTP test services */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const runId = '12345678-1234-4123-8123-123456789012';
const project = `rogo-v-${runId.replaceAll('-', '')}`;
const labels = {
  'com.docker.compose.project': project,
  'rogo.stack': 'rogo-local',
  'rogo.repo-id': 'repo-1',
  'rogo.cr-id': 'cr-1',
  'rogo.verify-run': runId,
  'rogo.activity-record-id': 'attempt-1',
  'rogo.verify-project': project,
};
interface RecordedCommand {
  args: string[];
  url?: string;
  baseUrl?: string;
  project?: string;
}
const temporary: string[] = [];

function fixture() {
  const base = mkdtempSync(path.join(tmpdir(), 'rogo-e2e-scope-'));
  temporary.push(base);
  const repo = path.join(base, 'repo');
  const state = path.join(base, 'private state');
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'commands.ndjson');
  mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  mkdirSync(state);
  mkdirSync(bin);
  for (const name of [
    'e2e-stack.sh',
    'e2e-ownership.mjs',
    'e2e-boot-diagnostics.mjs',
    'e2e-build-context.mjs',
    'verification-smoke.sh',
  ]) {
    copyFileSync(path.join(root, 'scripts', name), path.join(repo, 'scripts', name));
  }
  for (const service of ['api', 'web']) {
    mkdirSync(path.join(repo, 'apps', service), { recursive: true });
    writeFileSync(
      path.join(repo, 'apps', service, 'Dockerfile'),
      'FROM scratch\nCOPY . /context\n',
    );
  }
  writeFileSync(path.join(repo, '.dockerignore'), 'node_modules\n!.env\n');
  writeFileSync(path.join(repo, '.env'), 'STACK_SECRET=never-copy-this-stack-value\n');
  const checks = path.join(state, 'checks.env');
  writeFileSync(
    checks,
    'HEALTH_TOKEN=super-secret-check-token\nAUTH0_AUDIENCE=private-audience\n',
    { mode: 0o600 },
  );
  const fakeDocker = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, url: process.env.E2E_API_URL, baseUrl: process.env.E2E_BASE_URL, project: process.env.ROGO_E2E_PROJECT }) + '\n');
const objects = JSON.parse(process.env.FAKE_OBJECTS || '{}');
let kind = args[0] === 'ps' ? 'container' : args[0];
if (args[0] === 'container' && args.includes('{{json .State}}')) {
  const service = args.at(-1).match(/-(api|worker|web)-1$/)[1];
  const failed = process.env.FAKE_FAIL_SERVICE || 'api';
  console.log(JSON.stringify(service === failed ? { Status: 'exited', ExitCode: 1, OOMKilled: false, Health: { Status: 'unhealthy' } } : { Status: 'running', ExitCode: 0, Health: { Status: 'healthy' } }));
} else if (args[1] === 'inspect') {
  const entry = objects[kind];
  console.log(JSON.stringify([{ Config: { Labels: entry.labels }, Labels: entry.labels }]));
} else if (args[0] === 'ps' || args[1] === 'ls') {
  if (objects[kind]) console.log(objects[kind].id);
} else if (args.includes('logs')) {
  const key = process.env.FAKE_FAIL_SERVICE === 'worker' ? 'WEB_ORIGIN' : 'AUTH0_ISSUER';
  console.log('z'.repeat(40000) + '\nInvalid environment configuration:\n  ' + key + ': Invalid input: expected string, received undefined\nHEALTH_TOKEN=super-secret-check-token');
} else if (args[0] === 'compose' && args.includes('up') && process.env.FAKE_FAIL_BOOT === '1') {
  process.exitCode = 1;
} else if (args[0] === 'version') console.log('29.0.0');
`;
  writeFileSync(path.join(bin, 'docker'), fakeDocker, { mode: 0o700 });
  writeFileSync(
    path.join(bin, 'pnpm'),
    String.raw`#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args: process.argv.slice(2), url: process.env.E2E_API_URL, baseUrl: process.env.E2E_BASE_URL, project: process.env.ROGO_E2E_PROJECT }) + '\n');
`,
    { mode: 0o700 },
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    FAKE_LOG: log,
    ROGO_E2E_MANAGED: '1',
    ROGO_E2E_PROJECT: project,
    ROGO_E2E_PORT_BASE: '28000',
    ROGO_E2E_STATE_DIR: state,
    ROGO_E2E_CHECKS_ENV_FILE: checks,
    ROGO_E2E_CLIENT_HOST: 'host.docker.internal',
    ROGO_E2E_RUN_ID: runId,
    ROGO_E2E_STACK: 'rogo-local',
    ROGO_E2E_REPOSITORY_ID: 'repo-1',
    ROGO_E2E_CR_ID: 'cr-1',
    ROGO_E2E_ACTIVITY_RECORD_ID: 'attempt-1',
  };
  return {
    base,
    repo,
    state,
    checks,
    run(args: string[], overrides: NodeJS.ProcessEnv = {}) {
      return spawnSync('bash', [path.join(repo, 'scripts/e2e-stack.sh'), ...args], {
        encoding: 'utf8',
        env: { ...env, ...overrides },
      });
    },
    runWrapper(overrides: NodeJS.ProcessEnv = {}) {
      return spawnSync('bash', [path.join(repo, 'scripts/verification-smoke.sh')], {
        encoding: 'utf8',
        env: { ...env, ROGO_E2E_CLIENT_HOST: 'localhost', ...overrides },
      });
    },
    commands(): RecordedCommand[] {
      try {
        return readFileSync(log, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as RecordedCommand);
      } catch {
        return [];
      }
    },
  };
}

afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('explicit e2e stack scope', () => {
  it('writes only private mode-600 metadata, contiguous ports and the selected client URLs', () => {
    const f = fixture();
    const result = f.run(['env', '1']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('http://host.docker.internal:28001');
    expect(result.stdout).toContain('http://host.docker.internal:28000');
    const metadata = readFileSync(path.join(f.state, 'compose.env'), 'utf8');
    expect(metadata).toContain('E2E_TEMPORAL_PORT=28005');
    // The e2e stack runs no observability service, so it publishes none of their ports.
    expect(metadata).not.toMatch(/LOKI|TEMPO_|GRAFANA|PROMETHEUS|OTLP|TEMPORAL_UI/);
    expect(metadata).not.toMatch(/STACK_SECRET|never-copy|super-secret|private-audience/);
    expect(statSync(path.join(f.state, 'compose.env')).mode & 0o777).toBe(0o600);
    expect(() => statSync(path.join(f.repo, '.check-all'))).toThrow();
  });

  it.each([
    { ROGO_E2E_PROJECT: 'rogo-local' },
    { ROGO_E2E_PROJECT: 'rogo-e2e-1', ROGO_E2E_MANAGED: '0' },
    { ROGO_E2E_PROJECT: `rogo-v-${'a'.repeat(32)}` },
    { ROGO_E2E_PORT_BASE: '65505' },
    { ROGO_E2E_PORT_BASE: 'abc' },
    { ROGO_E2E_STATE_DIR: 'relative' },
    { ROGO_E2E_CLIENT_HOST: 'localhost;echo unsafe' },
    { ROGO_E2E_REPOSITORY_ID: '' },
  ])('refuses invalid scope before contacting Docker: %j', (overrides) => {
    const f = fixture();
    const result = f.run(['up'], overrides);
    expect(result.status).toBe(2);
    expect(f.commands()).toEqual([]);
  });

  it('accepts --shards 1 as a no-op and refuses any other count before contacting Docker', () => {
    const f = fixture();
    expect(f.run(['--shards', '2', 'up']).status).toBe(2);
    expect(f.commands()).toEqual([]);
    expect(f.run(['--shards', '1', 'env', '1']).status).toBe(0);
    expect(f.commands()).toEqual([]);
  });

  it('protects a nested env placement in both external Dockerfiles without editing the checkout', () => {
    const f = fixture();
    const envPath = 'apps/api/src/private checks.conf';
    mkdirSync(path.join(f.repo, 'apps/api/src'), { recursive: true });
    writeFileSync(path.join(f.repo, envPath), 'HEALTH_TOKEN=fake-nested-secret\n');
    const before = readFileSync(path.join(f.repo, '.dockerignore'), 'utf8');
    expect(f.run(['env', '1'], { ROGO_E2E_ENV_PATH: envPath }).status).toBe(0);
    for (const service of ['api', 'web']) {
      const dockerfile = path.join(f.state, 'build', `${service}.Dockerfile`);
      const ignore = readFileSync(`${dockerfile}.dockerignore`, 'utf8');
      expect(ignore).toContain(before);
      expect(ignore).toContain('**/.env.*');
      expect(ignore.trimEnd().endsWith(`/${envPath}`)).toBe(true);
      expect(statSync(dockerfile).mode & 0o777).toBe(0o600);
      expect(statSync(`${dockerfile}.dockerignore`).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(path.join(f.repo, '.dockerignore'), 'utf8')).toBe(before);
    expect(readFileSync(path.join(f.repo, envPath), 'utf8')).toBe(
      'HEALTH_TOKEN=fake-nested-secret\n',
    );
    expect(f.commands()).toEqual([]);
  });

  it.each([
    'src/[secret].conf',
    'src/secret*.conf',
    'src/secret?.conf',
    'src/!secret.conf',
    'src/#secret.conf',
    'src/secret\n.conf',
    'src/../secret.conf',
  ])('refuses an unsafe Dockerignore placement before contacting Docker: %j', (envPath) => {
    const f = fixture();
    expect(f.run(['up'], { ROGO_E2E_ENV_PATH: envPath }).status).toBe(2);
    expect(f.commands()).toEqual([]);
  });

  it('rejects managed state inside the governed checkout', () => {
    const f = fixture();
    const result = f.run(['env', '1'], { ROGO_E2E_STATE_DIR: path.join(f.repo, '.check-all/run') });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('outside the governed checkout');
  });

  it('keeps the one stack on rogo-core-e2e-1’s fixed ports and the legacy host env copy unchanged', () => {
    const f = fixture();
    const ordinary = {
      ROGO_E2E_MANAGED: '0',
      ROGO_E2E_PROJECT: '',
      ROGO_E2E_PORT_BASE: '',
      ROGO_E2E_STATE_DIR: '',
      ROGO_E2E_CLIENT_HOST: '',
    };
    const result = f.run(['env', '1'], { ...ordinary, ROGO_E2E_SHARDS: '3' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ROGO_E2E_PROJECT=rogo-core-e2e-1');
    expect(result.stdout).toContain('http://localhost:19401');
    expect(result.stdout).toContain('http://localhost:19400');
    expect(result.stdout).toContain('localhost:19403/rogo');
    expect(result.stdout).toContain('redis://localhost:19404');
    expect(readFileSync(path.join(f.repo, '.check-all/e2e/1.env'), 'utf8')).toContain(
      'STACK_SECRET=never-copy-this-stack-value',
    );
    expect(f.run(['env', '3'], ordinary).status).toBe(2);
  });

  it('rejects an outside state symlink that points back inside the checkout', () => {
    const f = fixture();
    mkdirSync(path.join(f.repo, 'state'));
    const link = path.join(f.base, 'state-link');
    symlinkSync(path.join(f.repo, 'state'), link);
    expect(f.run(['env', '1'], { ROGO_E2E_STATE_DIR: link }).status).toBe(2);
  });

  it('requires the checks copy to be inside private state rather than another environment file', () => {
    const f = fixture();
    const outside = path.join(f.base, 'another.env');
    writeFileSync(outside, 'TOKEN=do-not-use\n', { mode: 0o600 });
    expect(f.run(['env', '1'], { ROGO_E2E_CHECKS_ENV_FILE: outside }).status).toBe(2);
  });

  it('runs the managed smoke wrapper through all stages without taking over lease cleanup', () => {
    const f = fixture();
    expect(f.runWrapper().status).toBe(0);
    const calls = f.commands();
    expect(calls.some((call) => call.args[0] === 'version')).toBe(true);
    expect(calls.some((call) => call.args.includes('db:reset'))).toBe(true);
    expect(calls.some((call) => call.args.includes('test:e2e:smoke'))).toBe(true);
    expect(calls.some((call) => call.args.includes('e2e:smoke'))).toBe(true);
    expect(calls.some((call) => call.args.includes('down'))).toBe(false);
  });

  it('adds the managed overlay and never passes the shared shard name to Docker', () => {
    const f = fixture();
    expect(f.run(['up']).status).toBe(0);
    const compose = f.commands().filter((call) => call.args[0] === 'compose');
    expect(compose).toHaveLength(3);
    for (const call of compose) {
      expect(call.args).toContain(project);
      expect(call.args).toContain('docker-compose.verification.yml');
      expect(call.args).not.toContain('rogo-core-e2e-1');
    }
  });

  it('grants Bake access only to this run’s protected build directory', () => {
    const f = fixture();
    expect(f.run(['up']).status).toBe(0);
    const calls = f.commands();
    const bake = calls.find((call) => call.args[0] === 'buildx');
    expect(bake?.args).toEqual([
      'buildx',
      'bake',
      '-f',
      path.join(realpathSync(f.state), 'build/compose-bake.json'),
      '--allow',
      `fs.read=${path.join(realpathSync(f.state), 'build')}`,
      '--load',
      'api',
      'web',
    ]);
    expect(statSync(path.join(f.state, 'build/compose-bake.json')).mode & 0o777).toBe(0o600);
    const start = calls.find((call) => call.args.includes('--no-build'));
    expect(start?.args).toContain('never');
    expect(calls.some((call) => call.args.includes('--build'))).toBe(false);
    expect(bake?.args).not.toContain('fs.read=*');
  });

  it('prints masked, bounded boot diagnostics followed by the failure marker and saves no raw secrets', () => {
    const f = fixture();
    const result = f.run(['up'], { FAKE_FAIL_BOOT: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('AUTH0_ISSUER: Invalid input');
    expect(result.stdout).toContain('[REDACTED]');
    expect(result.stdout).not.toContain('super-secret-check-token');
    expect(result.stdout.trimEnd()).toMatch(/ROGO_E2E_BOOT_FAILED$/);
    const saved = readFileSync(path.join(f.state, 'boot.log'), 'utf8');
    expect(Buffer.byteLength(saved)).toBeLessThanOrEqual(16_384 + 1024);
    expect(saved).not.toContain('super-secret-check-token');
    expect(statSync(path.join(f.state, 'boot.log')).mode & 0o777).toBe(0o600);
  });

  it.each([
    'container',
    'network',
    'volume',
  ])('refuses foreign %s ownership before boot or teardown', (kind) => {
    const f = fixture();
    const foreign = {
      [kind]: { id: 'foreign-object', labels: { ...labels, 'rogo.verify-run': 'someone-else' } },
    };
    const result = f.run(['down'], { FAKE_OBJECTS: JSON.stringify(foreign) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('ownership check refused');
    expect(f.commands().some((call) => call.args[0] === 'compose')).toBe(false);
  });

  it('shows the actual worker boot failure and omits healthy API/web log noise', () => {
    const f = fixture();
    const result = f.run(['up'], { FAKE_FAIL_BOOT: '1', FAKE_FAIL_SERVICE: 'worker' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      'ROGO_E2E_APP_STATE service=worker status=exited health=unhealthy exit=1',
    );
    expect(result.stdout).toContain(
      'WEB_ORIGIN: Invalid input: expected string, received undefined',
    );
    const logs = f.commands().filter((call) => call.args.includes('logs'));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.args.at(-1)).toBe('worker');
    expect(result.stdout.trimEnd()).toMatch(/ROGO_E2E_BOOT_FAILED$/);
  });

  it('tears down only the selected owned project, without enumerating compose projects', () => {
    const f = fixture();
    const objects = { container: { id: 'owned-object', labels } };
    expect(f.run(['down'], { FAKE_OBJECTS: JSON.stringify(objects) }).status).toBe(0);
    const compose = f.commands().filter((call) => call.args[0] === 'compose');
    expect(compose).toHaveLength(1);
    expect(compose[0]?.args).toContain(project);
    expect(compose[0]?.args.slice(-4)).toEqual(['--profile', 'e2e-off', 'down', '-v']);
    expect(compose[0]?.args).not.toContain('ls');
  });

  it('runs both smoke packages against the selected host, and the same kept set for a bare `test` in explicit host mode', () => {
    const f = fixture();
    expect(f.run(['test', '--smoke']).status).toBe(0);
    const smoke = f.commands().filter((call) => call.args[0] === '--filter');
    expect(smoke.map((call) => call.args)).toEqual([
      ['--filter', '@rogo/api', 'test:e2e:smoke', '--bail=1'],
      ['--filter', '@rogo/web', 'e2e:smoke', '--max-failures=1'],
    ]);
    expect(smoke.every((call) => call.url === 'http://host.docker.internal:28001')).toBe(true);
    expect(smoke.every((call) => call.baseUrl === 'http://host.docker.internal:28000')).toBe(true);
    // The real API package directory is not needed: this fixture's pnpm is a recorder.
    mkdirSync(path.join(f.repo, 'apps/api'), { recursive: true });
    expect(
      f.run(['test'], {
        ROGO_E2E_MANAGED: '0',
        ROGO_E2E_PROJECT: 'rogo-core-e2e-owned-test',
        ROGO_E2E_CLIENT_HOST: 'localhost',
      }).status,
    ).toBe(0);
    const all = f.commands().filter((call) => call.args[0] === '--filter');
    expect(all.slice(2).map((call) => call.args)).toEqual([
      ['--filter', '@rogo/api', 'test:e2e:smoke', '--bail=1'],
      ['--filter', '@rogo/web', 'e2e:smoke', '--max-failures=1'],
    ]);
    expect(all.slice(2).every((call) => call.url === 'http://localhost:28001')).toBe(true);
  });
});

describe('managed spec manifest', () => {
  it('runs a manifest integration and sim spec on their own runners, outside the stack env, before the kept set', () => {
    const f = fixture();
    for (const file of [
      'apps/api/test/integration/store.int.spec.ts',
      'apps/api/test/sim/redo.sim.spec.ts',
    ]) {
      mkdirSync(path.dirname(path.join(f.repo, file)), { recursive: true });
      writeFileSync(path.join(f.repo, file), '');
    }
    const manifest = path.join(f.state, 'specs.txt');
    writeFileSync(
      manifest,
      'apps/api/test/sim/redo.sim.spec.ts\napps/api/test/integration/store.int.spec.ts\n',
      { mode: 0o600 },
    );
    const result = f.run(['test', '--smoke'], { ROGO_E2E_SPECS_FILE: manifest });
    expect(result.status).toBe(0);
    const runs = f.commands().filter((call) => call.args[0] === '--filter');
    expect(runs.map((call) => call.args)).toEqual([
      ['--filter', '@rogo/api', 'test:specs', '--bail=1', 'test/integration/store.int.spec.ts'],
      ['--filter', '@rogo/api', 'test:sim', '--bail=1', 'test/sim/redo.sim.spec.ts'],
      ['--filter', '@rogo/api', 'test:e2e:smoke', '--bail=1'],
      ['--filter', '@rogo/web', 'e2e:smoke', '--max-failures=1'],
    ]);
    expect(runs.slice(0, 2).every((call) => call.url === undefined)).toBe(true);
    expect(runs.slice(2).every((call) => call.url === 'http://host.docker.internal:28001')).toBe(
      true,
    );
  });
});

describe('ordinary gate flags', () => {
  it('runs unscoped `test` and `test --smoke` without the scoped stop-at-first-failure flags', () => {
    const f = fixture();
    const legacy = {
      ROGO_E2E_MANAGED: '0',
      ROGO_E2E_PROJECT: '',
      ROGO_E2E_PORT_BASE: '',
      ROGO_E2E_STATE_DIR: '',
    };
    expect(f.run(['test'], legacy).status).toBe(0);
    expect(f.run(['test', '--smoke'], legacy).status).toBe(0);
    expect(
      f
        .commands()
        .some((call) => call.args.includes('--bail=1') || call.args.includes('--max-failures=1')),
    ).toBe(false);
  });
});

describe('boot log redaction', () => {
  it('never forwards raw diagnostics when its redaction source cannot be read', () => {
    const f = fixture();
    const result = spawnSync(
      'node',
      [path.join(root, 'scripts/e2e-boot-diagnostics.mjs'), path.join(f.state, 'missing.env')],
      {
        input: 'HEALTH_TOKEN=super-secret-check-token',
        encoding: 'utf8',
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('super-secret-check-token');
  });

  it('masks a value split across stream chunks before taking the diagnostic tail', () => {
    const f = fixture();
    const secret = 'super-secret-check-token';
    const logs = `${'x'.repeat(65_530)}${secret}${'z'.repeat(14_000)}`;
    const result = execFileSync(
      'node',
      [path.join(root, 'scripts/e2e-boot-diagnostics.mjs'), f.checks],
      { input: logs, encoding: 'utf8' },
    );
    expect(result).toContain('[REDACTED]');
    expect(result).not.toContain(secret);
    expect(Buffer.byteLength(result)).toBeLessThanOrEqual(16_385);
  });
});

describe('managed Compose image ownership', () => {
  it('stamps built images with the same complete ownership proof as their running resources', () => {
    const overlay = parse(
      readFileSync(path.join(root, 'docker-compose.verification.yml'), 'utf8'),
      {
        merge: true,
        customTags: [
          { tag: '!override', collection: 'seq' },
          { tag: '!reset', resolve: (value: string) => value },
        ],
      },
    ) as {
      services: Record<
        string,
        { build?: { labels?: Record<string, string> }; labels: Record<string, string> }
      >;
    };
    for (const service of [overlay.services['api'], overlay.services['web']]) {
      expect(service?.build?.labels).toEqual(service?.labels);
      expect(
        Object.keys(service?.build?.labels ?? {}).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual([
        'rogo.activity-record-id',
        'rogo.cr-id',
        'rogo.repo-id',
        'rogo.stack',
        'rogo.verify-project',
        'rogo.verify-run',
      ]);
    }
  });
});

describe('managed worker boot environment', () => {
  it('derives the worker origin from the selected client host and web port instead of requiring a secret-file key', () => {
    const overlay = parse(
      readFileSync(path.join(root, 'docker-compose.verification.yml'), 'utf8'),
      {
        merge: true,
        customTags: [
          { tag: '!override', collection: 'seq' },
          { tag: '!reset', resolve: (value: string) => value },
        ],
      },
    ) as { services: { worker: { environment: Record<string, string> } } };
    expect(overlay.services.worker.environment['WEB_ORIGIN']).toBe(
      'http://${ROGO_E2E_CLIENT_HOST:-localhost}:${E2E_WEB_PORT}',
    );
  });
});
