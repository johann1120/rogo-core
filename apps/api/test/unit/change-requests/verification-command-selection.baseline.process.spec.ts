// Baseline (_plans/cr-throughput-review-and-verification.md 0.3, "Behaviour to
// preserve"): which commands `local_verification` runs. Pinned on today's code:
//   - the default script choice (`defaultScriptNames`): lint, then typecheck —
//     or type-check when there is no typecheck — then test, in that order
//     whatever order package.json lists them, and nothing else;
//   - the package manager a lockfile names (pnpm-lock, then yarn.lock, else npm);
//   - `readVerifyOptions`: what of `repository.settings.verification` reaches
//     the runner, and the runner's `commands` override;
//   - the install step: `npm ci`, or `<pm> install --frozen-lockfile`, only
//     when a lockfile exists and node_modules does not, and a failed install
//     stops the run.
// `defaultScriptNames` and the install arguments are module-private, so they
// are pinned through `ChildProcessVerificationRunner.verify` with fake npm /
// pnpm / yarn binaries first on PATH: each prints its arguments, nothing
// touches the network, and the commands run are read off the result.

/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VerificationResult } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  ChildProcessVerificationRunner,
  INSTALL_STAMP,
} from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { sha256 } from '../../../src/shared/core/domain/content-digest.js';

let root: string;
let n = 0;
const savedPath = process.env['PATH'];
const runner = new ChildProcessVerificationRunner();

// A fake package manager: prints `fake-<pm> <args>`; an install (`ci` or
// `install`) exits 1 when the worktree holds `.fail-install`.
const fakePm = (pm: string): string => `#!/bin/sh
echo "fake-${pm} $*"
if [ -f .fail-install ] && { [ "$1" = "ci" ] || [ "$1" = "install" ]; }; then
  echo "install broke" >&2
  exit 1
fi
exit 0
`;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-select-'));
  const bin = path.join(root, 'bin');
  await mkdir(bin, { recursive: true });
  for (const pm of ['npm', 'pnpm', 'yarn']) {
    await writeFile(path.join(bin, pm), fakePm(pm));
    await chmod(path.join(bin, pm), 0o755);
  }
  process.env['PATH'] = `${bin}${path.delimiter}${savedPath ?? ''}`;
});

afterAll(async () => {
  process.env['PATH'] = savedPath;
  await rm(root, { recursive: true, force: true });
});

// A worktree holding `files` (no git: nothing here runs guarded).
async function worktree(files: Record<string, string>): Promise<string> {
  n++;
  const dir = path.join(root, `wt-${String(n)}`);
  await mkdir(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
  return dir;
}

const pkg = (scripts: Record<string, string>): string =>
  `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts })}\n`;

const commandsOf = (r: VerificationResult): string[] => r.checks.map((c) => c.command);
const namesOf = (r: VerificationResult): string[] => r.checks.map((c) => c.name);

describe('local_verification baseline — the default script choice', () => {
  it('runs lint, typecheck, test in that order whatever package.json lists, and nothing else', async () => {
    const dir = await worktree({
      'package.json': pkg({ test: 't', build: 'b', typecheck: 'tc', lint: 'l', format: 'f' }),
    });
    const result = await runner.verify(dir, { install: false });
    expect(result.packageManager).toBe('npm');
    expect(namesOf(result)).toEqual(['lint', 'typecheck', 'test']);
    expect(commandsOf(result)).toEqual(['npm run lint', 'npm run typecheck', 'npm run test']);
    expect(result.checks.map((c) => c.outputTail)).toEqual([
      'fake-npm run lint\n',
      'fake-npm run typecheck\n',
      'fake-npm run test\n',
    ]);
    expect(result.checks.every((c) => c.ok && c.exitCode === 0)).toBe(true);
  });

  it('type-check stands in for typecheck when there is no typecheck', async () => {
    const dir = await worktree({ 'package.json': pkg({ 'type-check': 'tc', lint: 'l' }) });
    const result = await runner.verify(dir, { install: false });
    expect(namesOf(result)).toEqual(['lint', 'type-check']);
    expect(commandsOf(result)).toEqual(['npm run lint', 'npm run type-check']);
  });

  it('with both typecheck and type-check, only typecheck runs', async () => {
    const dir = await worktree({ 'package.json': pkg({ 'type-check': 'a', typecheck: 'b' }) });
    expect(commandsOf(await runner.verify(dir, { install: false }))).toEqual(['npm run typecheck']);
  });

  it('a script the repo lacks is simply left out', async () => {
    const dir = await worktree({ 'package.json': pkg({ test: 't' }) });
    expect(commandsOf(await runner.verify(dir, { install: false }))).toEqual(['npm run test']);
  });

  // run-logging 7.1, old → new: no matching script used to be zero checks and no skip, which
  // `[].every(ok)` approved silently. It runs nothing still, and says so: a named skip.
  it('no matching script runs nothing — a named skip, no checks detected', async () => {
    const dir = await worktree({ 'package.json': pkg({ build: 'b' }) });
    expect(await runner.verify(dir, { install: false })).toEqual({
      packageManager: 'npm',
      checks: [],
      skipped: 'no checks detected',
    });
  });

  // run-logging 7.1, old → new: an unparsable package.json used to read as `{}` — no scripts,
  // zero checks, approved. It is a refusal now: one check, not run, naming the parse error.
  it('an unparsable package.json refuses the run with the parse error named', async () => {
    const dir = await worktree({ 'package.json': '{ not json' });
    const result = await runner.verify(dir, { install: false });
    expect(result.skipped).toBeUndefined();
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({
      name: 'package.json',
      ok: false,
      notRun: expect.stringMatching(/^package\.json could not be read: /),
      environmentFailure: expect.stringMatching(/^package\.json could not be read: /),
    });
  });

  it('a package.json whose scripts is not an object refuses the run', async () => {
    const dir = await worktree({ 'package.json': JSON.stringify({ scripts: 'lint' }) });
    const result = await runner.verify(dir, { install: false });
    expect(result.checks[0]?.environmentFailure).toBe(
      'package.json could not be read: package.json "scripts" is not an object',
    );
  });

  it('no package.json is a skip', async () => {
    const dir = await worktree({ 'README.md': 'x' });
    expect(await runner.verify(dir)).toEqual({
      packageManager: null,
      checks: [],
      skipped: 'no package.json',
    });
  });

  it.each([
    [{ 'pnpm-lock.yaml': 'x' }, 'pnpm'],
    [{ 'yarn.lock': 'x' }, 'yarn'],
    [{ 'package-lock.json': '{}' }, 'npm'],
    [{}, 'npm'],
    [{ 'pnpm-lock.yaml': 'x', 'yarn.lock': 'x', 'package-lock.json': '{}' }, 'pnpm'],
    [{ 'yarn.lock': 'x', 'package-lock.json': '{}' }, 'yarn'],
  ] as const)('lockfiles %j pick %s', async (lockfiles, pm) => {
    const dir = await worktree({ 'package.json': pkg({ lint: 'l' }), ...lockfiles });
    const result = await runner.verify(dir, { install: false });
    expect(result.packageManager).toBe(pm);
    expect(commandsOf(result)).toEqual([`${pm} run lint`]);
    expect(result.checks[0]?.outputTail).toBe(`fake-${pm} run lint\n`);
  });
});

describe('local_verification baseline — the commands override in the runner', () => {
  it('runs exactly the commands, whitespace-split, and no script', async () => {
    const dir = await worktree({ 'package.json': pkg({ lint: 'l', test: 't' }) });
    const result = await runner.verify(dir, {
      commands: ['pnpm run lint', '  yarn   test  --ci '],
      install: false,
    });
    expect(result.packageManager).toBe('npm');
    expect(namesOf(result)).toEqual(['pnpm run lint', '  yarn   test  --ci ']);
    expect(commandsOf(result)).toEqual(['pnpm run lint', 'yarn test --ci']);
    expect(result.checks.map((c) => c.outputTail)).toEqual([
      'fake-pnpm run lint\n',
      'fake-yarn test --ci\n',
    ]);
  });

  it('commands win over scripts', async () => {
    const dir = await worktree({ 'package.json': pkg({ lint: 'l' }) });
    const result = await runner.verify(dir, {
      commands: ['npm run x'],
      scripts: ['lint'],
      install: false,
    });
    expect(commandsOf(result)).toEqual(['npm run x']);
  });

  it('an empty commands list falls back to the default detection', async () => {
    const dir = await worktree({ 'package.json': pkg({ test: 't', lint: 'l' }) });
    const result = await runner.verify(dir, { commands: [], install: false });
    expect(commandsOf(result)).toEqual(['npm run lint', 'npm run test']);
  });

  it('commands still install first when a lockfile is there and node_modules is not', async () => {
    const dir = await worktree({ 'package.json': pkg({}), 'pnpm-lock.yaml': 'x' });
    const result = await runner.verify(dir, { commands: ['pnpm run build'] });
    expect(commandsOf(result)).toEqual(['pnpm install --frozen-lockfile', 'pnpm run build']);
  });
});

describe('local_verification baseline — the install step', () => {
  it.each([
    [{ 'package-lock.json': '{}' }, 'npm', 'npm ci'],
    [{ 'pnpm-lock.yaml': 'x' }, 'pnpm', 'pnpm install --frozen-lockfile'],
    [{ 'yarn.lock': 'x' }, 'yarn', 'yarn install --frozen-lockfile'],
  ] as const)('lockfile %j, no node_modules: %s installs with `%s` first', async (lockfile, pm, install) => {
    const dir = await worktree({ 'package.json': pkg({ test: 't' }), ...lockfile });
    const result = await runner.verify(dir);
    expect(namesOf(result)).toEqual(['install', 'test']);
    expect(commandsOf(result)).toEqual([install, `${pm} run test`]);
    expect(result.checks[0]?.outputTail).toBe(`fake-${install}\n`);
  });

  it('node_modules installed from this lockfile: no install', async () => {
    const dir = await worktree({
      'package.json': pkg({ test: 't' }),
      'package-lock.json': '{}',
      [`node_modules/${INSTALL_STAMP}`]: sha256('{}'),
    });
    expect(commandsOf(await runner.verify(dir))).toEqual(['npm run test']);
  });

  it('node_modules from another lockfile, or with no stamp: installs again (prod CR-3)', async () => {
    for (const stamp of [
      { [`node_modules/${INSTALL_STAMP}`]: sha256('{"old":1}') },
      { 'node_modules/.keep': '' },
    ]) {
      const dir = await worktree({
        'package.json': pkg({ test: 't' }),
        'package-lock.json': '{}',
        ...stamp,
      });
      expect(commandsOf(await runner.verify(dir))).toEqual(['npm ci', 'npm run test']);
    }
  });

  it('no lockfile: no install', async () => {
    const dir = await worktree({ 'package.json': pkg({ test: 't' }) });
    expect(commandsOf(await runner.verify(dir))).toEqual(['npm run test']);
  });

  it('install: false skips it even with a lockfile and no node_modules', async () => {
    const dir = await worktree({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
    expect(commandsOf(await runner.verify(dir, { install: false }))).toEqual(['npm run test']);
  });

  it('install: true behaves as the default', async () => {
    const dir = await worktree({ 'package.json': pkg({ test: 't' }), 'package-lock.json': '{}' });
    expect(commandsOf(await runner.verify(dir, { install: true }))).toEqual([
      'npm ci',
      'npm run test',
    ]);
  });

  it('a failed install stops the run: no check runs after it', async () => {
    const dir = await worktree({
      'package.json': pkg({ lint: 'l', test: 't' }),
      'package-lock.json': '{}',
      '.fail-install': '',
    });
    const result = await runner.verify(dir);
    expect(result.packageManager).toBe('npm');
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({
      name: 'install',
      command: 'npm ci',
      ok: false,
      exitCode: 1,
    });
    expect(result.checks[0]?.outputTail).toBe('fake-npm ci\ninstall broke\n');
  });
});
